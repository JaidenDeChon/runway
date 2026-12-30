import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { PlaidAmountError, plaidAmountToCents } from './money'

describe('plaidAmountToCents', () => {
  it.each([
    [0, 0],
    [-0, 0],
    [1, 100],
    [0.1, 10],
    [0.3, 30],
    [110.12, 11012],
    [-41.05, -4105],
    ['1234.5', 123450],
    [' 7.07 ', 707],
    // Float arithmetic would give 1004.9999…; reading the digits does not.
    [10.05, 1005],
    [12.345, 1235],
    [-12.345, -1235],
    [12.344, 1234],
  ])('%s → %s cents', (amount, cents) => {
    expect(plaidAmountToCents(amount)).toBe(cents)
    expect(Object.is(plaidAmountToCents(amount), -0)).toBe(false)
  })

  it.each([
    Number.NaN,
    Number.POSITIVE_INFINITY,
    '1,000.00',
    '',
    '12.',
    '$5',
    1e21,
    '9'.repeat(20),
  ])('refuses %s', (amount) => {
    expect(() => plaidAmountToCents(amount)).toThrow(PlaidAmountError)
  })

  it('never puts the amount it refused in the error', () => {
    try {
      plaidAmountToCents('4,321.09')
    } catch (error) {
      expect(String(error)).not.toContain('4,321')
    }
  })

  it('agrees with whole cents for every two-place decimal', () => {
    fc.assert(
      fc.property(fc.integer({ min: -100_000_000_000, max: 100_000_000_000 }), (cents) => {
        const text = `${cents < 0 ? '-' : ''}${Math.floor(Math.abs(cents) / 100)}.${String(Math.abs(cents) % 100).padStart(2, '0')}`
        expect(plaidAmountToCents(text)).toBe(cents === 0 ? 0 : cents)
        expect(plaidAmountToCents(Number(text))).toBe(cents === 0 ? 0 : cents)
      }),
    )
  })
})
