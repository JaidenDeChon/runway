/**
 * The Runway data model.
 *
 * Two rules hold everywhere in this file and are not negotiable:
 *
 * 1. **Money is integer minor units.** Every field typed `MinorUnits` is whole
 *    cents. Nothing in the domain or the app ever holds a monetary float;
 *    major units exist only at the input/display edge.
 * 2. **Dates are calendar days**, `YYYY-MM-DD`, never instants. See `dates.ts`.
 */

import type { IsoDate } from './dates'
import type { MinorUnits } from './money'
import type { StoredOccurrenceOverride } from './overrides'

/**
 * The chart ramp slot an account's line is drawn in.
 *
 * Only three of the five ramp slots are assignable: `--chart-1` is reserved for
 * the combined burndown line and `--chart-5` for what-if tinting, so offering
 * either as an account color would collide with a line the user cannot move.
 */
export type AccountColor = 'chart-2' | 'chart-3' | 'chart-4'

export const ACCOUNT_COLORS: readonly AccountColor[] = ['chart-2', 'chart-3', 'chart-4'] as const

export interface Account {
  readonly id: string
  readonly name: string
  /** A point-in-time reading, true as of `balanceAsOf`. Projection runs forward from there. */
  readonly balance: MinorUnits
  readonly balanceAsOf: IsoDate
  readonly color: AccountColor
  /**
   * Whether daily discretionary spending drains this account.
   *
   * At most one account may hold this at a time; the invariant is enforced by
   * `setDiscretionarySource`, not by whichever screen happens to write it.
   */
  readonly isDiscretionarySource: boolean
  /**
   * The calendar day this account was archived, or absent while it is active.
   *
   * Archiving rather than deleting is the point: a deleted account takes its
   * recurring items, occurrences and transactions with it (see the cascade in
   * docs/database/schema.md) and corrupts every past projection that referenced
   * it. An archived account keeps all of that and simply stops being projected.
   *
   * Optional rather than `IsoDate | null`, matching `startsOn` / `daysOfMonth`:
   * `exactOptionalPropertyTypes` distinguishes "absent" from "present and
   * undefined", and absent is what active means.
   */
  readonly archivedOn?: IsoDate
}

/**
 * A balance reading recorded for an account on some past day, kept after a
 * later reading supersedes it as the account's current one.
 *
 * This is what lets a new reading move the chart only from its own day
 * forward: `project` walks each account's readings oldest first, and only the
 * earliest is ever allowed to back-fill days before it. Every later one
 * overwrites the days from its own `asOf` onward and never touches what an
 * earlier reading already said about a day before it — see `integrate` in
 * `domain/projection.ts`. Maps to `public.balance_readings`.
 */
export interface BalanceSnapshot {
  readonly accountId: string
  readonly balance: MinorUnits
  readonly asOf: IsoDate
}

export type Cadence = 'weekly' | 'biweekly' | 'monthly' | 'annual'

/**
 * The cadences the recurring-item editor offers.
 *
 * `docs/design/recurring-items/spec.md` line 187 enumerates only Weekly /
 * Biweekly / Monthly, but issue #8's own in-scope list names "annual"
 * explicitly, so this is the issue overriding the design artifact rather than
 * a schema consequence — the schema and `occurrenceDates` have supported
 * `annual` since #4 (see `domain/cadence.ts`); the picker simply didn't offer
 * it until now. `daysOfMonth` / `daysOfWeek` below followed the same path:
 * supported by the database and the engine from the start, and given editor
 * controls by issue #61.
 */
export const CADENCES: readonly Cadence[] = ['weekly', 'biweekly', 'monthly', 'annual'] as const

/**
 * The `daysOfMonth` value meaning "the last day of whatever month this is".
 *
 * A month-end bill is a real, common thing, and `31` only means month-end in
 * seven months of the year. Storing the intent separately from the number keeps
 * "the 31st, clamped" distinguishable from "month end, whenever that falls".
 */
export const LAST_DAY_OF_MONTH = -1

export type RecurringKind = 'bill' | 'income'

/**
 * A bill or income rule, expanded into individual occurrences by
 * `occurrenceDates`.
 *
 * Apply-to-future is a **split**, never a bulk occurrence edit: close this
 * rule with `endsOn` and open a new rule from the change date forward via
 * `startsOn`. Bulk-updating occurrence rows loses history and breaks
 * reconciliation — see `docs/database/schema.md`.
 */
export interface RecurringItem {
  readonly id: string
  readonly name: string
  readonly kind: RecurringKind
  /**
   * Always a positive magnitude. The sign is derived from `kind` at projection
   * time, so a bill can never be accidentally stored as a positive delta.
   */
  readonly amount: MinorUnits
  readonly cadence: Cadence
  /**
   * Extra days of the month a `monthly` item lands on. Omitted — the usual
   * case — means the single day `nextOccurrence` falls on.
   *
   * `[1, 15]` is semi-monthly, which is how most paychecks arrive; any other
   * combination works the same way, and `LAST_DAY_OF_MONTH` (-1) means month
   * end. A day the month does not have clamps to that month's last day, so
   * `[30, 31]` produces one occurrence in February, not two.
   *
   * Ignored for every cadence but `monthly`.
   */
  readonly daysOfMonth?: readonly number[]
  /**
   * Extra weekdays a `weekly` or `biweekly` item lands on, ISO-numbered —
   * 1 = Monday through 7 = Sunday. Omitted means the weekday `nextOccurrence`
   * falls on.
   *
   * Biweekly still takes its phase from `nextOccurrence`: the week containing
   * it, then every other week.
   *
   * Ignored for every cadence but `weekly` and `biweekly`.
   */
  readonly daysOfWeek?: readonly number[]
  readonly accountId: string
  /**
   * The rule's first occurrence — a floor, not merely a phase. `occurrenceDates`
   * expands backwards from it to fill a chart's look-back, but never produces a
   * date before it; the day-of-month/weekday it carries feeds the cycle, but
   * the cycle itself never starts earlier than this date. Maps to
   * `recurring_rules.anchor_date`.
   */
  readonly nextOccurrence: IsoDate
  /**
   * Bill-only: the amount changes each cycle (a utility bill). Purely a
   * presentation marker — the stored amount is still what projection uses.
   */
  readonly isVariable: boolean
  /** Inclusive window bound. `undefined` means unbounded in that direction. */
  readonly startsOn?: IsoDate
  /** Inclusive window bound. `undefined` means unbounded in that direction. */
  readonly endsOn?: IsoDate
}

/**
 * Money that moved on one account on one day.
 *
 * A move between two of the user's own accounts is two of these, one out and
 * one in, sharing a `transferGroupId` (issue #56). The engine treats them like
 * any other pair of transactions: they cancel on the combined line because
 * they are equal and opposite, not because anything recognised them.
 */
export interface Transaction {
  readonly id: string
  readonly accountId: string
  readonly date: IsoDate
  /** Signed, like `Occurrence.amount`: money in is positive, money out negative. */
  readonly amount: MinorUnits
  readonly description: string
  /** Shared by the two halves of a transfer, absent on everything else. */
  readonly transferGroupId?: string
}

/**
 * Days on which `transactions` is a complete record of an account, both ends
 * included, because a bank's own file said so (issue #22).
 *
 * A forecast is a guess at what will happen; a statement is what did. On these
 * days the engine uses the statement and leaves its guesses out, or rent would
 * be counted once as the recurring bill and again as the payment.
 */
export interface RecordedSpan {
  readonly accountId: string
  readonly from: IsoDate
  readonly to: IsoDate
}

/**
 * Everything the projection engine reads. Screens hold one of these and derive
 * every figure they show from it.
 */
export interface RunwayData {
  /** Active accounts only. An archived account is not part of the forecast; `project` filters them defensively as well. */
  readonly accounts: readonly Account[]
  readonly recurringItems: readonly RecurringItem[]
  readonly transactions: readonly Transaction[]
  /** Which days `transactions` fully accounts for. Spans may overlap. */
  readonly recordedSpans: readonly RecordedSpan[]
  /**
   * Readings older than each account's current `balanceAsOf`, oldest first
   * within an account. A reading naming an account not in `accounts` is
   * ignored, the same stance `applyBalanceReadings` takes for readings applied
   * live.
   *
   * `Account.balance`/`balanceAsOf` is always the most recent reading — it is
   * never duplicated in here — so an account with no correcting history at all
   * (the common case today) contributes nothing to this array.
   */
  readonly balanceHistory: readonly BalanceSnapshot[]
  /**
   * What discretionary spending costs per month, drawn from the account flagged
   * `isDiscretionarySource`.
   *
   * Held monthly rather than daily because that is the figure a person can
   * actually state about themselves, and because a month is what it is divided
   * by — see `domain/discretionary.ts`. It mirrors
   * `user_settings.monthly_discretionary_cents` one-to-one, with no conversion
   * in between.
   */
  readonly monthlyDiscretionarySpend: MinorUnits
  /** The lowest balance the user is willing to see. Drives the covered/short verdict. */
  readonly safetyCushion: MinorUnits
  /**
   * The IANA timezone the user's calendar days are measured in, or `null` to
   * follow whatever device they are on.
   *
   * `null` is the default and the right one for almost everybody: "what day is
   * it" should follow the device you are holding. The field exists for the
   * cases where it should not — somebody working abroad who still budgets on
   * home dates — and because the answer has to be storable to survive the move
   * from browser storage to an account. A device-derived zone is not user data;
   * an override is.
   *
   * The engine never reads this directly. It is resolved to a concrete zone at
   * the app edge and handed to `todayIn`, because the domain does not know what
   * device it is running on — see `domain/dates.ts`.
   */
  readonly timeZone: string | null
  /**
   * Persisted single-occurrence edits — `occurrences.actual_*` plus
   * `is_overridden = true` for rows the user has hand-edited
   * (docs/database/schema.md § "The regeneration contract").
   * `domain/projection.ts` `occurrencesIn` layers these onto the rule-expanded
   * series before `ProjectionWindow.overrides`' what-if previews, so a saved
   * edit moves every screen and survives reload — see issue #15.
   *
   * Required, not optional: a field that exists only in memory is a field
   * that gets lost the day it stops being threaded through, so every
   * `RunwayData` construction site has to say so, and `bun run typecheck`
   * finds any that do not.
   */
  readonly occurrenceOverrides: readonly StoredOccurrenceOverride[]
}
