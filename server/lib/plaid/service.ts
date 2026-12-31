/**
 * Every Plaid flow Runway has, written once against two narrow ports.
 *
 * The routes under `server/api/plaid/` and the daily job are thin: they learn
 * who is calling (or, for the webhook and the job, read it off a stored Item
 * row), build a service, and call one function here. Keeping the flows here
 * means they are tested end to end with fakes, and that there is exactly one
 * sync function whatever triggered it (ADR 0004, "One sync function, three
 * triggers").
 *
 * **Logging.** Errors name Item ids, account ids, Plaid error codes and
 * counts. Never a balance, an amount, a description or a token.
 */

import { todayIn } from '../../../domain/dates'
import {
  hiddenFromDashboardByDefault,
  linkabilityOf,
  type PlaidAccountLike,
  readingCentsFor,
} from './balances'
import { mayLinkBanks, type PlaidConfig } from './config'
import { plaidErrorOf, reconnectCodeFor, webhookActionFor } from './item-errors'
import { linkTokenRequest } from './link-token'
import type { ItemRow, PlaidAccountRow, PlaidPort, PlaidRepository, ReportedAccount } from './ports'
import type { AccountChoice } from './requests'
import { decryptAccessToken, encryptAccessToken } from './token-crypto'
import type { WebhookKeyCache } from './webhook-keys'
import { verifyPlaidWebhook, type WebhookRejection } from './webhook-verification'

/** A refusal the route turns into an HTTP error. `message` is safe to show the owner. */
export class PlaidServiceError extends Error {
  constructor(
    readonly statusCode: 400 | 403 | 404 | 409 | 422 | 502,
    message: string,
  ) {
    super(message)
    this.name = 'PlaidServiceError'
  }
}

export interface PlaidServiceDeps {
  readonly config: PlaidConfig
  readonly plaid: PlaidPort
  readonly repo: PlaidRepository
  /** Milliseconds since the epoch. Injected so "today" is a parameter, as in `domain/`. */
  readonly now: () => number
  /**
   * Plaid's webhook keys, cached. Shared across requests by the caller, so an
   * unverified webhook cannot buy one Plaid call per request.
   */
  readonly webhookKeys: WebhookKeyCache
  /** Where operational messages go. Defaults to the console; tests capture it. */
  readonly log?: (message: string, details: Record<string, string | number | null>) => void
}

/** What the mapping screen shows for one bank account. The balance is the owner's own. */
export interface ReportedAccountView {
  readonly plaidAccountId: string
  readonly name: string
  readonly mask: string | null
  readonly type: string
  readonly subtype: string | null
  readonly balanceCents: number | null
  readonly state: PlaidAccountRow['state']
  readonly linkable: boolean
  readonly reason: string | null
}

export type ItemSyncOutcome = 'synced' | 'needs-reconnect' | 'failed' | 'no-time-zone' | 'removed'

export interface ItemSyncResult {
  readonly itemId: string
  readonly outcome: ItemSyncOutcome
  readonly readings: number
}

export type WebhookResult =
  | { readonly accepted: false; readonly reason: WebhookRejection | 'malformed-body' }
  | { readonly accepted: true; readonly action: string }

const ALLOWLIST_REFUSAL =
  'Connecting a bank is not enabled for this account. Ask the owner of this Runway to add you.'

const ALREADY_CONNECTED_REFUSAL =
  'This bank is already connected. Use Reconnect on it instead of connecting it again.'

/** Plaid's account as the repository stores it. The repository clips labels to the table's limits. */
function toReported(account: PlaidAccountLike): ReportedAccount {
  return {
    plaidAccountId: account.account_id,
    name: account.name || account.official_name || 'Account',
    mask: account.mask || null,
    type: account.type,
    subtype: account.subtype ?? null,
    isoCurrencyCode: account.balances.iso_currency_code ?? null,
  }
}

export function createPlaidService(deps: PlaidServiceDeps) {
  const { config, plaid, repo } = deps
  const log =
    deps.log ??
    ((message: string, details: Record<string, string | number | null>) =>
      console.error(message, details))

  function assertMayLink(userId: string): void {
    if (!mayLinkBanks(config, userId)) throw new PlaidServiceError(403, ALLOWLIST_REFUSAL)
  }

  async function accessTokenFor(item: ItemRow): Promise<string> {
    const stored = await repo.readSecret(item.userId, item.id)
    if (!stored) {
      throw new PlaidServiceError(
        409,
        'This connection has no stored access. Connect the bank again.',
      )
    }
    return decryptAccessToken(stored, config.tokenKey, item.id)
  }

  async function today(userId: string): Promise<string | null> {
    const zone = await repo.getTimeZone(userId)
    return zone ? todayIn(zone, deps.now()) : null
  }

  async function requireItem(userId: string, itemId: string): Promise<ItemRow> {
    const item = await repo.getItem(userId, itemId)
    if (!item || item.status === 'removed') {
      throw new PlaidServiceError(404, 'That bank connection was not found.')
    }
    return item
  }

  function viewOf(row: PlaidAccountRow, live: PlaidAccountLike | undefined): ReportedAccountView {
    const linkability = live ? linkabilityOf(live) : null
    return {
      plaidAccountId: row.plaidAccountId,
      name: row.name,
      mask: row.mask,
      type: row.type,
      subtype: row.subtype,
      balanceCents: live ? readingCentsFor(live) : null,
      state: row.state,
      linkable: linkability?.linkable ?? false,
      reason:
        linkability === null
          ? 'Plaid no longer reports this account.'
          : linkability.linkable
            ? null
            : linkability.reason,
    }
  }

  /**
   * Records what Plaid just reported for an Item and reads back the stored
   * rows, with Plaid's accounts indexed by id. Every flow that reads accounts
   * goes through here, so how a report is reconciled lives in one place.
   */
  async function reconcileAccounts(item: ItemRow, accounts: readonly PlaidAccountLike[]) {
    await repo.recordReportedAccounts(item.userId, item.id, accounts.map(toReported))
    const rows = await repo.listPlaidAccounts(item.userId, item.id)
    const live = new Map(accounts.map((account) => [account.account_id, account]))
    return { rows, live }
  }

  /**
   * The one sync. Reads Plaid's cached balances, records one reading per
   * linked account for the owner's home "today", and keeps the Item's status
   * honest: an Item error the owner must repair becomes `needs_reconnect`, and
   * a successful read clears it.
   */
  async function syncItem(item: ItemRow): Promise<ItemSyncResult> {
    if (item.status === 'removed') return { itemId: item.id, outcome: 'removed', readings: 0 }

    const asOf = await today(item.userId)
    if (!asOf) {
      log('plaid sync skipped: no home time zone', { itemId: item.id })
      return { itemId: item.id, outcome: 'no-time-zone', readings: 0 }
    }

    let accounts: readonly PlaidAccountLike[]
    try {
      accounts = await plaid.getAccounts(await accessTokenFor(item))
    } catch (thrown) {
      const plaidError = plaidErrorOf(thrown)
      const code = reconnectCodeFor(plaidError)
      if (code) {
        await repo.setItemStatus(item.userId, item.id, 'needs_reconnect', code)
        log('plaid item needs reconnect', { itemId: item.id, code })
        return { itemId: item.id, outcome: 'needs-reconnect', readings: 0 }
      }
      log('plaid sync failed', {
        itemId: item.id,
        code: plaidError?.error_code ?? (thrown instanceof Error ? thrown.name : 'unknown'),
      })
      return { itemId: item.id, outcome: 'failed', readings: 0 }
    }

    const { rows, live: byPlaidId } = await reconcileAccounts(item, accounts)

    const readings: { accountId: string; balanceCents: number }[] = []
    for (const row of rows) {
      if (row.state !== 'linked' || !row.accountId) continue
      const live = byPlaidId.get(row.plaidAccountId)
      if (!live || !linkabilityOf(live).linkable) continue
      const cents = readingCentsFor(live)
      if (cents === null) continue
      readings.push({ accountId: row.accountId, balanceCents: cents })
    }

    if (readings.length > 0) await repo.recordPlaidReadings(item.userId, readings, asOf)
    if (item.status !== 'active') await repo.setItemStatus(item.userId, item.id, 'active', null)
    await repo.markItemSynced(item.userId, item.id, new Date(deps.now()))
    return { itemId: item.id, outcome: 'synced', readings: readings.length }
  }

  return {
    /** Starts Plaid Link: a new connection, or update mode for an existing Item. */
    async createLinkToken(userId: string, itemId: string | null) {
      assertMayLink(userId)
      if (itemId === null) {
        return plaid.createLinkToken(linkTokenRequest({ userId, webhookUrl: config.webhookUrl }))
      }
      const item = await requireItem(userId, itemId)
      return plaid.createLinkToken(
        linkTokenRequest({
          userId,
          webhookUrl: config.webhookUrl,
          accessToken: await accessTokenFor(item),
        }),
      )
    },

    /**
     * Finishes a new connection: refuses a bank that is already connected,
     * exchanges the public token, stores the access token encrypted, saves the
     * home time zone on the first link, and reports the Item's accounts for
     * the mapping screen.
     */
    async exchange(
      userId: string,
      input: { publicToken: string; institutionId: string; timeZone: string | null },
    ) {
      assertMayLink(userId)

      // Checked before the exchange: in production, the exchange is what
      // creates the access token that spends a Trial slot.
      if (await repo.findLiveItemForInstitution(userId, input.institutionId)) {
        throw new PlaidServiceError(409, ALREADY_CONNECTED_REFUSAL)
      }

      const { accessToken, plaidItemId } = await plaid.exchangePublicToken(input.publicToken)

      // Link's metadata came from the browser, so it is checked against Plaid.
      const institutionId = (await plaid.getItemInstitution(accessToken)) ?? input.institutionId
      if (
        institutionId !== input.institutionId &&
        (await repo.findLiveItemForInstitution(userId, institutionId))
      ) {
        await plaid.removeItem(accessToken)
        throw new PlaidServiceError(409, ALREADY_CONNECTED_REFUSAL)
      }

      const institutionName = await plaid.getInstitutionName(institutionId)

      let item: ItemRow
      try {
        item = await repo.insertItem(userId, { plaidItemId, institutionId, institutionName })
        await repo.saveSecret(
          userId,
          item.id,
          encryptAccessToken(accessToken, config.tokenKey, item.id),
        )
      } catch (thrown) {
        // Whatever failed, Runway now holds no record of this Item, so Plaid
        // must not keep it either: a token nobody can find is a slot nobody
        // can use.
        await plaid.removeItem(accessToken).catch(() => undefined)
        throw thrown
      }

      if (input.timeZone) await repo.setTimeZoneIfUnset(userId, input.timeZone)

      const { rows, live } = await reconcileAccounts(item, await plaid.getAccounts(accessToken))

      return {
        itemId: item.id,
        institutionName,
        accounts: rows.map((row) => viewOf(row, live.get(row.plaidAccountId))),
      }
    },

    /** Whether this user may link, and their connections, for the settings and accounts screens. */
    async status(userId: string) {
      const items = await repo.listItems(userId)
      return {
        environment: config.environment,
        mayLink: mayLinkBanks(config, userId),
        items: items.map((item) => ({
          id: item.id,
          institutionName: item.institutionName,
          status: item.status,
          errorCode: item.errorCode,
          lastSyncedAt: item.lastSyncedAt,
        })),
      }
    },

    /** The Item's accounts as the mapping screen shows them, read fresh from Plaid. */
    async listItemAccounts(userId: string, itemId: string) {
      const item = await requireItem(userId, itemId)
      const { rows, live } = await reconcileAccounts(
        item,
        await plaid.getAccounts(await accessTokenFor(item)),
      )
      return rows.map((row) => viewOf(row, live.get(row.plaidAccountId)))
    },

    /**
     * Applies the owner's choice for each bank account: adopt an existing
     * Runway account, create a new one, or skip. Then records today's reading.
     */
    async applyChoices(userId: string, itemId: string, choices: readonly AccountChoice[]) {
      const item = await requireItem(userId, itemId)
      const asOf = await today(userId)
      if (!asOf) {
        throw new PlaidServiceError(422, 'Set your home time zone before linking accounts.')
      }

      const reconciled = await reconcileAccounts(
        item,
        await plaid.getAccounts(await accessTokenFor(item)),
      )
      const rows = new Map(reconciled.rows.map((row) => [row.plaidAccountId, row]))
      const live = reconciled.live

      // Validate every choice before writing any, so a refusal leaves nothing half-done.
      for (const choice of choices) {
        const row = rows.get(choice.plaidAccountId)
        const account = live.get(choice.plaidAccountId)
        if (!row || !account) {
          throw new PlaidServiceError(404, 'One of those bank accounts is not on this connection.')
        }
        if (choice.action === 'skip') {
          if (row.state === 'linked') {
            throw new PlaidServiceError(409, 'Stop syncing that account instead of skipping it.')
          }
          continue
        }
        if (row.state === 'linked') {
          throw new PlaidServiceError(409, 'One of those bank accounts is already linked.')
        }
        const linkability = linkabilityOf(account)
        if (!linkability.linkable) throw new PlaidServiceError(422, linkability.reason)
        if (choice.action === 'create' && readingCentsFor(account) === null) {
          throw new PlaidServiceError(
            422,
            'Plaid has not reported a balance for that account yet. Try again shortly.',
          )
        }
        if (choice.action === 'adopt') {
          const own = await repo.findOwnAccount(userId, choice.accountId)
          if (!own) throw new PlaidServiceError(404, 'That Runway account was not found.')
          if (own.archivedOn) {
            throw new PlaidServiceError(409, 'Restore that account before linking it.')
          }
          if (await repo.findLinkedByAccount(userId, choice.accountId)) {
            throw new PlaidServiceError(409, 'That Runway account is already linked to a bank.')
          }
        }
      }

      for (const choice of choices) {
        const row = rows.get(choice.plaidAccountId)
        const account = live.get(choice.plaidAccountId)
        if (!row || !account) continue

        if (choice.action === 'skip') {
          await repo.setPlaidAccountState(userId, row.id, 'skipped', null)
          continue
        }

        const accountId =
          choice.action === 'adopt'
            ? choice.accountId
            : await repo.createLinkedAccount(userId, {
                name: choice.name,
                color: choice.color,
                balanceCents: readingCentsFor(account) ?? 0,
                asOf,
              })

        await repo.setPlaidAccountState(userId, row.id, 'linked', accountId)
        await repo.recordAccountEvent(userId, {
          accountId,
          kind: 'linked',
          institutionName: item.institutionName,
          mask: row.mask,
          occurredOn: asOf,
        })
        if (hiddenFromDashboardByDefault(account.type)) {
          await repo.hideOnDashboard(userId, accountId)
        }
      }

      return syncItem(item)
    },

    /** On-demand sync of every connection the caller has: page load and the Refresh button. */
    async refresh(userId: string): Promise<readonly ItemSyncResult[]> {
      const items = await repo.listItems(userId)
      const results: ItemSyncResult[] = []
      for (const item of items) {
        if (item.status === 'removed') continue
        results.push(await syncItem(item))
      }
      return results
    },

    /**
     * Turns a linked account manual, keeping every reading. On the last linked
     * account of an Item, also removes the Item at Plaid and deletes its token.
     * On the Trial plan that does not give the slot back; the confirmation
     * screen says so.
     */
    async stopSyncing(userId: string, accountId: string) {
      const linked = await repo.findLinkedByAccount(userId, accountId)
      if (!linked) throw new PlaidServiceError(404, 'That account is not linked to a bank.')
      const item = await repo.getItem(userId, linked.itemId)
      if (!item) throw new PlaidServiceError(404, 'That bank connection was not found.')

      const occurredOn = (await today(userId)) ?? todayIn('UTC', deps.now())
      await repo.setPlaidAccountState(userId, linked.id, 'stopped', accountId)
      await repo.recordAccountEvent(userId, {
        accountId,
        kind: 'unlinked',
        institutionName: item.institutionName,
        mask: linked.mask,
        occurredOn,
      })

      const stillLinked = (await repo.listPlaidAccounts(userId, item.id)).some(
        (row) => row.state === 'linked',
      )
      if (stillLinked || item.status === 'removed') return { itemRemoved: false }

      const stored = await repo.readSecret(userId, item.id)
      if (stored) {
        try {
          await plaid.removeItem(decryptAccessToken(stored, config.tokenKey, item.id))
        } catch (thrown) {
          // The account is manual either way. Keep the token so removal can be
          // retried, rather than forget an Item Plaid still has.
          log('plaid item removal failed', {
            itemId: item.id,
            code: plaidErrorOf(thrown)?.error_code ?? 'unknown',
          })
          throw new PlaidServiceError(
            502,
            'The account is now manual, but Plaid could not be told to stop. Try again later.',
          )
        }
        await repo.deleteSecret(userId, item.id)
      }
      await repo.setItemStatus(userId, item.id, 'removed', null)
      return { itemRemoved: true }
    },

    /**
     * Plaid's webhook. Verified before the body is parsed; the user it acts
     * for is the one on the stored Item row.
     */
    async handleWebhook(rawBody: string, signature: string | null): Promise<WebhookResult> {
      const verification = await verifyPlaidWebhook({
        body: rawBody,
        signature,
        now: deps.now(),
        getKey: (kid) => deps.webhookKeys.get(kid, (id) => plaid.getWebhookKey(id)),
      })
      if (!verification.ok) return { accepted: false, reason: verification.reason }

      let body: unknown
      try {
        body = JSON.parse(rawBody)
      } catch {
        return { accepted: false, reason: 'malformed-body' }
      }

      const action = webhookActionFor(body)
      if (action.kind === 'ignore') return { accepted: true, action: 'ignored' }

      const item = await repo.findItemByPlaidItemId(action.plaidItemId)
      if (!item || item.status === 'removed') return { accepted: true, action: 'unknown-item' }

      if (action.kind === 'needs-reconnect') {
        await repo.setItemStatus(item.userId, item.id, 'needs_reconnect', action.code)
        log('plaid item needs reconnect', { itemId: item.id, code: action.code })
        return { accepted: true, action: 'needs-reconnect' }
      }

      const result = await syncItem(item)
      return { accepted: true, action: result.outcome }
    },

    /** The daily reading, for every connected Item. One failure does not stop the rest. */
    async runDaily() {
      const counts: Record<ItemSyncOutcome, number> = {
        synced: 0,
        'needs-reconnect': 0,
        failed: 0,
        'no-time-zone': 0,
        removed: 0,
      }
      for (const item of await repo.listItemsToSync()) {
        try {
          counts[(await syncItem(item)).outcome] += 1
        } catch (thrown) {
          counts.failed += 1
          log('plaid daily sync failed', {
            itemId: item.id,
            code: thrown instanceof Error ? thrown.name : 'unknown',
          })
        }
      }
      return counts
    },

    syncItem,
  }
}

export type PlaidService = ReturnType<typeof createPlaidService>
