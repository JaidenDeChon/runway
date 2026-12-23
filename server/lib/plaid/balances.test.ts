import { describe, expect, it } from 'vitest'
import { hiddenFromDashboardByDefault, linkabilityOf, readingCentsFor } from './balances'
import { depository, ofType } from './testing'

describe('readingCentsFor', () => {
  it('uses available for a depository account, which counts pending debits', () => {
    expect(readingCentsFor(depository('a', { available: 90, current: 100 }))).toBe(9000)
  })

  it('falls back to current when a depository account has no available', () => {
    expect(readingCentsFor(depository('a', { available: null, current: 100 }))).toBe(10000)
  })

  it('has no reading when Plaid gives neither', () => {
    expect(readingCentsFor(depository('a', {}))).toBeNull()
  })

  it('negates what is owed on credit and loans', () => {
    expect(readingCentsFor(ofType('c', 'credit', 410.5))).toBe(-41050)
    expect(readingCentsFor(ofType('l', 'loan', 12000))).toBe(-1200000)
    expect(Object.is(readingCentsFor(ofType('c', 'credit', 0)), -0)).toBe(false)
  })

  it('keeps a credit balance in the owner’s favour positive', () => {
    expect(readingCentsFor(ofType('c', 'credit', -25))).toBe(2500)
  })

  it('reads current as-is for anything else', () => {
    expect(readingCentsFor(ofType('i', 'investment', 2500))).toBe(250000)
    expect(readingCentsFor(ofType('o', 'other', 1))).toBe(100)
  })
})

describe('linkabilityOf', () => {
  it('accepts US dollars only', () => {
    expect(linkabilityOf(depository('a', { current: 1 }))).toEqual({ linkable: true })
  })

  it('names the currency it refuses', () => {
    const result = linkabilityOf(depository('a', { current: 1, currency: 'CAD' }))
    expect(result).toMatchObject({ linkable: false })
    expect(result.linkable ? '' : result.reason).toContain('CAD')
  })

  it('refuses an account whose currency Plaid did not say', () => {
    expect(linkabilityOf(depository('a', { current: 1, currency: null })).linkable).toBe(false)
  })
})

describe('hiddenFromDashboardByDefault', () => {
  it.each([
    ['investment', true],
    ['brokerage', true],
    ['loan', true],
    ['depository', false],
    ['credit', false],
    ['other', false],
  ])('%s → %s', (type, hidden) => {
    expect(hiddenFromDashboardByDefault(type)).toBe(hidden)
  })
})
