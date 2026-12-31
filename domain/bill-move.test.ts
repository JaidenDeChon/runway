import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { billsToMove } from './bill-move'
import { addDays } from './dates'
import { type MinorUnits, toMinorUnits } from './money'
import type { OccurrenceOverride } from './overrides'
import type { Occurrence, ProjectionWindow } from './projection'
import { evaluate, project } from './projection'
import { createEmptyData } from './seed'
import type { RecurringItem, RunwayData } from './types'

const TODAY = '2026-08-15'
const CUSHION = toMinorUnits(300)
const PAYDAY = '2026-08-25'

const window: ProjectionWindow = {
  start: '2026-08-01',
  end: '2026-09-14',
  verdictFrom: addDays(TODAY, 1),
}

const item = (
  name: string,
  kind: RecurringItem['kind'],
  dollars: number,
  nextOccurrence: string,
  cadence: RecurringItem['cadence'] = 'monthly',
): RecurringItem => ({
  id: name,
  name,
  kind,
  amount: toMinorUnits(dollars),
  cadence,
  accountId: 'checking',
  nextOccurrence,
  isVariable: false,
})

const electric = item('Electric', 'bill', 80, '2026-08-19')
const rent = item('Rent', 'bill', 700, '2026-08-21')
const internet = item('Internet', 'bill', 120, '2026-08-23')
const paycheck = item('Paycheck', 'income', 1_800, PAYDAY, 'biweekly')

const household = (
  dollars: number,
  recurringItems: readonly RecurringItem[] = [electric, rent, internet, paycheck],
): RunwayData => ({
  ...createEmptyData(),
  accounts: [
    {
      id: 'checking',
      name: 'Checking',
      balance: toMinorUnits(dollars),
      balanceAsOf: TODAY,
      color: 'chart-2',
      isDiscretionarySource: true,
    },
  ],
  recurringItems,
  safetyCushion: CUSHION,
})

const suggest = (data: RunwayData, over: Partial<ProjectionWindow> = {}): Occurrence[] => {
  const asked = { ...window, ...over }
  return billsToMove(data, asked, project(data, asked), data.safetyCushion)
}

const names = (bills: readonly Occurrence[]): string[] => bills.map(({ label }) => label)

const movedTo = (bills: readonly Occurrence[], newDate: string): OccurrenceOverride[] =>
  bills.map(({ itemId, projectedDate, amount }) => ({
    itemId,
    date: projectedDate,
    scope: 'once',
    amount,
    newDate,
  }))

const holds = (data: RunwayData, overrides: readonly OccurrenceOverride[]): boolean =>
  evaluate(project(data, { ...window, overrides }).combinedSummary, data.safetyCushion).isCovered

describe('billsToMove', () => {
  it.each([
    [900, ['Rent']],
    [400, ['Rent', 'Internet']],
    [350, ['Rent', 'Internet', 'Electric']],
  ])(
    'with $%i to start, names the fewest bills that are enough, biggest first',
    (dollars, expected) => {
      const data = household(dollars)
      const bills = suggest(data)
      expect(names(bills)).toEqual(expected)
      expect(holds(data, movedTo(bills, addDays(PAYDAY, 1)))).toBe(true)
    },
  )

  it('suggests nothing while the forecast stays at the cushion or above', () => {
    expect(suggest(household(1_200))).toEqual([])
  })

  it('suggests nothing when moving every bill is still not enough', () => {
    expect(suggest(household(250))).toEqual([])
  })

  it('suggests nothing without a payday ahead', () => {
    expect(suggest(household(900, [electric, rent, internet]))).toEqual([])
  })

  it('suggests nothing when the balance is still short after payday', () => {
    const lowPay = item('Paycheck', 'income', 200, PAYDAY, 'biweekly')
    expect(suggest(household(900, [electric, rent, internet, lowPay]))).toEqual([])
  })

  it('suggests nothing when a later payday is the one that would help', () => {
    // "Your next payday" is the 17th here, and rent isn't due until the 21st.
    const sideWork = item('Side work', 'income', 10, '2026-08-17')
    expect(suggest(household(900, [electric, rent, internet, paycheck, sideWork]))).toEqual([])
  })

  it("does not push a bill past the forecast's last day and call it fixed", () => {
    expect(suggest(household(900), { end: PAYDAY })).toEqual([])
  })

  it('suggests nothing for a bill due on payday itself, which is no better off a day later', () => {
    const dueOnPayday = item('Rent', 'bill', 700, PAYDAY)
    const smallPay = item('Paycheck', 'income', 450, PAYDAY)
    expect(suggest(household(500, [dueOnPayday, smallPay]))).toEqual([])
  })

  it('leaves out a bill that comes around again before payday is over', () => {
    const groceries = item('Groceries', 'bill', 350, '2026-08-17', 'weekly')
    expect(suggest(household(900, [groceries, paycheck]))).toEqual([])
  })

  it('catches a dip that everyday spending finishes, days after the bill', () => {
    // $1 a day. Rent leaves $301 on the 21st, and the 23rd is the first day under $300.
    const data = {
      ...household(1_007, [rent, paycheck]),
      monthlyDiscretionarySpend: toMinorUnits(31),
    }
    const dip = project(data, window).combined.find(({ balance }) => balance < CUSHION)
    expect(dip?.date).toBe('2026-08-23')
    expect(names(suggest(data))).toEqual(['Rent'])
  })

  it('starts from the changes already being previewed', () => {
    const data = household(900)
    const [bill] = suggest(data)
    if (!bill) throw new Error('expected a bill')
    expect(suggest(data, { overrides: movedTo([bill], addDays(PAYDAY, 1)) })).toEqual([])
  })

  it('only looks at the accounts in the forecast', () => {
    expect(suggest(household(900), { accountIds: [] })).toEqual([])
  })
})

describe('billsToMove, over generated households', () => {
  const billArb = fc.record({
    dollars: fc.integer({ min: 1, max: 900 }),
    offset: fc.integer({ min: 1, max: 10 }),
  })
  const householdArb = fc
    .record({
      balance: fc.integer({ min: 0, max: 2_500 }),
      bills: fc.array(billArb, { minLength: 1, maxLength: 6 }),
      pay: fc.integer({ min: 500, max: 4_000 }),
      spend: fc.integer({ min: 0, max: 600 }),
    })
    .map(
      ({ balance, bills, pay, spend }): RunwayData => ({
        ...household(balance, [
          ...bills.map(({ dollars, offset }, index) =>
            item(`Bill ${index}`, 'bill', dollars, addDays(TODAY, offset)),
          ),
          item('Paycheck', 'income', pay, PAYDAY, 'biweekly'),
        ]),
        monthlyDiscretionarySpend: toMinorUnits(spend),
      }),
    )

  const subsets = <T>(items: readonly T[]): T[][] => {
    const [first, ...rest] = items
    if (first === undefined) return [[]]
    const without = subsets(rest)
    return [...without, ...without.map((set) => [first, ...set])]
  }

  it('agrees with trying every combination, on whether a move works and on the fewest bills', () => {
    let suggested = 0
    fc.assert(
      fc.property(householdArb, fc.integer({ min: 1, max: 5 }), (data, daysAfterPayday) => {
        const bills = suggest(data)
        const due = project(data, window).occurrences.filter(
          ({ date, amount }) => amount < 0 && date > TODAY && date <= PAYDAY,
        )
        const working = subsets(due).filter((set) => holds(data, movedTo(set, addDays(PAYDAY, 1))))
        const fewest: MinorUnits = Math.min(...working.map(({ length }) => length))

        if (bills.length === 0) expect([0, Infinity]).toContain(fewest)
        else {
          suggested++
          expect(bills).toHaveLength(fewest)
          expect(holds(data, movedTo(bills, addDays(PAYDAY, daysAfterPayday)))).toBe(true)
        }
      }),
    )
    // Guards against a generator that never produces a household worth advising.
    expect(suggested).toBeGreaterThan(0)
  })
})
