import { describe, expect, it } from 'vitest'
import { occurrenceDates } from '~~/domain/cadence'
import type { RecurringItem } from '~~/domain/types'
import { LAST_DAY_OF_MONTH } from '~~/domain/types'
import {
  buildRecurringItemDraft,
  DAY_OF_MONTH_OPTIONS,
  dateProblem,
  daySetHint,
  daySetKind,
  isRecurringItemFormDirty,
  isRecurringItemFormValid,
  normalizeDaySet,
  ordinal,
  type RecurringItemForm,
  seedRecurringItemForm,
  toDayNumbers,
  WEEKDAY_OPTIONS,
} from './recurring-item-form'
import type { SelectedRecurringRuleRow } from './supabase/recurring-items'
import { toRecurringItem, toRecurringRuleColumns } from './supabase/recurring-items'

const TODAY = '2026-12-18'

/** A synthetic semi-monthly paycheck: the 1st and the 15th, with a start date. */
const semiMonthly: RecurringItem = {
  id: 'rule-61',
  name: 'Paycheck',
  kind: 'income',
  amount: 210_000,
  cadence: 'monthly',
  daysOfMonth: [1, 15],
  accountId: 'acct-1',
  nextOccurrence: '2026-11-01',
  isVariable: false,
  startsOn: '2026-11-01',
}

const blankForm = (over: Partial<RecurringItemForm> = {}): RecurringItemForm => ({
  ...seedRecurringItemForm(null, { today: TODAY, firstAccountId: 'acct-1' }).form,
  ...over,
})

/** What `toRecurringRuleColumns` writes, read back the way `.select(RECURRING_RULE_COLUMNS)` returns it. */
function throughTheDatabase(item: RecurringItem): RecurringItem {
  const { form, seededNextOccurrence } = seedRecurringItemForm(item, {
    today: TODAY,
    firstAccountId: 'acct-1',
  })
  const columns = toRecurringRuleColumns(
    buildRecurringItemDraft(form, item, seededNextOccurrence, TODAY),
  )
  const row: SelectedRecurringRuleRow = { id: item.id, ...columns }
  return toRecurringItem(row)
}

describe('ordinal', () => {
  it.each([
    [1, '1st'],
    [2, '2nd'],
    [3, '3rd'],
    [4, '4th'],
    [11, '11th'],
    [12, '12th'],
    [13, '13th'],
    [21, '21st'],
    [22, '22nd'],
    [23, '23rd'],
    [31, '31st'],
  ])('%i → %s', (n, expected) => {
    expect(ordinal(n)).toBe(expected)
  })
})

describe('day options', () => {
  it('offers exactly the values days_of_month accepts: 1 to 31 and month end', () => {
    expect(DAY_OF_MONTH_OPTIONS.map((option) => option.value)).toEqual([
      ...Array.from({ length: 31 }, (_, index) => index + 1),
      LAST_DAY_OF_MONTH,
    ])
  })

  it('offers ISO weekdays, Monday first', () => {
    expect(WEEKDAY_OPTIONS.map((option) => [option.value, option.label])).toEqual([
      [1, 'Mon'],
      [2, 'Tue'],
      [3, 'Wed'],
      [4, 'Thu'],
      [5, 'Fri'],
      [6, 'Sat'],
      [7, 'Sun'],
    ])
  })
})

describe('daySetKind', () => {
  it('follows the database check constraints', () => {
    expect(daySetKind('monthly')).toBe('month')
    expect(daySetKind('weekly')).toBe('week')
    expect(daySetKind('biweekly')).toBe('week')
    expect(daySetKind('annual')).toBeNull()
  })
})

describe('normalizeDaySet', () => {
  it('is absent when nothing is picked, never the empty array the database rejects', () => {
    expect(normalizeDaySet([])).toBeUndefined()
  })

  it('sorts and de-duplicates the way the database trigger does, month end first', () => {
    expect(normalizeDaySet([15, 1, 15])).toEqual([1, 15])
    expect(normalizeDaySet([31, LAST_DAY_OF_MONTH, 1])).toEqual([LAST_DAY_OF_MONTH, 1, 31])
  })
})

describe('toDayNumbers', () => {
  it('keeps the numbers a ToggleGroup emits and drops anything else', () => {
    expect(toDayNumbers([1, '15', 15, null])).toEqual([1, 15])
    expect(toDayNumbers(undefined)).toEqual([])
    expect(toDayNumbers(3)).toEqual([])
  })
})

describe('seedRecurringItemForm', () => {
  it('opens a new item blank, with no day set and no start date', () => {
    const { form, seededNextOccurrence } = seedRecurringItemForm(null, {
      today: TODAY,
      firstAccountId: 'acct-1',
    })
    expect(seededNextOccurrence).toBeNull()
    expect(form).toMatchObject({
      cadence: 'monthly',
      accountId: 'acct-1',
      nextOccurrence: TODAY,
      daysOfMonth: [],
      daysOfWeek: [],
      hasStartsOn: false,
      hasEndsOn: false,
    })
  })

  it('opens an existing item on its true next occurrence, with its days and start date shown', () => {
    const { form, seededNextOccurrence } = seedRecurringItemForm(semiMonthly, {
      today: TODAY,
      firstAccountId: 'acct-other',
    })
    // Dec 18 → the next 1st or 15th is Jan 1.
    expect(seededNextOccurrence).toBe('2027-01-01')
    expect(form).toMatchObject({
      nextOccurrence: '2027-01-01',
      daysOfMonth: [1, 15],
      daysOfWeek: [],
      hasStartsOn: true,
      startsOn: '2026-11-01',
      accountId: 'acct-1',
    })
  })

  it('copies the day set, so toggling in the form cannot write through to the stored item', () => {
    const { form } = seedRecurringItemForm(semiMonthly, { today: TODAY, firstAccountId: 'acct-1' })
    form.daysOfMonth.push(20)
    expect(semiMonthly.daysOfMonth).toEqual([1, 15])
  })
})

describe('isRecurringItemFormDirty', () => {
  const seed = () =>
    seedRecurringItemForm(semiMonthly, { today: TODAY, firstAccountId: 'acct-1' }).form

  it('is clean for a form nobody touched', () => {
    expect(isRecurringItemFormDirty(seed(), seed())).toBe(false)
  })

  it('does not care what order the fields were assigned in', () => {
    const reordered = Object.fromEntries(Object.entries(seed()).reverse())
    expect(isRecurringItemFormDirty(reordered as unknown as RecurringItemForm, seed())).toBe(false)
  })

  it('is dirty after a scalar or a day-set edit, and clean again once undone', () => {
    const form = seed()
    form.name = 'Something else'
    expect(isRecurringItemFormDirty(form, seed())).toBe(true)
    form.name = seed().name
    form.daysOfMonth.push(20)
    expect(isRecurringItemFormDirty(form, seed())).toBe(true)
    form.daysOfMonth.pop()
    expect(isRecurringItemFormDirty(form, seed())).toBe(false)
  })
})

describe('buildRecurringItemDraft', () => {
  it('builds a semi-monthly paycheck from two picked days', () => {
    const draft = buildRecurringItemDraft(
      blankForm({ type: 'income', name: ' Paycheck ', amount: 210_000, daysOfMonth: [15, 1] }),
      null,
      null,
      TODAY,
    )
    expect(draft).toEqual({
      name: 'Paycheck',
      kind: 'income',
      amount: 210_000,
      cadence: 'monthly',
      accountId: 'acct-1',
      nextOccurrence: TODAY,
      isVariable: false,
      daysOfMonth: [1, 15],
    })
  })

  it('leaves every optional field absent for a plain item, exactly as before day sets existed', () => {
    const draft = buildRecurringItemDraft(
      blankForm({ name: 'Rent', amount: 100 }),
      null,
      null,
      TODAY,
    )
    expect(Object.keys(draft)).not.toContain('daysOfMonth')
    expect(Object.keys(draft)).not.toContain('daysOfWeek')
    expect(Object.keys(draft)).not.toContain('startsOn')
    expect(Object.keys(draft)).not.toContain('endsOn')
    expect(toRecurringRuleColumns(draft)).toMatchObject({
      days_of_month: null,
      days_of_week: null,
      starts_on: null,
      ends_on: null,
    })
  })

  it('sends days of the week for weekly and biweekly', () => {
    for (const cadence of ['weekly', 'biweekly'] as const) {
      const draft = buildRecurringItemDraft(
        blankForm({ name: 'Groceries', amount: 100, cadence, daysOfWeek: [4, 1] }),
        null,
        null,
        TODAY,
      )
      expect(draft.daysOfWeek).toEqual([1, 4])
      expect(draft).not.toHaveProperty('daysOfMonth')
    }
  })

  it('drops a day set the saved cadence cannot carry, which the database would reject', () => {
    // Picked on Monthly, then switched to Weekly: the picker is hidden and its
    // selection kept in the form, but `days_of_month` on a weekly rule fails
    // `recurring_rules_days_of_month_ck`.
    const toWeekly = buildRecurringItemDraft(
      blankForm({ name: 'Paycheck', amount: 100, cadence: 'weekly', daysOfMonth: [1, 15] }),
      null,
      null,
      TODAY,
    )
    expect(toWeekly).not.toHaveProperty('daysOfMonth')
    expect(toWeekly).not.toHaveProperty('daysOfWeek')

    const toAnnual = buildRecurringItemDraft(
      blankForm({
        name: 'Insurance',
        amount: 100,
        cadence: 'annual',
        daysOfMonth: [1],
        daysOfWeek: [2],
      }),
      null,
      null,
      TODAY,
    )
    expect(toAnnual).not.toHaveProperty('daysOfMonth')
    expect(toAnnual).not.toHaveProperty('daysOfWeek')
  })

  it('drops the day set when an existing semi-monthly rule is moved to weekly', () => {
    const { form, seededNextOccurrence } = seedRecurringItemForm(semiMonthly, {
      today: TODAY,
      firstAccountId: 'acct-1',
    })
    form.cadence = 'weekly'
    const columns = toRecurringRuleColumns(
      buildRecurringItemDraft(form, semiMonthly, seededNextOccurrence, TODAY),
    )
    expect(columns.days_of_month).toBeNull()
    expect(columns.days_of_week).toBeNull()
  })

  it('clears a day set when every day is unpicked', () => {
    const { form, seededNextOccurrence } = seedRecurringItemForm(semiMonthly, {
      today: TODAY,
      firstAccountId: 'acct-1',
    })
    form.daysOfMonth = []
    const draft = buildRecurringItemDraft(form, semiMonthly, seededNextOccurrence, TODAY)
    expect(draft).not.toHaveProperty('daysOfMonth')
  })

  it('sends a start date only while it is ticked', () => {
    const ticked = buildRecurringItemDraft(
      blankForm({ name: 'Rent', amount: 100, hasStartsOn: true, startsOn: '2027-02-01' }),
      null,
      null,
      TODAY,
    )
    expect(ticked.startsOn).toBe('2027-02-01')

    const unticked = buildRecurringItemDraft(
      blankForm({ name: 'Rent', amount: 100, hasStartsOn: false, startsOn: '2027-02-01' }),
      null,
      null,
      TODAY,
    )
    expect(unticked).not.toHaveProperty('startsOn')
  })
})

describe('round trip (issue #61)', () => {
  it('an untouched save of a semi-monthly rule with a start date changes nothing', () => {
    expect(throughTheDatabase(semiMonthly)).toEqual(semiMonthly)
  })

  it('an untouched save of a weekly rule on two weekdays changes nothing', () => {
    const twiceWeekly: RecurringItem = {
      id: 'rule-weekly',
      name: 'Groceries',
      kind: 'bill',
      amount: 9_500,
      cadence: 'weekly',
      daysOfWeek: [1, 4],
      accountId: 'acct-1',
      nextOccurrence: '2026-10-05',
      isVariable: true,
      startsOn: '2026-10-05',
      endsOn: '2027-06-30',
    }
    expect(throughTheDatabase(twiceWeekly)).toEqual(twiceWeekly)
  })

  it('an untouched save of a month-end rule keeps -1, not 31', () => {
    const monthEnd: RecurringItem = {
      ...semiMonthly,
      id: 'rule-month-end',
      daysOfMonth: [LAST_DAY_OF_MONTH, 15],
    }
    expect(throughTheDatabase(monthEnd)).toEqual(monthEnd)
  })

  it('a plain rule stays plain', () => {
    const plain: RecurringItem = {
      id: 'rule-plain',
      name: 'Rent',
      kind: 'bill',
      amount: 165_000,
      cadence: 'monthly',
      accountId: 'acct-1',
      nextOccurrence: '2026-09-01',
      isVariable: false,
    }
    expect(throughTheDatabase(plain)).toEqual(plain)
  })

  it('a rule built in the editor lands on the 1st and the 15th in the engine', () => {
    const draft = buildRecurringItemDraft(
      blankForm({ type: 'income', name: 'Paycheck', amount: 210_000, daysOfMonth: [1, 15] }),
      null,
      null,
      TODAY,
    )
    const item: RecurringItem = { id: 'new', ...draft }
    expect(occurrenceDates(item, '2026-12-18', '2027-02-28')).toEqual([
      '2027-01-01',
      '2027-01-15',
      '2027-02-01',
      '2027-02-15',
    ])
  })
})

describe('the saved rule matches the date the editor shows', () => {
  // TODAY is Friday 2026-12-18. Each case changes the rule without touching
  // the date field, then checks the saved rule against what the field and
  // the hint under the picker told the user.

  /** The 1st and the 15th, first set up on the 18th of a month. */
  const anchoredOnThe18th: RecurringItem = {
    ...semiMonthly,
    id: 'rule-anchored-18th',
    nextOccurrence: '2026-10-18',
    startsOn: '2026-10-18',
  }

  function editUntouched(item: RecurringItem, change: (form: RecurringItemForm) => void) {
    const { form, seededNextOccurrence } = seedRecurringItemForm(item, {
      today: TODAY,
      firstAccountId: 'acct-1',
    })
    change(form)
    const draft = buildRecurringItemDraft(form, item, seededNextOccurrence, TODAY)
    return { form, saved: { ...draft, id: item.id } as RecurringItem }
  }

  it("unpicking every day repeats on the day shown, not the stored anchor's day", () => {
    const { form, saved } = editUntouched(anchoredOnThe18th, (f) => {
      f.daysOfMonth = []
    })
    expect(form.nextOccurrence).toBe('2027-01-01')
    expect(daySetHint(form)).toContain('the 1st')
    expect(occurrenceDates(saved, TODAY, '2027-03-31')).toEqual([
      '2027-01-01',
      '2027-02-01',
      '2027-03-01',
    ])
  })

  it('moving a monthly rule to weekly repeats on the weekday shown', () => {
    // The stored anchor, 2026-11-01, is a Sunday. The field shows a Friday.
    const { form, saved } = editUntouched(semiMonthly, (f) => {
      f.cadence = 'weekly'
    })
    expect(daySetHint(form)).toContain('every Friday')
    expect(occurrenceDates(saved, TODAY, '2027-01-22')).toEqual([
      '2027-01-01',
      '2027-01-08',
      '2027-01-15',
      '2027-01-22',
    ])
  })

  it('moving a monthly rule to biweekly counts the fortnight from the week shown', () => {
    // Counted from the stored anchor's week, the Mondays would be Dec 21,
    // Jan 4 and Jan 18: the opposite fortnight to the one the hint promises.
    const { form, saved } = editUntouched(semiMonthly, (f) => {
      f.cadence = 'biweekly'
      f.daysOfWeek = [1]
    })
    expect(daySetHint(form)).toContain('counted from the week of the next occurrence')
    expect(occurrenceDates(saved, TODAY, '2027-02-08')).toEqual([
      '2027-01-11',
      '2027-01-25',
      '2027-02-08',
    ])
  })

  it('keeps the stored anchor, and the history before it, when the rule still lands on the date shown', () => {
    // Dropping the 15th still leaves Jan 1 as the next occurrence, so nothing
    // the user saw is contradicted by keeping November's anchor.
    const { saved } = editUntouched(semiMonthly, (f) => {
      f.daysOfMonth = [1]
    })
    expect(saved.nextOccurrence).toBe(semiMonthly.nextOccurrence)
    expect(occurrenceDates(saved, '2026-11-01', '2027-01-01')).toEqual([
      '2026-11-01',
      '2026-12-01',
      '2027-01-01',
    ])
  })

  it('keeps the stored anchor of a rule that has ended', () => {
    const ended: RecurringItem = { ...semiMonthly, id: 'rule-ended', endsOn: '2026-11-30' }
    const { saved } = editUntouched(ended, (f) => {
      f.cadence = 'weekly'
    })
    expect(saved.nextOccurrence).toBe(ended.nextOccurrence)
  })

  it('still sends a typed date as typed', () => {
    const { saved } = editUntouched(semiMonthly, (f) => {
      f.nextOccurrence = '2027-03-01'
    })
    expect(saved.nextOccurrence).toBe('2027-03-01')
  })
})

describe('dateProblem and isRecurringItemFormValid', () => {
  const valid = (over: Partial<RecurringItemForm> = {}) =>
    blankForm({ name: 'Rent', amount: 100, ...over })

  it('passes an ordinary form', () => {
    expect(dateProblem(valid())).toBeNull()
    expect(isRecurringItemFormValid(valid())).toBe(true)
  })

  it('blocks a last occurrence before the start date, which the database rejects', () => {
    const form = valid({
      hasStartsOn: true,
      startsOn: '2027-03-01',
      hasEndsOn: true,
      endsOn: '2027-02-28',
    })
    expect(dateProblem(form)).toBe("The last occurrence can't be before the start date.")
    expect(isRecurringItemFormValid(form)).toBe(false)
  })

  it('allows the start and last occurrence on the same day', () => {
    const form = valid({
      hasStartsOn: true,
      startsOn: '2027-03-01',
      hasEndsOn: true,
      endsOn: '2027-03-01',
    })
    expect(dateProblem(form)).toBeNull()
  })

  it('ignores an unticked date entirely', () => {
    const form = valid({ hasStartsOn: false, startsOn: '', hasEndsOn: false, endsOn: '' })
    expect(dateProblem(form)).toBeNull()
  })

  it('blocks a ticked date that was cleared', () => {
    expect(dateProblem(valid({ hasStartsOn: true, startsOn: '' }))).toMatch(/start date/)
    expect(dateProblem(valid({ hasEndsOn: true, endsOn: '' }))).toMatch(/last occurrence/)
    expect(dateProblem(valid({ nextOccurrence: '' }))).toMatch(/next occurrence/)
  })

  it('still blocks a blank name, a zero amount and a missing account', () => {
    expect(isRecurringItemFormValid(valid({ name: '  ' }))).toBe(false)
    expect(isRecurringItemFormValid(valid({ amount: 0 }))).toBe(false)
    expect(isRecurringItemFormValid(valid({ accountId: '' }))).toBe(false)
  })
})

describe('daySetHint', () => {
  it('names the day it falls back to when nothing is picked', () => {
    expect(daySetHint(blankForm({ nextOccurrence: '2026-12-18' }))).toBe(
      'None picked, so it repeats on the 18th, the day of the next occurrence.',
    )
    // 2026-12-18 is a Friday.
    expect(daySetHint(blankForm({ cadence: 'weekly', nextOccurrence: '2026-12-18' }))).toBe(
      'None picked, so it repeats every Friday, the day of the next occurrence.',
    )
    expect(daySetHint(blankForm({ cadence: 'biweekly', nextOccurrence: '2026-12-18' }))).toBe(
      'None picked, so it repeats every other Friday, the day of the next occurrence.',
    )
  })

  it('describes the picked days, including biweekly phase', () => {
    expect(daySetHint(blankForm({ daysOfMonth: [1, 15] }))).toBe(
      'Lands on each picked day, starting from the next occurrence.',
    )
    expect(daySetHint(blankForm({ cadence: 'biweekly', daysOfWeek: [1] }))).toMatch(
      /every other week/,
    )
  })

  it('has nothing to say for annual, and does not throw on a cleared date', () => {
    expect(daySetHint(blankForm({ cadence: 'annual' }))).toBeNull()
    expect(daySetHint(blankForm({ nextOccurrence: '' }))).toBe(
      'None picked, so it repeats on the day of the next occurrence.',
    )
  })
})
