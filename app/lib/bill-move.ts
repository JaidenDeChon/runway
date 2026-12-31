/**
 * The words that go with `billsToMove` (`domain/bill-move.ts`).
 *
 * Fixed wording, given by the product owner: docs/design/dashboard/spec.md,
 * "Which bills to move". Both take the names in the order the engine returned
 * them, so the heading leads with the biggest bill.
 */

const NAME_LIST = new Intl.ListFormat('en-US', { style: 'long', type: 'conjunction' })

/** `Rent is going to…`, `Rent and 1 other are going to…`, `Rent and 2 others are going to…` */
export function billMoveHeading([first, ...others]: readonly [string, ...string[]]): string {
  const consequence = 'going to put you below your minimum threshold'
  if (others.length === 0) return `${first} is ${consequence}`
  const noun = others.length === 1 ? 'other' : 'others'
  return `${first} and ${others.length} ${noun} are ${consequence}`
}

/** `We recommend moving Rent, Internet, and Electric to after your next payday` */
export function billMoveAdvice(names: readonly string[]): string {
  return `We recommend moving ${NAME_LIST.format(names)} to after your next payday`
}
