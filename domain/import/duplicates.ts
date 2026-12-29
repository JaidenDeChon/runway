/**
 * Telling a new transaction from one that is already stored.
 *
 * Exports overlap: last month's file and this month's share a week. The same
 * file read twice gives the same `sourceKey`s, so those are certain. The same
 * transaction can also arrive from another file format, worded differently and
 * under another key; matching day and amount is a strong hint there, not proof,
 * so it is put to the person importing.
 */

import type { IsoDate } from '../dates'
import type { MinorUnits } from '../money'
import type { StatementTransaction } from './statement'

export interface StoredTransaction {
  readonly date: IsoDate
  readonly amount: MinorUnits
  /** `null` for a transaction no import created. */
  readonly sourceKey: string | null
}

export type ImportStatus = 'new' | 'already-imported' | 'possible-duplicate'

export interface ImportCandidate {
  readonly transaction: StatementTransaction
  readonly status: ImportStatus
}

/**
 * Classifies each transaction against what the account already holds.
 *
 * A stored transaction accounts for one candidate at most. Two $5 coffees on a
 * day with one $5 purchase already stored are one possible duplicate and one
 * new transaction, not two of either.
 */
export function findDuplicates(
  transactions: readonly StatementTransaction[],
  stored: readonly StoredTransaction[],
): ImportCandidate[] {
  const incomingKeys = new Set(transactions.map(({ sourceKey }) => sourceKey))
  const storedKeys = new Set<string>()
  const unexplained = new Map<string, number>()
  const dayAndAmount = (entry: { date: IsoDate; amount: MinorUnits }): string =>
    `${entry.date}:${entry.amount}`

  for (const entry of stored) {
    if (entry.sourceKey !== null) storedKeys.add(entry.sourceKey)
    if (entry.sourceKey !== null && incomingKeys.has(entry.sourceKey)) continue
    const key = dayAndAmount(entry)
    unexplained.set(key, (unexplained.get(key) ?? 0) + 1)
  }

  return transactions.map((transaction) => {
    if (storedKeys.has(transaction.sourceKey)) return { transaction, status: 'already-imported' }
    const key = dayAndAmount(transaction)
    const left = unexplained.get(key) ?? 0
    if (left === 0) return { transaction, status: 'new' }
    unexplained.set(key, left - 1)
    return { transaction, status: 'possible-duplicate' }
  })
}
