import { describe, expect, it } from 'vitest'
import { billMoveAdvice, billMoveHeading } from './bill-move'

describe('the wording for bills to move', () => {
  it.each([
    [
      ['Rent'],
      'Rent is going to put you below your minimum threshold',
      'We recommend moving Rent to after your next payday',
    ],
    [
      ['Rent', 'Internet'],
      'Rent and 1 other are going to put you below your minimum threshold',
      'We recommend moving Rent and Internet to after your next payday',
    ],
    [
      ['Rent', 'Internet', 'Electric'],
      'Rent and 2 others are going to put you below your minimum threshold',
      'We recommend moving Rent, Internet, and Electric to after your next payday',
    ],
  ] as const)('for %j', (names, heading, advice) => {
    expect(billMoveHeading(names)).toBe(heading)
    expect(billMoveAdvice(names)).toBe(advice)
  })
})
