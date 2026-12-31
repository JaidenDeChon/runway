/**
 * Which bills to move when the forecast is about to drop below the cushion.
 *
 * The advice is always "move these to after your next payday". Moving a bill
 * later lifts every day between its old date and its new one and changes
 * nothing after that, so it only helps when a payday brings the balance back up
 * by itself.
 */

import type { IsoDate } from './dates'
import { addDays, compareDates } from './dates'
import type { MinorUnits } from './money'
import type { Occurrence, Projection, ProjectionWindow } from './projection'
import { project } from './projection'
import type { RunwayData } from './types'

/**
 * The fewest bills that keep every judged day of `window` at or above `cushion`
 * once they're moved to after the next payday, biggest first. Empty when the
 * forecast already holds, when there's no payday ahead, or when no such move is
 * enough.
 *
 * `projection` is what `project(data, window)` returned; the caller has it
 * already.
 *
 * Works through the forecast from the first day below the cushion, each time
 * moving the biggest bill due by then. That reaches the fewest bills: something
 * due by that day has to move, and a bigger bill helps every later day at least
 * as much as a smaller one would.
 */
export function billsToMove(
  data: RunwayData,
  window: ProjectionWindow,
  projection: Projection,
  cushion: MinorUnits,
): Occurrence[] {
  const firstJudgedDay = window.verdictFrom ?? window.start
  let dayBelow = firstDayBelow(projection, cushion, firstJudgedDay)
  if (!dayBelow) return []

  const ahead = projection.occurrences.filter(({ date }) => compareDates(date, firstJudgedDay) >= 0)
  const payday = ahead.find(({ amount }) => amount > 0)?.date
  if (!payday) return []

  // The first day that counts as "after payday". Any later one holds too, since
  // waiting longer only leaves the balance higher for longer.
  const newDate = addDays(payday, 1)
  // Past the window's end a bill would only drop out of sight, and from the new
  // date on, moving one changes nothing.
  if (compareDates(newDate, window.end) > 0) return []
  if (firstDayBelow(projection, cushion, newDate)) return []

  const movable = movableBills(ahead, newDate)
  const moved: Occurrence[] = []
  while (dayBelow) {
    const dueBy = dayBelow
    const next = movable.find(
      (bill) => !moved.includes(bill) && compareDates(bill.date, dueBy) <= 0,
    )
    if (!next) return []

    moved.push(next)
    dayBelow = firstDayBelow(projectMoved(data, window, moved, newDate), cushion, firstJudgedDay)
  }
  return moved.sort(biggestFirst)
}

function firstDayBelow(
  { combined }: Projection,
  cushion: MinorUnits,
  from: IsoDate,
): IsoDate | undefined {
  return combined.find(({ date, balance }) => compareDates(date, from) >= 0 && balance < cushion)
    ?.date
}

/** Bills are negative, so ascending is biggest first. */
function biggestFirst(a: Occurrence, b: Occurrence): number {
  return a.amount - b.amount
}

/**
 * The bills due before `newDate`, biggest first. One that is due again by then
 * is left out: moving it would only stack it on its own next payment.
 */
function movableBills(ahead: readonly Occurrence[], newDate: IsoDate): Occurrence[] {
  const due = ahead.filter(({ date, amount }) => amount < 0 && compareDates(date, newDate) <= 0)
  const repeats = ({ itemId }: Occurrence): boolean =>
    due.filter((other) => other.itemId === itemId).length > 1

  return due
    .filter((bill) => compareDates(bill.date, newDate) < 0 && !repeats(bill))
    .sort(biggestFirst)
}

function projectMoved(
  data: RunwayData,
  window: ProjectionWindow,
  bills: readonly Occurrence[],
  newDate: IsoDate,
): Projection {
  return project(data, {
    ...window,
    overrides: [
      ...(window.overrides ?? []),
      ...bills.map(({ itemId, projectedDate, amount }) => ({
        itemId,
        date: projectedDate,
        scope: 'once' as const,
        amount,
        newDate,
      })),
    ],
  })
}
