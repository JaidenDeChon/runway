/**
 * A household far larger than a real one, for measuring rather than checking.
 *
 * Issue #21 names the scale: 10 accounts, 50 rules, 2 years of history. The
 * history is what grows without anyone deciding it should, so it is generous
 * here: every account is read weekly and has a transaction most days, the way
 * a linked or regularly imported account would.
 *
 * Every figure comes from its position, never from a random number, so two
 * runs measure the same work.
 */

import type { IsoDate } from '../dates'
import { addDays } from '../dates'
import type { StoredOccurrenceOverride } from '../overrides'
import type {
  Account,
  BalanceSnapshot,
  RecordedSpan,
  RecurringItem,
  RunwayData,
  Transaction,
} from '../types'
import { ACCOUNT_COLORS, CADENCES } from '../types'

export const LARGE_HOUSEHOLD_TODAY: IsoDate = '2026-08-15'

/** Shared with `tests/integration/query-plans.test.ts`, which fills a database this size. */
export const LARGE_HOUSEHOLD_SIZE = {
  accounts: 10,
  rules: 50,
  historyDays: 730,
  daysBetweenReadings: 7,
} as const

const {
  accounts: ACCOUNTS,
  rules: RULES,
  historyDays: HISTORY_DAYS,
  daysBetweenReadings: DAYS_BETWEEN_READINGS,
} = LARGE_HOUSEHOLD_SIZE
const TRANSACTIONS_PER_DAY = 2
const OVERRIDES = 200

const range = (length: number): number[] => Array.from({ length }, (_, index) => index)
const accountId = (index: number): string => `account-${index % ACCOUNTS}`

export function createLargeHousehold(historyDays: number = HISTORY_DAYS): RunwayData {
  const historyStart = addDays(LARGE_HOUSEHOLD_TODAY, -historyDays)
  const readings = Math.floor(historyDays / DAYS_BETWEEN_READINGS)

  const accounts = range(ACCOUNTS).map(
    (index): Account => ({
      id: accountId(index),
      name: `Account ${index}`,
      balance: 100_000 * (index + 1),
      balanceAsOf: LARGE_HOUSEHOLD_TODAY,
      color: ACCOUNT_COLORS[index % ACCOUNT_COLORS.length] ?? 'chart-2',
      isDiscretionarySource: index === 0,
    }),
  )

  const recurringItems = range(RULES).map(
    (index): RecurringItem => ({
      id: `rule-${index}`,
      name: `Rule ${index}`,
      kind: index % 5 === 0 ? 'income' : 'bill',
      amount: 1_000 * (index + 1),
      cadence: CADENCES[index % CADENCES.length] ?? 'monthly',
      accountId: accountId(index),
      nextOccurrence: addDays(historyStart, index),
      isVariable: false,
    }),
  )

  const transactions = accounts.flatMap(({ id }) =>
    range(historyDays * TRANSACTIONS_PER_DAY).map(
      (index): Transaction => ({
        id: `${id}-transaction-${index}`,
        accountId: id,
        date: addDays(historyStart, Math.floor(index / TRANSACTIONS_PER_DAY)),
        amount: index % 9 === 0 ? 20_000 : -(500 + index),
        description: 'Transaction',
      }),
    ),
  )

  const balanceHistory = accounts.flatMap(({ id }) =>
    range(readings).map(
      (index): BalanceSnapshot => ({
        accountId: id,
        balance: 50_000 + 100 * index,
        asOf: addDays(historyStart, index * DAYS_BETWEEN_READINGS),
      }),
    ),
  )

  const recordedSpans = accounts.map(
    ({ id }): RecordedSpan => ({ accountId: id, from: historyStart, to: LARGE_HOUSEHOLD_TODAY }),
  )

  // One edit per rule per week from today on, whether or not the rule lands
  // there: finding out that it doesn't is part of the cost.
  const occurrenceOverrides = range(OVERRIDES).map(
    (index): StoredOccurrenceOverride => ({
      itemId: `rule-${index % RULES}`,
      date: addDays(LARGE_HOUSEHOLD_TODAY, index),
      scope: 'once',
      amount: -1_234,
    }),
  )

  return {
    accounts,
    recurringItems,
    transactions,
    recordedSpans,
    balanceHistory,
    monthlyDiscretionarySpend: 103_400,
    safetyCushion: 60_000,
    timeZone: null,
    occurrenceOverrides,
  }
}
