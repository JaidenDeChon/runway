/**
 * What the Plaid service needs from the outside world, as two narrow
 * interfaces: Plaid itself, and the privileged database.
 *
 * Narrow on purpose. The flows in `service.ts` are tested with fakes of these
 * (no network, no database), and the real implementations
 * (`plaid-api.ts`, `repository.ts`) are each the one place their dependency is
 * touched: Plaid's SDK in one file, the service-role key in one file.
 */

import type { PlaidAccountLike } from './balances'
import type { LinkTokenRequest } from './link-token'
import type { PlaidWebhookKey } from './webhook-verification'

// ── Plaid ───────────────────────────────────────────────────────────────────

export interface PlaidPort {
  createLinkToken(request: LinkTokenRequest): Promise<{ linkToken: string; expiration: string }>
  exchangePublicToken(publicToken: string): Promise<{ accessToken: string; plaidItemId: string }>
  /** The Item's institution, from `/item/get`. `null` when Plaid does not say. */
  getItemInstitution(accessToken: string): Promise<string | null>
  /** The institution's display name, from `/institutions/get_by_id`. */
  getInstitutionName(institutionId: string): Promise<string>
  /** `/accounts/get`: free, and returns Plaid's cached balances. Never the billed live call. */
  getAccounts(accessToken: string): Promise<readonly PlaidAccountLike[]>
  removeItem(accessToken: string): Promise<void>
  getWebhookKey(kid: string): Promise<PlaidWebhookKey | null>
}

// ── The privileged database ─────────────────────────────────────────────────

/** The longest institution or account name the tables accept (their check constraints). */
export const PLAID_LABEL_MAX_LENGTH = 200
/** The longest account mask `plaid_accounts.mask` accepts. */
export const PLAID_MASK_MAX_LENGTH = 10

export type ItemStatus = 'active' | 'needs_reconnect' | 'removed'
export type PlaidAccountState = 'unmapped' | 'linked' | 'skipped' | 'stopped'

export interface ItemRow {
  readonly id: string
  readonly userId: string
  readonly plaidItemId: string
  readonly institutionId: string
  readonly institutionName: string
  readonly status: ItemStatus
  readonly errorCode: string | null
  readonly lastSyncedAt: string | null
}

export interface PlaidAccountRow {
  readonly id: string
  readonly itemId: string
  readonly plaidAccountId: string
  readonly accountId: string | null
  readonly state: PlaidAccountState
  readonly name: string
  readonly mask: string | null
  readonly type: string
  readonly subtype: string | null
  readonly isoCurrencyCode: string | null
}

export interface ReportedAccount {
  readonly plaidAccountId: string
  readonly name: string
  readonly mask: string | null
  readonly type: string
  readonly subtype: string | null
  readonly isoCurrencyCode: string | null
}

export interface OwnAccount {
  readonly id: string
  readonly archivedOn: string | null
}

/**
 * Every method takes the user id it acts for and filters on it. The id comes
 * from `requireUser(event)` or from a stored Item row, never from a request
 * (ADR 0004, "Sync and custody").
 */
export interface PlaidRepository {
  // Items
  findLiveItemForInstitution(userId: string, institutionId: string): Promise<ItemRow | null>
  insertItem(
    userId: string,
    item: { plaidItemId: string; institutionId: string; institutionName: string },
  ): Promise<ItemRow>
  getItem(userId: string, itemId: string): Promise<ItemRow | null>
  listItems(userId: string): Promise<readonly ItemRow[]>
  /** Every Item, across users, that is not removed: the daily job's work list. */
  listItemsToSync(): Promise<readonly ItemRow[]>
  /** The webhook's lookup. The user id on the returned row is the only one the webhook uses. */
  findItemByPlaidItemId(plaidItemId: string): Promise<ItemRow | null>
  setItemStatus(
    userId: string,
    itemId: string,
    status: ItemStatus,
    errorCode: string | null,
  ): Promise<void>
  markItemSynced(userId: string, itemId: string, at: Date): Promise<void>

  // Secrets
  saveSecret(userId: string, itemId: string, ciphertext: string): Promise<void>
  readSecret(userId: string, itemId: string): Promise<string | null>
  deleteSecret(userId: string, itemId: string): Promise<void>

  // Plaid accounts
  /** Adds newly reported accounts as unmapped and refreshes the labels of known ones. Never changes a state. */
  recordReportedAccounts(
    userId: string,
    itemId: string,
    accounts: readonly ReportedAccount[],
  ): Promise<void>
  listPlaidAccounts(userId: string, itemId: string): Promise<readonly PlaidAccountRow[]>
  findLinkedByAccount(userId: string, accountId: string): Promise<PlaidAccountRow | null>
  setPlaidAccountState(
    userId: string,
    plaidAccountRowId: string,
    state: PlaidAccountState,
    accountId: string | null,
  ): Promise<void>

  // Runway accounts
  findOwnAccount(userId: string, accountId: string): Promise<OwnAccount | null>
  createLinkedAccount(
    userId: string,
    account: { name: string; color: string; balanceCents: number; asOf: string },
  ): Promise<string>
  hideOnDashboard(userId: string, accountId: string): Promise<void>
  recordAccountEvent(
    userId: string,
    event: {
      accountId: string
      kind: 'linked' | 'unlinked'
      institutionName: string | null
      mask: string | null
      occurredOn: string
    },
  ): Promise<void>
  /** Through `save_account_balances`, as `plaid`. The one writer of readings. */
  recordPlaidReadings(
    userId: string,
    readings: readonly { accountId: string; balanceCents: number }[],
    asOf: string,
  ): Promise<void>

  // Settings
  getTimeZone(userId: string): Promise<string | null>
  /** Saves the home time zone only when none is set. Returns the zone in force afterwards. */
  setTimeZoneIfUnset(userId: string, timeZone: string): Promise<void>
}
