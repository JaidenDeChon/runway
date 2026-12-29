/**
 * What a bank's exported file comes down to, whatever format it was in, and
 * the rules both readers share (`csv.ts`, `ofx.ts`).
 *
 * Pure text in, plain data out: nothing here opens a file or stores a row. The
 * file itself never leaves the browser.
 */

import type { IsoDate } from '../dates'
import { compareDates, maxDate, minDate } from '../dates'
import type { MinorUnits } from '../money'

/** `transactions.description` allows this many characters. */
export const MAX_DESCRIPTION_LENGTH = 200

export interface StatementTransaction {
  readonly date: IsoDate
  /** Signed: money in is positive, money out negative. */
  readonly amount: MinorUnits
  readonly description: string
  /**
   * Names this transaction the same way every time the same file, or an
   * overlapping one, is read. The database holds it unique per account, which
   * is what makes importing twice add nothing.
   */
  readonly sourceKey: string
}

export interface StatementBalance {
  readonly amount: MinorUnits
  readonly asOf: IsoDate
}

export interface Statement {
  readonly transactions: readonly StatementTransaction[]
  /** The days this statement is a complete record of, both ends included. */
  readonly coversFrom: IsoDate
  readonly coversTo: IsoDate
  readonly balance: StatementBalance | null
}

/** A file that can't be read. The message is written for the person importing it. */
export class UnreadableStatement extends Error {
  override readonly name = 'UnreadableStatement'
}

/** One line, single-spaced, short enough to store. */
export function tidyDescription(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, MAX_DESCRIPTION_LENGTH).trim()
}

/**
 * Turns base keys into unique ones by numbering repeats in file order.
 *
 * Two identical coffees on one day are two transactions, and an overlapping
 * export lists both again, so the first keeps the plain key and the second gets
 * `#2` every time.
 */
export function numberRepeats(baseKeys: readonly string[]): string[] {
  const seen = new Map<string, number>()
  return baseKeys.map((key) => {
    const count = (seen.get(key) ?? 0) + 1
    seen.set(key, count)
    return count === 1 ? key : `${key}#${count}`
  })
}

export interface TrimmedStatement {
  readonly statement: Statement
  /** Transactions dated after today, which are not history yet. */
  readonly futureCount: number
}

/**
 * Cuts a statement off at `today`. Some banks list scheduled payments; they
 * have not happened, and the forecast already has its own view of the future.
 */
export function trimToToday(statement: Statement, today: IsoDate): TrimmedStatement {
  const transactions = statement.transactions.filter(({ date }) => compareDates(date, today) <= 0)
  const balance =
    statement.balance && compareDates(statement.balance.asOf, today) <= 0 ? statement.balance : null
  return {
    statement: {
      transactions,
      coversFrom: minDate(statement.coversFrom, today),
      coversTo: minDate(statement.coversTo, today),
      balance,
    },
    futureCount: statement.transactions.length - transactions.length,
  }
}

/** The first and last day any of `transactions` falls on, or `null` for none. */
export function dateSpan(
  transactions: readonly { readonly date: IsoDate }[],
): { readonly from: IsoDate; readonly to: IsoDate } | null {
  const [first] = transactions
  if (!first) return null
  return transactions.reduce(
    (span, { date }) => ({ from: minDate(span.from, date), to: maxDate(span.to, date) }),
    { from: first.date, to: first.date },
  )
}
