/**
 * The row↔domain mapping for `transactions` and `transaction_imports`. Pure, no
 * Nuxt imports, so `bun run test:unit` covers it directly — the same shape as
 * `app/lib/supabase/recurring-items.ts`.
 */

import type { Database } from '#shared/supabase/database.types'
import type { StoredTransaction } from '~~/domain/import/duplicates'
import type { Statement } from '~~/domain/import/statement'
import type { RecordedSpan, Transaction } from '~~/domain/types'

type TransactionRow = Database['public']['Tables']['transactions']['Row']
type TransactionImportRow = Database['public']['Tables']['transaction_imports']['Row']
type ImportArgs = Database['public']['Functions']['import_transactions']['Args']

/** Named columns, never `select('*')` — a column added later is a deliberate addition. */
export const TRANSACTION_COLUMNS =
  'id, account_id, occurred_on, amount_cents, description, transfer_group_id' as const

export type SelectedTransactionRow = Pick<
  TransactionRow,
  'id' | 'account_id' | 'occurred_on' | 'amount_cents' | 'description' | 'transfer_group_id'
>

export function toTransaction(row: SelectedTransactionRow): Transaction {
  return {
    id: row.id,
    accountId: row.account_id,
    date: row.occurred_on,
    // Already signed integer cents — no arithmetic, no coercion.
    amount: row.amount_cents,
    description: row.description,
    ...(row.transfer_group_id ? { transferGroupId: row.transfer_group_id } : {}),
  }
}

/** What duplicate detection compares, and no more. */
export const STORED_TRANSACTION_COLUMNS = 'occurred_on, amount_cents, source_key' as const

export function toStoredTransaction(
  row: Pick<TransactionRow, 'occurred_on' | 'amount_cents' | 'source_key'>,
): StoredTransaction {
  return { date: row.occurred_on, amount: row.amount_cents, sourceKey: row.source_key }
}

export const TRANSACTION_IMPORT_COLUMNS = 'account_id, covers_from, covers_to' as const

export function toRecordedSpan(
  row: Pick<TransactionImportRow, 'account_id' | 'covers_from' | 'covers_to'>,
): RecordedSpan {
  return { accountId: row.account_id, from: row.covers_from, to: row.covers_to }
}

/** One statement as `import_transactions` takes it. A `null` balance is left unsaid. */
export function toImportArgs(accountId: string, statement: Statement): ImportArgs {
  const { transactions, balance } = statement
  return {
    p_account_id: accountId,
    p_covers_from: statement.coversFrom,
    p_covers_to: statement.coversTo,
    p_occurred_on: transactions.map(({ date }) => date),
    p_amount_cents: transactions.map(({ amount }) => amount),
    p_descriptions: transactions.map(({ description }) => description),
    p_source_keys: transactions.map(({ sourceKey }) => sourceKey),
    ...(balance ? { p_balance_cents: balance.amount, p_balance_as_of: balance.asOf } : {}),
  }
}
