import type { IsoDate } from '../dates'
import type { MinorUnits } from '../money'
import type { Transaction } from '../types'

/**
 * The two transactions that record a transfer: `amount` out of `from` and into
 * `to` on `date`, sharing `id` as their group.
 *
 * For seeds and tests. Nothing in the app creates a transfer.
 */
export function transferLegs(transfer: {
  readonly id: string
  readonly from: string
  readonly to: string
  readonly amount: MinorUnits
  readonly date: IsoDate
}): [Transaction, Transaction] {
  const leg = (side: string, accountId: string, amount: MinorUnits): Transaction => ({
    id: `${transfer.id}-${side}`,
    accountId,
    date: transfer.date,
    amount,
    description: 'Transfer',
    transferGroupId: transfer.id,
  })
  return [leg('out', transfer.from, -transfer.amount), leg('in', transfer.to, transfer.amount)]
}
