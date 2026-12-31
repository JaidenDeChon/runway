import { describe, expect, it } from 'vitest'
import { guessDateOrder, parseAmount, parseDate } from './values'

describe('parseAmount', () => {
  it.each([
    ['1234.56', 123_456],
    ['$1,234.56', 123_456],
    ['-$1,234.56', -123_456],
    ['$-12.00', -1_200],
    ['−12.00', -1_200],
    ['(12.00)', -1_200],
    ['$(12.00)', -1_200],
    ['($12.00)', -1_200],
    ['12.00-', -1_200],
    ['12.00 DR', -1_200],
    ['12.00 CR', 1_200],
    ['+45', 4_500],
    ['USD 45.10', 4_510],
    ['.5', 50],
    ['5.', 500],
    ['12.5000', 1_250],
    ['1.234,56', 123_456],
    ['12,34', 1_234],
    ['1,234', 123_400],
    ['1,234,567', 123_456_700],
    ["1'234.56", 123_456],
    ['0.00', 0],
    ['-0.00', 0],
  ])('reads %s', (text, cents) => {
    expect(parseAmount(text)).toBe(cents)
  })

  // 0.29 * 100 is 28.999999999999996. Reading the digits never goes there.
  it('keeps every cent of an amount a float would lose', () => {
    expect(parseAmount('0.29')).toBe(29)
    expect(parseAmount('1.005')).toBeNull()
  })

  it.each(['', '-', '.', 'pending', '12.345', '1.2.3,4,5x', '12/31/2026', '99999999999999999'])(
    'refuses %j rather than guess',
    (text) => {
      expect(parseAmount(text)).toBeNull()
    },
  )
})

describe('parseDate', () => {
  it.each([
    ['2026-08-05', 'month-first'],
    ['2026/08/05', 'day-first'],
    ['20260805', 'month-first'],
    ['20260805120000[-5:EST]', 'month-first'],
    ['2026-08-05T09:30:00Z', 'month-first'],
    ['08/05/2026', 'month-first'],
    ['8/5/26', 'month-first'],
    ['05/08/2026', 'day-first'],
    ['5.8.2026', 'day-first'],
    ['08/05/2026 10:15 AM', 'month-first'],
    ['Aug 5, 2026', 'month-first'],
    ['5-Aug-2026', 'month-first'],
    ['5 August 2026', 'month-first'],
  ] as const)('reads %s (%s)', (text, order) => {
    expect(parseDate(text, order)).toBe('2026-08-05')
  })

  it.each(['', 'Pending', '02/30/2026', '13/13/2026', '2026-13-01', '5 Foo 2026', '1234'])(
    'refuses %j',
    (text) => {
      expect(parseDate(text, 'month-first')).toBeNull()
    },
  )
})

describe('guessDateOrder', () => {
  it('is settled by a number that can only be a day', () => {
    expect(guessDateOrder(['03/04/2026', '25/04/2026'])).toEqual({
      order: 'day-first',
      isCertain: true,
    })
    expect(guessDateOrder(['03/04/2026', '04/25/2026'])).toEqual({
      order: 'month-first',
      isCertain: true,
    })
  })

  it('says so when it is only assuming', () => {
    expect(guessDateOrder(['03/04/2026'])).toEqual({ order: 'month-first', isCertain: false })
  })

  it('has nothing to assume about year-first dates', () => {
    expect(guessDateOrder(['2026-03-04'])).toEqual({ order: 'month-first', isCertain: true })
  })
})
