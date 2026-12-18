/**
 * In-memory stand-ins for the two ports, for `service.test.ts`.
 *
 * Test-only: nothing in the running server imports this file. The fake
 * repository keeps the rules the database enforces that the service relies on
 * (one live Item per institution, one link per account, user scoping) so a
 * flow that would fail against Postgres fails here too. The balance rules
 * inside `save_account_balances` are the database's, and are proved by
 * `tests/integration/plaid-balances.test.ts` against the real function.
 */

import { createHash, generateKeyPairSync, sign as signBytes } from 'node:crypto'
import type { PlaidAccountLike } from './balances'
import type { LinkTokenRequest } from './link-token'
import type {
  ItemRow,
  ItemStatus,
  OwnAccount,
  PlaidAccountRow,
  PlaidAccountState,
  PlaidPort,
  PlaidRepository,
  ReportedAccount,
} from './ports'
import type { PlaidWebhookKey } from './webhook-verification'

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

let counter = 0
function nextId(): string {
  counter += 1
  return `00000000-0000-4000-8000-${counter.toString(16).padStart(12, '0')}`
}

export interface FakeAccount {
  id: string
  userId: string
  name: string
  color: string
  balanceCents: number
  balanceAsOf: string
  archivedOn: string | null
}

export interface FakeReading {
  userId: string
  accountId: string
  balanceCents: number
  asOf: string
}

export class FakeRepository implements PlaidRepository {
  items: (ItemRow & { userId: string })[] = []
  secrets = new Map<string, { userId: string; ciphertext: string }>()
  plaidAccounts: Mutable<PlaidAccountRow & { userId: string }>[] = []
  accounts: FakeAccount[] = []
  hidden: { userId: string; accountId: string }[] = []
  events: {
    userId: string
    accountId: string
    kind: 'linked' | 'unlinked'
    institutionName: string | null
    mask: string | null
    occurredOn: string
  }[] = []
  readings: FakeReading[] = []
  timeZones = new Map<string, string>()

  addAccount(userId: string, name: string, archivedOn: string | null = null): string {
    const id = nextId()
    this.accounts.push({
      id,
      userId,
      name,
      color: 'chart-2',
      balanceCents: 0,
      balanceAsOf: '2026-01-01',
      archivedOn,
    })
    return id
  }

  async findLiveItemForInstitution(userId: string, institutionId: string) {
    return (
      this.items.find(
        (item) =>
          item.userId === userId &&
          item.institutionId === institutionId &&
          item.status !== 'removed',
      ) ?? null
    )
  }

  async insertItem(
    userId: string,
    item: { plaidItemId: string; institutionId: string; institutionName: string },
  ) {
    if (await this.findLiveItemForInstitution(userId, item.institutionId)) {
      throw new Error('duplicate key value violates unique constraint')
    }
    const row: ItemRow = {
      id: nextId(),
      userId,
      ...item,
      status: 'active',
      errorCode: null,
      lastSyncedAt: null,
    }
    this.items.push(row)
    return row
  }

  async getItem(userId: string, itemId: string) {
    return this.items.find((item) => item.userId === userId && item.id === itemId) ?? null
  }

  async listItems(userId: string) {
    return this.items.filter((item) => item.userId === userId)
  }

  async listItemsToSync() {
    return this.items.filter((item) => item.status !== 'removed')
  }

  async findItemByPlaidItemId(plaidItemId: string) {
    return this.items.find((item) => item.plaidItemId === plaidItemId) ?? null
  }

  private replaceItem(userId: string, itemId: string, patch: Partial<ItemRow>) {
    this.items = this.items.map((item) =>
      item.userId === userId && item.id === itemId ? { ...item, ...patch } : item,
    )
  }

  async setItemStatus(
    userId: string,
    itemId: string,
    status: ItemStatus,
    errorCode: string | null,
  ) {
    this.replaceItem(userId, itemId, { status, errorCode })
  }

  async markItemSynced(userId: string, itemId: string, at: Date) {
    this.replaceItem(userId, itemId, { lastSyncedAt: at.toISOString() })
  }

  async saveSecret(userId: string, itemId: string, ciphertext: string) {
    this.secrets.set(itemId, { userId, ciphertext })
  }

  async readSecret(userId: string, itemId: string) {
    const secret = this.secrets.get(itemId)
    return secret && secret.userId === userId ? secret.ciphertext : null
  }

  async deleteSecret(userId: string, itemId: string) {
    if (this.secrets.get(itemId)?.userId === userId) this.secrets.delete(itemId)
  }

  async recordReportedAccounts(
    userId: string,
    itemId: string,
    reported: readonly ReportedAccount[],
  ) {
    for (const account of reported) {
      const existing = this.plaidAccounts.find(
        (row) =>
          row.userId === userId &&
          row.itemId === itemId &&
          row.plaidAccountId === account.plaidAccountId,
      )
      if (existing) {
        Object.assign(existing, account)
      } else {
        this.plaidAccounts.push({
          id: nextId(),
          userId,
          itemId,
          accountId: null,
          state: 'unmapped',
          ...account,
        })
      }
    }
  }

  async listPlaidAccounts(userId: string, itemId: string) {
    return this.plaidAccounts
      .filter((row) => row.userId === userId && row.itemId === itemId)
      .map((row) => ({ ...row }))
  }

  async findLinkedByAccount(userId: string, accountId: string) {
    return (
      this.plaidAccounts.find(
        (row) => row.userId === userId && row.accountId === accountId && row.state === 'linked',
      ) ?? null
    )
  }

  async setPlaidAccountState(
    userId: string,
    rowId: string,
    state: PlaidAccountState,
    accountId: string | null,
  ) {
    const row = this.plaidAccounts.find((r) => r.userId === userId && r.id === rowId)
    if (!row) throw new Error('plaid account not found')
    if (
      state === 'linked' &&
      this.plaidAccounts.some(
        (other) => other.id !== rowId && other.accountId === accountId && other.state === 'linked',
      )
    ) {
      throw new Error('duplicate key value violates unique constraint')
    }
    row.state = state
    row.accountId = accountId
  }

  async findOwnAccount(userId: string, accountId: string): Promise<OwnAccount | null> {
    const account = this.accounts.find((a) => a.userId === userId && a.id === accountId)
    return account ? { id: account.id, archivedOn: account.archivedOn } : null
  }

  async createLinkedAccount(
    userId: string,
    account: { name: string; color: string; balanceCents: number; asOf: string },
  ) {
    const id = nextId()
    this.accounts.push({
      id,
      userId,
      name: account.name,
      color: account.color,
      balanceCents: account.balanceCents,
      balanceAsOf: account.asOf,
      archivedOn: null,
    })
    return id
  }

  async hideOnDashboard(userId: string, accountId: string) {
    if (!this.hidden.some((h) => h.userId === userId && h.accountId === accountId)) {
      this.hidden.push({ userId, accountId })
    }
  }

  async recordAccountEvent(
    userId: string,
    event: Omit<FakeRepository['events'][number], 'userId'>,
  ) {
    this.events.push({ userId, ...event })
  }

  async recordPlaidReadings(
    userId: string,
    readings: readonly { accountId: string; balanceCents: number }[],
    asOf: string,
  ) {
    for (const reading of readings) this.readings.push({ userId, asOf, ...reading })
  }

  async getTimeZone(userId: string) {
    return this.timeZones.get(userId) ?? null
  }

  async setTimeZoneIfUnset(userId: string, timeZone: string) {
    if (!this.timeZones.has(userId)) this.timeZones.set(userId, timeZone)
    return this.timeZones.get(userId) ?? null
  }
}

/** An error shaped like the SDK's `PlaidError`: Plaid's response body at `body`. */
export function plaidSdkError(errorType: string, errorCode: string): Error {
  return Object.assign(new Error('Status code: 400'), {
    statusCode: 400,
    body: { error_type: errorType, error_code: errorCode },
  })
}

export interface FakeBank {
  institutionId: string
  institutionName: string
  accounts: PlaidAccountLike[]
}

export class FakePlaid implements PlaidPort {
  /** Keyed by access token. */
  items = new Map<string, { plaidItemId: string; bank: FakeBank; error: Error | null }>()
  /** What the next exchange connects. */
  nextBank: FakeBank | null = null
  linkRequests: LinkTokenRequest[] = []
  removed: string[] = []
  keys = new Map<string, PlaidWebhookKey>()

  async createLinkToken(request: LinkTokenRequest) {
    this.linkRequests.push(request)
    return {
      linkToken: `link-sandbox-${this.linkRequests.length}`,
      expiration: '2026-12-18T09:00:00Z',
    }
  }

  async exchangePublicToken(_publicToken: string) {
    if (!this.nextBank) throw new Error('no bank queued')
    const accessToken = `access-sandbox-${nextId()}`
    const plaidItemId = `item-${nextId()}`
    this.items.set(accessToken, { plaidItemId, bank: this.nextBank, error: null })
    return { accessToken, plaidItemId }
  }

  private item(accessToken: string) {
    const item = this.items.get(accessToken)
    if (!item) throw plaidSdkError('INVALID_INPUT', 'INVALID_ACCESS_TOKEN')
    return item
  }

  async getItemInstitution(accessToken: string) {
    return this.item(accessToken).bank.institutionId
  }

  async getInstitutionName(institutionId: string) {
    for (const item of this.items.values()) {
      if (item.bank.institutionId === institutionId) return item.bank.institutionName
    }
    return 'Unknown bank'
  }

  async getAccounts(accessToken: string) {
    const item = this.item(accessToken)
    if (item.error) throw item.error
    return item.bank.accounts
  }

  async removeItem(accessToken: string) {
    this.item(accessToken)
    this.items.delete(accessToken)
    this.removed.push(accessToken)
  }

  async getWebhookKey(kid: string) {
    return this.keys.get(kid) ?? null
  }

  /** The access token Plaid holds for a Plaid item id. */
  tokenFor(plaidItemId: string): string {
    for (const [token, item] of this.items) if (item.plaidItemId === plaidItemId) return token
    throw new Error('no such item')
  }
}

export function depository(
  id: string,
  balances: { available?: number | null; current?: number | null; currency?: string | null },
): PlaidAccountLike {
  return {
    account_id: id,
    name: `Checking ${id}`,
    mask: id.slice(-4),
    type: 'depository',
    subtype: 'checking',
    balances: {
      available: balances.available ?? null,
      current: balances.current ?? null,
      iso_currency_code: balances.currency === undefined ? 'USD' : balances.currency,
    },
  }
}

export function ofType(
  id: string,
  type: string,
  current: number,
  subtype: string | null = null,
): PlaidAccountLike {
  return {
    account_id: id,
    name: `${type} ${id}`,
    mask: id.slice(-4),
    type,
    subtype,
    balances: { available: null, current, iso_currency_code: 'USD' },
  }
}

/**
 * A webhook signer with a throwaway P-256 key, standing in for Plaid. `key`
 * is what `/webhook_verification_key/get` would return for it.
 */
export function webhookSigner(kid = 'kid-test') {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = publicKey.export({ format: 'jwk' })
  const key: PlaidWebhookKey = {
    alg: 'ES256',
    crv: 'P-256',
    kid,
    kty: 'EC',
    x: jwk.x ?? '',
    y: jwk.y ?? '',
    expired_at: null,
  }

  function encode(value: object): string {
    return Buffer.from(JSON.stringify(value)).toString('base64url')
  }

  /** A `Plaid-Verification` header for `body`, issued at `issuedAtSeconds`. */
  function sign(
    body: string,
    issuedAtSeconds: number,
    overrides: { header?: object; bodyHash?: string } = {},
  ): string {
    const header = encode({ alg: 'ES256', kid, typ: 'JWT', ...overrides.header })
    const payload = encode({
      iat: issuedAtSeconds,
      request_body_sha256: overrides.bodyHash ?? createHash('sha256').update(body).digest('hex'),
    })
    const signature = signBytes('sha256', Buffer.from(`${header}.${payload}`), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64url')
    return `${header}.${payload}.${signature}`
  }

  return { key, sign }
}
