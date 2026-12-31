/**
 * The words that go with `billsToMove` (`domain/bill-move.ts`).
 *
 * Fixed wording, given by the product owner: docs/design/dashboard/spec.md,
 * "Which bills to move". Names come in the order the engine returned them, so the
 * heading leads with the biggest bill.
 */

const NAME_LIST = new Intl.ListFormat('en-US', { style: 'long', type: 'conjunction' })

export interface BillMoveWording {
  readonly heading: string
  readonly advice: string
}

/** What to say about moving these bills, or `null` when there are none to move. */
export function billMoveWording(names: readonly string[]): BillMoveWording | null {
  const [first, ...others] = names
  if (first === undefined) return null
  return {
    heading: `${subject(first, others.length)} going to put you below your minimum threshold`,
    advice: `We recommend moving ${NAME_LIST.format(names)} to after your next payday`,
  }
}

/** `Rent is`, `Rent and 1 other are`, `Rent and 2 others are` */
function subject(first: string, otherCount: number): string {
  if (otherCount === 0) return `${first} is`
  return `${first} and ${otherCount} ${otherCount === 1 ? 'other' : 'others'} are`
}
