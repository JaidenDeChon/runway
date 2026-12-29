/**
 * The pure steps behind moving a recurring item to another account (issue #69):
 * what the form opens on, why a date is refused, and the date the split is
 * asked for. Kept out of the component so they are under unit test, for the
 * same reason `recurring-item-form.ts` is.
 *
 * The move itself is `public.move_recurring_rule`
 * (`supabase/migrations/20261229180000_move_recurring_rule.sql`).
 */

import { nextOccurrenceOnOrAfter } from '~~/domain/cadence'
import type { IsoDate } from '~~/domain/dates'
import { compareDates, isIsoDate, maxDate } from '~~/domain/dates'
import type { Account, RecurringItem } from '~~/domain/types'

/** Shared by the editor and its move step: focus and descriptions point at each other's elements. */
export const MOVE_IDS = {
  button: 'recurring-move',
  blocker: 'recurring-move-blocker',
  account: 'recurring-move-account',
  from: 'recurring-move-from',
  outcome: 'recurring-move-outcome',
} as const

export interface RecurringItemMoveForm {
  toAccountId: string
  /** The first day the item belongs to the new account. */
  from: IsoDate
}

/** The accounts `item` could move to. */
export function moveDestinations(
  item: RecurringItem,
  accounts: readonly Account[],
): readonly Account[] {
  return accounts.filter((account) => account.id !== item.accountId)
}

/** Opens on the next occurrence: the earliest date that changes anything still to come. */
export function seedMoveForm(
  item: RecurringItem,
  destinations: readonly Account[],
  today: IsoDate,
): RecurringItemMoveForm {
  return {
    toAccountId: destinations[0]?.id ?? '',
    from: nextOccurrenceOnOrAfter(item, today) ?? today,
  }
}

/**
 * What a blocked Move should say, or `null` when `from` is fine.
 *
 * A date before today is refused because those occurrences already happened on
 * the old account, and a move must not rewrite them.
 */
export function moveDateProblem(item: RecurringItem, from: IsoDate, today: IsoDate): string | null {
  if (!isIsoDate(from)) return 'Pick the date the move starts.'
  if (compareDates(from, today) < 0) return "The move can't start before today."
  if (nextOccurrenceOnOrAfter(item, from) === null) {
    return 'This item ends before that date, so nothing would move.'
  }
  return null
}

/**
 * The date to split the rule on for a move the user asked to start on `from`.
 *
 * Usually `from` itself. When the item has never occurred before `from`, the
 * rule's own start is sent instead, which moves the whole rule. Splitting on
 * `from` would leave a closed rule with no occurrences behind, listed as an
 * ended item that never happened. Only the engine can tell the two apart: a
 * rule anchored on the 5th that lands on the 15th has no occurrence in between.
 */
export function moveSplitDate(item: RecurringItem, from: IsoDate): IsoDate {
  const ruleStart = maxDate(item.nextOccurrence, item.startsOn ?? item.nextOccurrence)
  const firstEver = nextOccurrenceOnOrAfter(item, ruleStart)
  return firstEver !== null && compareDates(firstEver, from) < 0 ? from : ruleStart
}
