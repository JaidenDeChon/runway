/**
 * The row↔domain mapping for `transactions`. Pure, no Nuxt imports, so
 * `bun run test:unit` covers it directly — the same shape as
 * `app/lib/supabase/recurring-items.ts`.
 */

import type { Database } from '#shared/supabase/database.types'
import type { Transaction } from '~~/domain/types'

type TransactionRow = Database['public']['Tables']['transactions']['Row']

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
