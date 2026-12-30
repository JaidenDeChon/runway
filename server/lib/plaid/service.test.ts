import { randomBytes } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import type { PlaidConfig } from './config'
import { TRANSACTIONS_DAYS_REQUESTED } from './link-token'
import { createPlaidService, type PlaidService, PlaidServiceError } from './service'
import {
  depository,
  type FakeBank,
  FakePlaid,
  FakeRepository,
  ofType,
  plaidSdkError,
  webhookSigner,
} from './testing'
import { decryptAccessToken } from './token-crypto'
import { createWebhookKeyCache } from './webhook-keys'

const OWNER = '11111111-1111-4111-8111-111111111111'
const STRANGER = '22222222-2222-4222-8222-222222222222'
// 2026-12-18 at 05:00 UTC is still the 17th in Phoenix (UTC-7).
const NOW = Date.parse('2026-12-18T05:00:00Z')
const PHOENIX_TODAY = '2026-12-17'

function configFor(environment: 'sandbox' | 'production', allowed: string[] = []): PlaidConfig {
  return {
    environment,
    clientId: 'client',
    secret: 'secret',
    tokenKey: randomBytes(32),
    webhookUrl: 'https://runway.example/api/plaid/webhook',
    allowedUserIds: new Set(allowed),
  }
}

const firstBank = (): FakeBank => ({
  institutionId: 'ins_1',
  institutionName: 'First Platypus Bank',
  accounts: [
    depository('acc-checking', { available: 100.12, current: 110.12 }),
    ofType('acc-card', 'credit', 410.5),
    ofType('acc-brokerage', 'investment', 2500),
    depository('acc-euro', { current: 50, currency: 'EUR' }),
  ],
})

interface Harness {
  service: PlaidService
  repo: FakeRepository
  plaid: FakePlaid
  config: PlaidConfig
  logs: { message: string; details: Record<string, string | number | null> }[]
}

function harness(config: PlaidConfig = configFor('sandbox')): Harness {
  const repo = new FakeRepository()
  const plaid = new FakePlaid()
  const logs: Harness['logs'] = []
  const service = createPlaidService({
    config,
    plaid,
    repo,
    now: () => NOW,
    webhookKeys: createWebhookKeyCache({ now: () => NOW }),
    log: (message, details) => logs.push({ message, details }),
  })
  return { service, repo, plaid, config, logs }
}

async function connect(h: Harness, bank: FakeBank = firstBank()) {
  h.plaid.nextBank = bank
  return h.service.exchange(OWNER, {
    publicToken: 'public-sandbox-x',
    institutionId: bank.institutionId,
    timeZone: 'America/Phoenix',
  })
}

describe('link tokens', () => {
  it('ask for Transactions with two years of history on every new link', async () => {
    const h = harness()
    await h.service.createLinkToken(OWNER, null)
    const [request] = h.plaid.linkRequests
    expect(request?.products).toEqual(['transactions'])
    expect(request?.transactions).toEqual({ days_requested: TRANSACTIONS_DAYS_REQUESTED })
    expect(TRANSACTIONS_DAYS_REQUESTED).toBe(730)
    expect(request?.user.client_user_id).toBe(OWNER)
  })

  it('use update mode for an existing Item: its own token, no products', async () => {
    const h = harness()
    const { itemId } = await connect(h)
    await h.service.createLinkToken(OWNER, itemId)
    const request = h.plaid.linkRequests.at(-1)
    expect(request?.products).toBeUndefined()
    expect(request?.access_token).toMatch(/^access-sandbox-/)
  })

  it("refuse update mode on another user's Item", async () => {
    const h = harness()
    const { itemId } = await connect(h)
    await expect(h.service.createLinkToken(STRANGER, itemId)).rejects.toMatchObject({
      statusCode: 404,
    })
  })
})

describe('the production allowlist', () => {
  it('lets an allowlisted user start a link', async () => {
    const h = harness(configFor('production', [OWNER]))
    await expect(h.service.createLinkToken(OWNER, null)).resolves.toBeDefined()
  })

  it('refuses everyone else, before Plaid is asked for anything', async () => {
    const h = harness(configFor('production', [OWNER]))
    await expect(h.service.createLinkToken(STRANGER, null)).rejects.toMatchObject({
      statusCode: 403,
    })
    expect(h.plaid.linkRequests).toHaveLength(0)
  })

  it('refuses everyone when the list is empty', async () => {
    const h = harness(configFor('production', []))
    await expect(h.service.createLinkToken(OWNER, null)).rejects.toBeInstanceOf(PlaidServiceError)
  })

  it('also guards the exchange, so a link token from elsewhere cannot be redeemed', async () => {
    const h = harness(configFor('production', [OWNER]))
    h.plaid.nextBank = firstBank()
    await expect(
      h.service.exchange(STRANGER, {
        publicToken: 'public-x',
        institutionId: 'ins_1',
        timeZone: null,
      }),
    ).rejects.toMatchObject({ statusCode: 403 })
    expect(h.plaid.items.size).toBe(0)
  })

  it('does not apply in sandbox', async () => {
    const h = harness(configFor('sandbox', []))
    await expect(h.service.createLinkToken(STRANGER, null)).resolves.toBeDefined()
  })
})

describe('connecting a bank', () => {
  it('stores the access token encrypted, bound to its Item row', async () => {
    const h = harness()
    const { itemId } = await connect(h)
    const stored = await h.repo.readSecret(OWNER, itemId)
    expect(stored).not.toBeNull()
    expect(stored).not.toContain('access-sandbox')
    const token = decryptAccessToken(stored ?? '', h.config.tokenKey, itemId)
    expect(h.plaid.items.has(token)).toBe(true)
  })

  it('saves the home time zone on the first link, and never overwrites one', async () => {
    const h = harness()
    await connect(h)
    expect(await h.repo.getTimeZone(OWNER)).toBe('America/Phoenix')

    h.plaid.nextBank = { ...firstBank(), institutionId: 'ins_2', institutionName: 'Second' }
    await h.service.exchange(OWNER, {
      publicToken: 'p',
      institutionId: 'ins_2',
      timeZone: 'Europe/Paris',
    })
    expect(await h.repo.getTimeZone(OWNER)).toBe('America/Phoenix')
  })

  it('reports every account for mapping, with the reason a non-USD one cannot link', async () => {
    const h = harness()
    const { accounts } = await connect(h)
    expect(accounts.map((a) => [a.plaidAccountId, a.linkable])).toEqual([
      ['acc-checking', true],
      ['acc-card', true],
      ['acc-brokerage', true],
      ['acc-euro', false],
    ])
    expect(accounts.find((a) => a.plaidAccountId === 'acc-euro')?.reason).toMatch(/EUR/)
    expect(accounts.find((a) => a.plaidAccountId === 'acc-card')?.balanceCents).toBe(-41050)
  })

  it('refuses a fresh link for a bank already connected, before the exchange', async () => {
    const h = harness()
    await connect(h)
    h.plaid.nextBank = firstBank()
    await expect(
      h.service.exchange(OWNER, { publicToken: 'p', institutionId: 'ins_1', timeZone: null }),
    ).rejects.toMatchObject({ statusCode: 409 })
    // Exactly one Item exists at Plaid: the refusal spent nothing.
    expect(h.plaid.items.size).toBe(1)
  })

  it('catches a duplicate the browser mislabelled, and removes the new Item at Plaid', async () => {
    const h = harness()
    await connect(h)
    h.plaid.nextBank = firstBank()
    await expect(
      h.service.exchange(OWNER, { publicToken: 'p', institutionId: 'ins_lie', timeZone: null }),
    ).rejects.toMatchObject({ statusCode: 409 })
    expect(h.plaid.removed).toHaveLength(1)
    expect(h.plaid.items.size).toBe(1)
  })

  it('lets the same bank be connected by a different user', async () => {
    const h = harness()
    await connect(h)
    h.plaid.nextBank = firstBank()
    await expect(
      h.service.exchange(STRANGER, { publicToken: 'p', institutionId: 'ins_1', timeZone: null }),
    ).resolves.toBeDefined()
  })
})

describe('mapping accounts', () => {
  let h: Harness
  let itemId: string
  let existing: string

  beforeEach(async () => {
    h = harness()
    existing = h.repo.addAccount(OWNER, 'Everyday checking')
    itemId = (await connect(h)).itemId
  })

  it('adopts an existing account, keeping its id, and records a plaid reading for today', async () => {
    await h.service.applyChoices(OWNER, itemId, [
      { plaidAccountId: 'acc-checking', action: 'adopt', accountId: existing },
    ])
    expect(await h.repo.findLinkedByAccount(OWNER, existing)).toMatchObject({
      plaidAccountId: 'acc-checking',
    })
    // available, not current, for a depository account.
    expect(h.repo.readings).toEqual([
      { userId: OWNER, accountId: existing, balanceCents: 10012, asOf: PHOENIX_TODAY },
    ])
    expect(h.repo.events).toEqual([
      expect.objectContaining({ accountId: existing, kind: 'linked', occurredOn: PHOENIX_TODAY }),
    ])
  })

  it('creates a new account for a card, negated, and hides an investment by default', async () => {
    await h.service.applyChoices(OWNER, itemId, [
      { plaidAccountId: 'acc-card', action: 'create', name: 'Card', color: 'chart-3' },
      { plaidAccountId: 'acc-brokerage', action: 'create', name: 'Brokerage', color: 'chart-4' },
    ])
    const card = h.repo.accounts.find((a) => a.name === 'Card')
    const brokerage = h.repo.accounts.find((a) => a.name === 'Brokerage')
    expect(card?.balanceCents).toBe(-41050)
    expect(card?.balanceAsOf).toBe(PHOENIX_TODAY)
    expect(h.repo.hidden.map((row) => row.accountId)).toEqual([brokerage?.id])
  })

  it('skips an account, and later syncs ignore it', async () => {
    await h.service.applyChoices(OWNER, itemId, [
      { plaidAccountId: 'acc-checking', action: 'skip' },
    ])
    await h.service.refresh(OWNER)
    expect(h.repo.readings).toEqual([])
  })

  it('refuses to link an account that is not in US dollars, and writes nothing', async () => {
    await expect(
      h.service.applyChoices(OWNER, itemId, [
        { plaidAccountId: 'acc-checking', action: 'adopt', accountId: existing },
        { plaidAccountId: 'acc-euro', action: 'create', name: 'Euro', color: 'chart-2' },
      ]),
    ).rejects.toMatchObject({ statusCode: 422 })
    expect(await h.repo.findLinkedByAccount(OWNER, existing)).toBeNull()
  })

  it("refuses to adopt another user's account", async () => {
    const theirs = h.repo.addAccount(STRANGER, 'Not yours')
    await expect(
      h.service.applyChoices(OWNER, itemId, [
        { plaidAccountId: 'acc-checking', action: 'adopt', accountId: theirs },
      ]),
    ).rejects.toMatchObject({ statusCode: 404 })
  })

  it('refuses to adopt an archived account', async () => {
    const archived = h.repo.addAccount(OWNER, 'Old', '2026-06-01')
    await expect(
      h.service.applyChoices(OWNER, itemId, [
        { plaidAccountId: 'acc-checking', action: 'adopt', accountId: archived },
      ]),
    ).rejects.toMatchObject({ statusCode: 409 })
  })

  it("refuses to map another user's Item", async () => {
    await expect(
      h.service.applyChoices(STRANGER, itemId, [
        { plaidAccountId: 'acc-checking', action: 'skip' },
      ]),
    ).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('syncing', () => {
  it('records one reading per linked account and marks the Item synced', async () => {
    const h = harness()
    const existing = h.repo.addAccount(OWNER, 'Checking')
    const { itemId } = await connect(h)
    await h.service.applyChoices(OWNER, itemId, [
      { plaidAccountId: 'acc-checking', action: 'adopt', accountId: existing },
    ])
    h.repo.readings = []

    const results = await h.service.refresh(OWNER)
    expect(results).toEqual([{ itemId, outcome: 'synced', readings: 1 }])
    expect((await h.repo.getItem(OWNER, itemId))?.lastSyncedAt).toBe(new Date(NOW).toISOString())
  })

  it('turns an Item error into needs-reconnect, and a later success clears it', async () => {
    const h = harness()
    const { itemId } = await connect(h)
    const item = await h.repo.getItem(OWNER, itemId)
    const token = h.plaid.tokenFor(item?.plaidItemId ?? '')
    const entry = h.plaid.items.get(token)
    if (!entry) throw new Error('fake item missing')
    entry.error = plaidSdkError('ITEM_ERROR', 'ITEM_LOGIN_REQUIRED')

    expect(await h.service.refresh(OWNER)).toEqual([
      { itemId, outcome: 'needs-reconnect', readings: 0 },
    ])
    expect(await h.repo.getItem(OWNER, itemId)).toMatchObject({
      status: 'needs_reconnect',
      errorCode: 'ITEM_LOGIN_REQUIRED',
    })
    expect(JSON.stringify(h.logs)).toContain('ITEM_LOGIN_REQUIRED')

    entry.error = null
    await h.service.refresh(OWNER)
    expect(await h.repo.getItem(OWNER, itemId)).toMatchObject({ status: 'active', errorCode: null })
  })

  it('leaves the Item alone on a transient error', async () => {
    const h = harness()
    const { itemId } = await connect(h)
    const item = await h.repo.getItem(OWNER, itemId)
    const entry = h.plaid.items.get(h.plaid.tokenFor(item?.plaidItemId ?? ''))
    if (!entry) throw new Error('fake item missing')
    entry.error = plaidSdkError('INSTITUTION_ERROR', 'INSTITUTION_DOWN')

    expect((await h.service.refresh(OWNER))[0]?.outcome).toBe('failed')
    expect((await h.repo.getItem(OWNER, itemId))?.status).toBe('active')
  })

  it('skips a user with no home time zone rather than guessing the day', async () => {
    const h = harness()
    const { itemId } = await connect(h)
    h.repo.timeZones.clear()
    expect(await h.service.refresh(OWNER)).toEqual([
      { itemId, outcome: 'no-time-zone', readings: 0 },
    ])
  })

  it('runs the daily job across users, one failure not stopping the rest', async () => {
    const h = harness()
    await connect(h)
    h.plaid.nextBank = firstBank()
    await h.service.exchange(STRANGER, { publicToken: 'p', institutionId: 'ins_1', timeZone: null })
    // STRANGER never set a zone.
    expect(await h.service.runDaily()).toMatchObject({ synced: 1, 'no-time-zone': 1 })
  })

  it('never logs a balance', async () => {
    const h = harness()
    const existing = h.repo.addAccount(OWNER, 'Checking')
    const { itemId } = await connect(h)
    await h.service.applyChoices(OWNER, itemId, [
      { plaidAccountId: 'acc-checking', action: 'adopt', accountId: existing },
    ])
    const item = await h.repo.getItem(OWNER, itemId)
    const entry = h.plaid.items.get(h.plaid.tokenFor(item?.plaidItemId ?? ''))
    if (entry) entry.error = plaidSdkError('ITEM_ERROR', 'ITEM_LOGIN_REQUIRED')
    await h.service.runDaily()
    const logged = JSON.stringify(h.logs)
    for (const amount of ['100.12', '10012', '110.12', '11012', '410.5', '41050']) {
      expect(logged).not.toContain(amount)
    }
  })
})

describe('stopping sync', () => {
  let h: Harness
  let itemId: string
  let checking: string
  let card: string

  beforeEach(async () => {
    h = harness()
    checking = h.repo.addAccount(OWNER, 'Checking')
    card = h.repo.addAccount(OWNER, 'Card')
    itemId = (await connect(h)).itemId
    await h.service.applyChoices(OWNER, itemId, [
      { plaidAccountId: 'acc-checking', action: 'adopt', accountId: checking },
      { plaidAccountId: 'acc-card', action: 'adopt', accountId: card },
    ])
  })

  it('turns one account manual, keeps its readings, and leaves the Item while another is linked', async () => {
    const readingsBefore = h.repo.readings.length
    expect(await h.service.stopSyncing(OWNER, checking)).toEqual({ itemRemoved: false })
    expect(await h.repo.findLinkedByAccount(OWNER, checking)).toBeNull()
    expect(h.repo.readings).toHaveLength(readingsBefore)
    expect(h.repo.events.at(-1)).toMatchObject({ accountId: checking, kind: 'unlinked' })
    expect(h.plaid.removed).toEqual([])
    expect(await h.repo.readSecret(OWNER, itemId)).not.toBeNull()

    // Its data is ignored from now on.
    h.repo.readings = []
    await h.service.refresh(OWNER)
    expect(h.repo.readings.map((r) => r.accountId)).toEqual([card])
  })

  it('on the last linked account, removes the Item at Plaid and deletes the token', async () => {
    await h.service.stopSyncing(OWNER, checking)
    expect(await h.service.stopSyncing(OWNER, card)).toEqual({ itemRemoved: true })
    expect(h.plaid.removed).toHaveLength(1)
    expect(await h.repo.readSecret(OWNER, itemId)).toBeNull()
    expect((await h.repo.getItem(OWNER, itemId))?.status).toBe('removed')
  })

  it('then allows that bank to be connected again', async () => {
    await h.service.stopSyncing(OWNER, checking)
    await h.service.stopSyncing(OWNER, card)
    await expect(connect(h)).resolves.toBeDefined()
  })

  it("refuses to stop another user's account", async () => {
    await expect(h.service.stopSyncing(STRANGER, checking)).rejects.toMatchObject({
      statusCode: 404,
    })
  })
})

describe('webhooks', () => {
  const KEY_ID = '6c5516e1-92dc-479e-a8ff-5a51992e0001'
  const signer = webhookSigner(KEY_ID)
  const signed = (body: string, issuedAt = Math.floor(NOW / 1000)) => signer.sign(body, issuedAt)

  async function connected() {
    const h = harness()
    h.plaid.keys.set(KEY_ID, signer.key)
    const { itemId } = await connect(h)
    const item = await h.repo.getItem(OWNER, itemId)
    return { h, itemId, plaidItemId: item?.plaidItemId ?? '' }
  }

  it('marks an Item as needing reconnect from a verified ITEM ERROR', async () => {
    const { h, itemId, plaidItemId } = await connected()
    const body = JSON.stringify({
      webhook_type: 'ITEM',
      webhook_code: 'ERROR',
      item_id: plaidItemId,
      error: { error_type: 'ITEM_ERROR', error_code: 'ITEM_LOGIN_REQUIRED' },
    })
    expect(await h.service.handleWebhook(body, signed(body))).toEqual({
      accepted: true,
      action: 'needs-reconnect',
    })
    expect((await h.repo.getItem(OWNER, itemId))?.status).toBe('needs_reconnect')
  })

  it('rejects an unsigned or tampered webhook before reading it', async () => {
    const { h, itemId, plaidItemId } = await connected()
    const body = JSON.stringify({
      webhook_type: 'ITEM',
      webhook_code: 'ERROR',
      item_id: plaidItemId,
      error: { error_type: 'ITEM_ERROR', error_code: 'ITEM_LOGIN_REQUIRED' },
    })
    expect(await h.service.handleWebhook(body, null)).toEqual({
      accepted: false,
      reason: 'missing-signature',
    })
    const tampered = body.replace('ITEM_LOGIN_REQUIRED', 'ITEM_LOCKED')
    expect(await h.service.handleWebhook(tampered, signed(body))).toEqual({
      accepted: false,
      reason: 'body-mismatch',
    })
    expect((await h.repo.getItem(OWNER, itemId))?.status).toBe('active')
  })

  it('rejects a stale webhook', async () => {
    const { h, plaidItemId } = await connected()
    const body = JSON.stringify({
      webhook_type: 'TRANSACTIONS',
      webhook_code: 'SYNC_UPDATES_AVAILABLE',
      item_id: plaidItemId,
    })
    const sixMinutesAgo = Math.floor(NOW / 1000) - 6 * 60
    expect(await h.service.handleWebhook(body, signed(body, sixMinutesAgo))).toEqual({
      accepted: false,
      reason: 'stale',
    })
  })

  it('looks a webhook key up at Plaid once, however many webhooks name it', async () => {
    const { h, plaidItemId } = await connected()
    const lookups: string[] = []
    const getKey = h.plaid.getWebhookKey.bind(h.plaid)
    h.plaid.getWebhookKey = async (kid) => {
      lookups.push(kid)
      return getKey(kid)
    }
    const body = JSON.stringify({
      webhook_type: 'TRANSACTIONS',
      webhook_code: 'SYNC_UPDATES_AVAILABLE',
      item_id: plaidItemId,
    })
    await h.service.handleWebhook(body, signed(body))
    await h.service.handleWebhook(body, signed(body))
    expect(lookups).toEqual([KEY_ID])
  })

  it('does not call Plaid for a junk signature header', async () => {
    const { h } = await connected()
    const lookups: string[] = []
    h.plaid.getWebhookKey = async (kid) => {
      lookups.push(kid)
      return null
    }
    const junk = webhookSigner('not a key id!').sign('{}', Math.floor(NOW / 1000))
    expect((await h.service.handleWebhook('{}', junk)).accepted).toBe(false)
    expect(lookups).toEqual([])
  })

  it('syncs on SYNC_UPDATES_AVAILABLE, for the user on the stored Item row', async () => {
    const { h, plaidItemId } = await connected()
    const body = JSON.stringify({
      webhook_type: 'TRANSACTIONS',
      webhook_code: 'SYNC_UPDATES_AVAILABLE',
      item_id: plaidItemId,
      // Anything else in the body is ignored, including a user id.
      user_id: STRANGER,
    })
    expect(await h.service.handleWebhook(body, signed(body))).toEqual({
      accepted: true,
      action: 'synced',
    })
  })
})
