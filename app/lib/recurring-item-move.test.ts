import { describe, expect, it } from 'vitest'
import { occurrenceDates } from '~~/domain/cadence'
import { addDays } from '~~/domain/dates'
import type { Account, RecurringItem } from '~~/domain/types'
import {
  moveDateProblem,
  moveDestinations,
  moveSplitDate,
  seedMoveForm,
} from './recurring-item-move'

const TODAY = '2026-09-03'

const item = (over: Partial<RecurringItem> = {}): RecurringItem => ({
  id: 'rent',
  name: 'Rent',
  kind: 'bill',
  amount: 165_000,
  cadence: 'monthly',
  accountId: 'checking',
  nextOccurrence: '2026-08-01',
  isVariable: false,
  ...over,
})

const account = (id: string): Account => ({
  id,
  name: id,
  balance: 0,
  balanceAsOf: TODAY,
  color: 'chart-2',
  isDiscretionarySource: false,
})

describe('moveDestinations', () => {
  it("offers every account but the item's own", () => {
    const accounts = [account('checking'), account('savings'), account('joint')]
    expect(moveDestinations(item(), accounts).map(({ id }) => id)).toEqual(['savings', 'joint'])
  })
})

describe('seedMoveForm', () => {
  it('opens on the next occurrence and the first other account', () => {
    expect(seedMoveForm(item(), [account('savings')], TODAY)).toEqual({
      toAccountId: 'savings',
      from: '2026-10-01',
    })
  })

  it('has no account to offer when there is only one', () => {
    expect(seedMoveForm(item(), [], TODAY).toAccountId).toBe('')
  })
})

describe('moveDateProblem', () => {
  it('accepts today and any later date the item still occurs after', () => {
    expect(moveDateProblem(item(), TODAY, TODAY)).toBeNull()
    expect(moveDateProblem(item(), '2027-02-14', TODAY)).toBeNull()
  })

  it('refuses a date before today, so what already happened stays put', () => {
    expect(moveDateProblem(item(), addDays(TODAY, -1), TODAY)).toMatch(/before today/)
  })

  it('refuses a cleared date', () => {
    expect(moveDateProblem(item(), '', TODAY)).toMatch(/Pick the date/)
  })

  it('refuses a date past the last occurrence, even one inside the rule', () => {
    const ending = item({ endsOn: '2026-10-20' })
    expect(moveDateProblem(ending, '2026-10-01', TODAY)).toBeNull()
    expect(moveDateProblem(ending, '2026-10-02', TODAY)).toMatch(/nothing would move/)
  })
})

describe('moveSplitDate', () => {
  it('splits on the date asked for when something precedes it', () => {
    expect(moveSplitDate(item(), '2026-10-01')).toBe('2026-10-01')
    expect(moveSplitDate(item(), '2026-08-02')).toBe('2026-08-02')
  })

  it('moves the whole rule when the date is its first occurrence', () => {
    expect(moveSplitDate(item({ nextOccurrence: '2026-10-05' }), '2026-10-05')).toBe('2026-10-05')
  })

  it('moves the whole rule when it opened before the date but has never landed', () => {
    const semiMonthly = item({ nextOccurrence: '2026-09-05', daysOfMonth: [1, 15] })
    expect(moveSplitDate(semiMonthly, '2026-09-10')).toBe('2026-09-05')
  })

  it("uses the rule's own start when that is later than its anchor", () => {
    const later = item({ nextOccurrence: '2026-08-10', startsOn: '2026-09-01' })
    expect(moveSplitDate(later, '2026-09-04')).toBe('2026-09-01')
  })
})

describe('the two halves of a move', () => {
  const window = { start: '2026-06-01', end: '2028-06-01' }

  // Dates that are not occurrences, and the ones that break a re-anchored split.
  const cases: ReadonlyArray<readonly [string, Partial<RecurringItem>, string]> = [
    ['monthly on the 31st, moved in February', { nextOccurrence: '2026-08-31' }, '2027-02-28'],
    ['monthly on the 31st, moved mid-month', { nextOccurrence: '2026-08-31' }, '2027-02-10'],
    [
      'biweekly, moved in the off week',
      { cadence: 'biweekly', nextOccurrence: '2026-08-06' },
      '2026-09-11',
    ],
    [
      'biweekly on two weekdays, moved between them',
      { cadence: 'biweekly', nextOccurrence: '2026-08-06', daysOfWeek: [1, 4] },
      '2026-09-15',
    ],
    ['annual on Feb 29', { cadence: 'annual', nextOccurrence: '2024-02-29' }, '2027-02-28'],
  ]

  it.each(cases)('%s: add up to the original dates', (_name, over, from) => {
    const original = item(over)
    const closed = item({ ...over, endsOn: addDays(from, -1) })
    const successor = item({ ...over, startsOn: from })
    const before = occurrenceDates(closed, window.start, window.end)
    const after = occurrenceDates(successor, window.start, window.end)

    expect([...before, ...after]).toEqual(occurrenceDates(original, window.start, window.end))
    expect(after.every((date) => date >= from)).toBe(true)
  })
})
