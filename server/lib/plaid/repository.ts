/**
 * `PlaidRepository` over Supabase, through the service-role client.
 *
 * The only importer of `server/lib/supabase-admin.ts`
 * (`tests/guards/service-role-reader.test.ts`). It holds the service-role key
 * because three things have no session to act through: Plaid's webhook, the
 * daily sync, and `plaid_item_secrets`, which no session may read at all.
 *
 * RLS does not apply to this client, so the rule it would have enforced is
 * written into every query instead: each one filters on the `userId` it was
 * given, and that id comes from `requireUser(event)` or from a stored Item
 * row, never from a request. The composite foreign keys still hold, so a
 * row can never point at another user's account even if a filter were wrong.
 *
 * Errors are rethrown as `PlaidStoreError` carrying the operation and the
 * Postgres code only. A Postgres message can quote a row.
 */

import type { Database } from '#shared/supabase/database.types'
import { type AdminClient, type AdminRuntimeConfig, createAdminClient } from '../supabase-admin'
import {
  type ItemRow,
  type ItemStatus,
  type OwnAccount,
  PLAID_LABEL_MAX_LENGTH,
  PLAID_MASK_MAX_LENGTH,
  type PlaidAccountRow,
  type PlaidAccountState,
  type PlaidRepository,
  type ReportedAccount,
} from './ports'

export class PlaidStoreError extends Error {
  readonly code: string | null

  constructor(operation: string, code: string | null | undefined) {
    super(`Plaid storage failed: ${operation}${code ? ` (${code})` : ''}.`)
    this.name = 'PlaidStoreError'
    this.code = code ?? null
  }
}

const ITEM_COLUMNS =
  'id, user_id, plaid_item_id, institution_id, institution_name, status, error_code, last_synced_at'
const PLAID_ACCOUNT_COLUMNS =
  'id, item_id, plaid_account_id, account_id, state, name, mask, type, subtype, iso_currency_code'

type TableRow<Name extends keyof Database['public']['Tables']> =
  Database['public']['Tables'][Name]['Row']

/** The columns `ITEM_COLUMNS` selects, as the generated types describe them. */
type ItemRecord = Pick<
  TableRow<'plaid_items'>,
  | 'id'
  | 'user_id'
  | 'plaid_item_id'
  | 'institution_id'
  | 'institution_name'
  | 'status'
  | 'error_code'
  | 'last_synced_at'
>

/** The columns `PLAID_ACCOUNT_COLUMNS` selects. */
type PlaidAccountRecord = Pick<
  TableRow<'plaid_accounts'>,
  | 'id'
  | 'item_id'
  | 'plaid_account_id'
  | 'account_id'
  | 'state'
  | 'name'
  | 'mask'
  | 'type'
  | 'subtype'
  | 'iso_currency_code'
>

function toItem(row: ItemRecord): ItemRow {
  return {
    id: row.id,
    userId: row.user_id,
    plaidItemId: row.plaid_item_id,
    institutionId: row.institution_id,
    institutionName: row.institution_name,
    // `status` is text with a check constraint, so the generated type is `string`.
    status: row.status as ItemStatus,
    errorCode: row.error_code,
    lastSyncedAt: row.last_synced_at,
  }
}

function toPlaidAccount(row: PlaidAccountRecord): PlaidAccountRow {
  return {
    id: row.id,
    itemId: row.item_id,
    plaidAccountId: row.plaid_account_id,
    accountId: row.account_id,
    // `state` is text with a check constraint, so the generated type is `string`.
    state: row.state as PlaidAccountState,
    name: row.name,
    mask: row.mask,
    type: row.type,
    subtype: row.subtype,
    isoCurrencyCode: row.iso_currency_code,
  }
}

/** Plaid's labels are display text with limits the table enforces; keep a long one from failing a sync. */
function clip(text: string, max: number): string {
  const trimmed = text.trim()
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed || '—'
}

interface StoreResult {
  readonly data: unknown
  readonly error: { readonly code?: string } | null
}

/** A write, or a read of at most one row: `null` is a real answer. */
function check<R extends StoreResult>(operation: string, result: R): R['data'] {
  if (result.error) throw new PlaidStoreError(operation, result.error.code)
  return result.data
}

/** A read or write that must return exactly one row. */
function one<R extends StoreResult>(operation: string, result: R): NonNullable<R['data']> {
  const data = check(operation, result)
  if (data === null || data === undefined) throw new PlaidStoreError(operation, 'no row')
  return data as NonNullable<R['data']>
}

/** A read of many rows. */
function list<R extends StoreResult>(operation: string, result: R): NonNullable<R['data']> {
  return (check(operation, result) ?? []) as NonNullable<R['data']>
}

export function createPlaidRepository(db: AdminClient): PlaidRepository {
  return {
    async findLiveItemForInstitution(userId, institutionId) {
      const data = check(
        'find item for institution',
        await db
          .from('plaid_items')
          .select(ITEM_COLUMNS)
          .eq('user_id', userId)
          .eq('institution_id', institutionId)
          .neq('status', 'removed')
          .maybeSingle(),
      )
      return data ? toItem(data) : null
    },

    async insertItem(userId, item) {
      const data = one(
        'insert item',
        await db
          .from('plaid_items')
          .insert({
            user_id: userId,
            plaid_item_id: item.plaidItemId,
            institution_id: item.institutionId,
            institution_name: clip(item.institutionName, PLAID_LABEL_MAX_LENGTH),
          })
          .select(ITEM_COLUMNS)
          .single(),
      )
      return toItem(data)
    },

    async getItem(userId, itemId) {
      const data = check(
        'get item',
        await db
          .from('plaid_items')
          .select(ITEM_COLUMNS)
          .eq('user_id', userId)
          .eq('id', itemId)
          .maybeSingle(),
      )
      return data ? toItem(data) : null
    },

    async listItems(userId) {
      const data = list(
        'list items',
        await db
          .from('plaid_items')
          .select(ITEM_COLUMNS)
          .eq('user_id', userId)
          .neq('status', 'removed')
          .order('created_at'),
      )
      return data.map(toItem)
    },

    async listItemsToSync() {
      const data = list(
        'list items to sync',
        await db
          .from('plaid_items')
          .select(ITEM_COLUMNS)
          .neq('status', 'removed')
          .order('created_at'),
      )
      return data.map(toItem)
    },

    async findItemByPlaidItemId(plaidItemId) {
      const data = check(
        'find item by plaid id',
        await db
          .from('plaid_items')
          .select(ITEM_COLUMNS)
          .eq('plaid_item_id', plaidItemId)
          .maybeSingle(),
      )
      return data ? toItem(data) : null
    },

    async setItemStatus(userId, itemId, status, errorCode) {
      check(
        'set item status',
        await db
          .from('plaid_items')
          .update({ status, error_code: status === 'needs_reconnect' ? errorCode : null })
          .eq('user_id', userId)
          .eq('id', itemId),
      )
    },

    async markItemSynced(userId, itemId, at) {
      check(
        'mark item synced',
        await db
          .from('plaid_items')
          .update({ last_synced_at: at.toISOString() })
          .eq('user_id', userId)
          .eq('id', itemId),
      )
    },

    async saveSecret(userId, itemId, ciphertext) {
      check(
        'save secret',
        await db
          .from('plaid_item_secrets')
          .upsert({ user_id: userId, item_id: itemId, access_token_ciphertext: ciphertext }),
      )
    },

    async readSecret(userId, itemId) {
      const data = check(
        'read secret',
        await db
          .from('plaid_item_secrets')
          .select('access_token_ciphertext')
          .eq('user_id', userId)
          .eq('item_id', itemId)
          .maybeSingle(),
      )
      return data?.access_token_ciphertext ?? null
    },

    async deleteSecret(userId, itemId) {
      check(
        'delete secret',
        await db.from('plaid_item_secrets').delete().eq('user_id', userId).eq('item_id', itemId),
      )
    },

    async recordReportedAccounts(userId, itemId, accounts: readonly ReportedAccount[]) {
      if (accounts.length === 0) return
      // Labels only: `state` and `account_id` are left out of the upsert, so an
      // existing row keeps its mapping and a new one starts `unmapped`.
      check(
        'record reported accounts',
        await db.from('plaid_accounts').upsert(
          accounts.map((account) => ({
            user_id: userId,
            item_id: itemId,
            plaid_account_id: account.plaidAccountId,
            name: clip(account.name, PLAID_LABEL_MAX_LENGTH),
            mask: account.mask ? account.mask.slice(0, PLAID_MASK_MAX_LENGTH) : null,
            type: account.type,
            subtype: account.subtype,
            iso_currency_code: account.isoCurrencyCode,
          })),
          { onConflict: 'user_id,item_id,plaid_account_id' },
        ),
      )
    },

    async listPlaidAccounts(userId, itemId) {
      const data = list(
        'list plaid accounts',
        await db
          .from('plaid_accounts')
          .select(PLAID_ACCOUNT_COLUMNS)
          .eq('user_id', userId)
          .eq('item_id', itemId)
          .order('created_at'),
      )
      return data.map(toPlaidAccount)
    },

    async findLinkedByAccount(userId, accountId) {
      const data = check(
        'find linked account',
        await db
          .from('plaid_accounts')
          .select(PLAID_ACCOUNT_COLUMNS)
          .eq('user_id', userId)
          .eq('account_id', accountId)
          .eq('state', 'linked')
          .maybeSingle(),
      )
      return data ? toPlaidAccount(data) : null
    },

    async setPlaidAccountState(userId, plaidAccountRowId, state, accountId) {
      check(
        'set plaid account state',
        await db
          .from('plaid_accounts')
          .update({ state, account_id: accountId })
          .eq('user_id', userId)
          .eq('id', plaidAccountRowId),
      )
    },

    async findOwnAccount(userId, accountId): Promise<OwnAccount | null> {
      const data = check(
        'find own account',
        await db
          .from('accounts')
          .select('id, archived_on')
          .eq('user_id', userId)
          .eq('id', accountId)
          .maybeSingle(),
      )
      return data ? { id: data.id, archivedOn: data.archived_on } : null
    },

    async createLinkedAccount(userId, account) {
      const data = one(
        'create linked account',
        await db
          .from('accounts')
          .insert({
            user_id: userId,
            name: account.name,
            color: account.color,
            balance_cents: account.balanceCents,
            balance_as_of: account.asOf,
            balance_source: 'plaid',
          })
          .select('id')
          .single(),
      )
      return data.id
    },

    async hideOnDashboard(userId, accountId) {
      check(
        'hide on dashboard',
        await db
          .from('dashboard_hidden_accounts')
          .upsert({ user_id: userId, account_id: accountId }, { ignoreDuplicates: true }),
      )
    },

    async recordAccountEvent(userId, event) {
      check(
        'record account event',
        await db.from('account_events').insert({
          user_id: userId,
          account_id: event.accountId,
          kind: event.kind,
          institution_name: event.institutionName,
          mask: event.mask,
          occurred_on: event.occurredOn,
        }),
      )
    },

    async recordPlaidReadings(userId, readings, asOf) {
      if (readings.length === 0) return
      // The database decides what a Plaid reading may overwrite (never a
      // same-day manual one, never a later reading); see the migration.
      check(
        'record plaid readings',
        await db.rpc('save_account_balances', {
          p_account_ids: readings.map((reading) => reading.accountId),
          p_balance_cents: readings.map((reading) => reading.balanceCents),
          p_as_of: asOf,
          p_source: 'plaid',
          p_user_id: userId,
        }),
      )
    },

    async getTimeZone(userId) {
      const data = check(
        'get time zone',
        await db.from('user_settings').select('time_zone').eq('user_id', userId).maybeSingle(),
      )
      return data?.time_zone ?? null
    },

    async setTimeZoneIfUnset(userId, timeZone) {
      check(
        'set time zone',
        await db
          .from('user_settings')
          .update({ time_zone: timeZone })
          .eq('user_id', userId)
          .is('time_zone', null),
      )
    },
  }
}

/** The repository the running server uses: over a fresh service-role client. */
export function plaidRepositoryFor(runtime: AdminRuntimeConfig): PlaidRepository {
  return createPlaidRepository(createAdminClient(runtime))
}
