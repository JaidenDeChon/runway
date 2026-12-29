/**
 * The form state behind `RecurringItemEditor.vue`, and the pure steps between
 * it and a `RecurringItemDraft` (issue #61).
 *
 * Kept out of the component for the reason `occurrence-editor.ts` is: the
 * repo has no component-test project, and the part of this editor that can
 * lose data — what a save sends for fields the user never touched — has to
 * be under unit test. Seeding and drafting live side by side here so a test
 * can run one into the other and assert that an untouched save changes
 * nothing.
 *
 * No arithmetic on money. Date helpers come from the domain, which owns them.
 */

import { nextOccurrenceOnOrAfter } from '~~/domain/cadence'
import type { IsoDate } from '~~/domain/dates'
import { compareDates, dayOfMonth, isIsoDate, isoWeekday } from '~~/domain/dates'
import type { MinorUnits } from '~~/domain/money'
import type { Cadence, RecurringItem, RecurringKind } from '~~/domain/types'
import { LAST_DAY_OF_MONTH } from '~~/domain/types'
import type { RecurringItemDraft } from './supabase/recurring-items'

/**
 * Everything the editor can show. Mutable, because the component wraps it in
 * `reactive()`.
 *
 * The two day sets are plain arrays, empty when nothing is picked. Both are
 * held at once, whatever the cadence, so switching cadence and back doesn't
 * throw away a selection. `buildRecurringItemDraft` decides which one, if
 * either, is saved.
 */
export interface RecurringItemForm {
  type: RecurringKind
  name: string
  cadence: Cadence
  accountId: string
  amount: MinorUnits
  nextOccurrence: IsoDate
  isVariable: boolean
  hasStartsOn: boolean
  // Like `endsOn`, always a real date even while unticked, so ticking the
  // checkbox shows a sensible value straight away instead of a blank input.
  startsOn: IsoDate
  hasEndsOn: boolean
  endsOn: IsoDate
  daysOfMonth: number[]
  daysOfWeek: number[]
}

/** Which day picker, if any, a cadence uses. Mirrors `recurring_rules`' two check constraints. */
export type DaySetKind = 'month' | 'week' | null

export function daySetKind(cadence: Cadence): DaySetKind {
  if (cadence === 'monthly') return 'month'
  if (cadence === 'weekly' || cadence === 'biweekly') return 'week'
  return null
}

export interface DayOption {
  readonly value: number
  /** What the toggle shows. */
  readonly label: string
  /** What a screen reader announces, where the visible label is abbreviated. */
  readonly name: string
}

/** `1` → `1st`, `22` → `22nd`, `13` → `13th`. */
export function ordinal(n: number): string {
  const tens = n % 100
  if (tens >= 11 && tens <= 13) return `${n}th`
  switch (n % 10) {
    case 1:
      return `${n}st`
    case 2:
      return `${n}nd`
    case 3:
      return `${n}rd`
    default:
      return `${n}th`
  }
}

/** 1 to 31, then month end. The values are exactly what `days_of_month` accepts. */
export const DAY_OF_MONTH_OPTIONS: readonly DayOption[] = [
  ...Array.from({ length: 31 }, (_, index) => ({
    value: index + 1,
    label: String(index + 1),
    name: ordinal(index + 1),
  })),
  { value: LAST_DAY_OF_MONTH, label: 'Last day', name: 'Last day of the month' },
]

const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

/** ISO-numbered, Monday first, matching `days_of_week`. */
export const WEEKDAY_OPTIONS: readonly DayOption[] = WEEKDAY_NAMES.map((name, index) => ({
  value: index + 1,
  label: name.slice(0, 3),
  name,
}))

/**
 * Ascending and de-duplicated, or `undefined` when nothing is picked.
 *
 * `undefined` rather than `[]` because the database rejects the empty array
 * (`recurring_rules_days_of_month_ck`): no days picked means "the day the
 * next occurrence falls on", and absent is how that is stored. Sorted the way
 * the database's own trigger sorts (plain numeric order, so month end's `-1`
 * comes first), so a value read back is identical to the value sent.
 */
export function normalizeDaySet(days: readonly number[]): readonly number[] | undefined {
  if (days.length === 0) return undefined
  return [...new Set(days)].sort((a, b) => a - b)
}

/** A ToggleGroup's `update:model-value` payload, narrowed to the day numbers it holds. */
export function toDayNumbers(value: unknown): number[] {
  if (!Array.isArray(value)) return []
  return value.filter((day): day is number => typeof day === 'number')
}

/**
 * The form for `item`, or a blank one for a new item, plus the date the
 * "Next occurrence" field was seeded with.
 *
 * An existing item's stored anchor may already be in the past (a bill from
 * months ago whose cadence has simply been running since), so the field opens
 * on the true next occurrence. `buildRecurringItemDraft` needs that seeded
 * value to tell "left untouched" apart from "re-typed the same date".
 */
export function seedRecurringItemForm(
  item: RecurringItem | null,
  context: { readonly today: IsoDate; readonly firstAccountId: string },
): { form: RecurringItemForm; seededNextOccurrence: IsoDate | null } {
  const { today, firstAccountId } = context
  if (!item) {
    return {
      seededNextOccurrence: null,
      form: {
        type: 'bill',
        name: '',
        cadence: 'monthly',
        accountId: firstAccountId,
        amount: 0,
        nextOccurrence: today,
        isVariable: false,
        hasStartsOn: false,
        startsOn: today,
        hasEndsOn: false,
        endsOn: today,
        daysOfMonth: [],
        daysOfWeek: [],
      },
    }
  }
  const seeded = nextOccurrenceOnOrAfter(item, today) ?? item.nextOccurrence
  return {
    seededNextOccurrence: seeded,
    form: {
      type: item.kind,
      name: item.name,
      cadence: item.cadence,
      accountId: item.accountId,
      amount: item.amount,
      nextOccurrence: seeded,
      isVariable: item.isVariable,
      hasStartsOn: item.startsOn !== undefined,
      startsOn: item.startsOn ?? today,
      hasEndsOn: item.endsOn !== undefined,
      endsOn: item.endsOn ?? today,
      daysOfMonth: [...(item.daysOfMonth ?? [])],
      daysOfWeek: [...(item.daysOfWeek ?? [])],
    },
  }
}

/**
 * What a blocked Save should say, or `null` when the dates are fine.
 *
 * Only the date fields get a message. A blank name, a zero amount or a
 * missing account already disable Save with no message, and that stays as it
 * was. A date problem needs words because the cause can be below the fold:
 * `ends_on >= starts_on` is a database check, and a ticked date that was
 * cleared would otherwise reach the database as `''`.
 */
export function dateProblem(form: RecurringItemForm): string | null {
  if (!isIsoDate(form.nextOccurrence)) return 'Pick a date for the next occurrence.'
  if (form.hasStartsOn && !isIsoDate(form.startsOn))
    return 'Pick a start date, or untick "This rule starts on a date".'
  if (form.hasEndsOn && !isIsoDate(form.endsOn))
    return 'Pick a last occurrence, or untick "This rule ends on a date".'
  if (form.hasStartsOn && form.hasEndsOn && compareDates(form.endsOn, form.startsOn) < 0) {
    return "The last occurrence can't be before the start date."
  }
  return null
}

/**
 * Whether Save can run. A blank name, a zero amount or no account all fail at
 * the database (`amount_cents > 0`, `account_id not null`), so Save stays
 * disabled until each is real, as it already did before day sets existed.
 */
export function isRecurringItemFormValid(form: RecurringItemForm): boolean {
  return (
    form.name.trim().length > 0 &&
    form.amount > 0 &&
    form.accountId.length > 0 &&
    dateProblem(form) === null
  )
}

/**
 * Whether `form` differs from what the editor opened on. Compared field by
 * field and by value: each one is a string, number, boolean or number array.
 */
export function isRecurringItemFormDirty(
  form: RecurringItemForm,
  seeded: RecurringItemForm,
): boolean {
  const fields = Object.keys(seeded) as (keyof RecurringItemForm)[]
  return fields.some((field) => JSON.stringify(form[field]) !== JSON.stringify(seeded[field]))
}

/**
 * The help line under a day picker. It says what the rule will do with the
 * current selection, because "nothing picked" is a real setting rather than
 * a blank field.
 */
export function daySetHint(form: RecurringItemForm): string | null {
  const kind = daySetKind(form.cadence)
  if (kind === null) return null
  const picked = (kind === 'month' ? form.daysOfMonth : form.daysOfWeek).length > 0
  const anchor = isIsoDate(form.nextOccurrence) ? form.nextOccurrence : null

  if (picked) {
    return form.cadence === 'biweekly'
      ? 'Lands on each picked day every other week, counted from the week of the next occurrence.'
      : 'Lands on each picked day, starting from the next occurrence.'
  }
  if (anchor === null) return 'None picked, so it repeats on the day of the next occurrence.'
  if (kind === 'month') {
    return `None picked, so it repeats on the ${ordinal(dayOfMonth(anchor))}, the day of the next occurrence.`
  }
  const weekday = WEEKDAY_NAMES[isoWeekday(anchor) - 1]
  return form.cadence === 'biweekly'
    ? `None picked, so it repeats every other ${weekday}, the day of the next occurrence.`
    : `None picked, so it repeats every ${weekday}, the day of the next occurrence.`
}

/**
 * The payload for `saveRecurringItem`.
 *
 * - **Only the day set the cadence uses is sent.** The database rejects
 *   `days_of_month` on anything but a monthly rule, and `days_of_week` on
 *   anything but weekly or biweekly. A picker hidden by a cadence change is
 *   dropped here rather than trusted.
 * - **An untouched date keeps the stored anchor while the rule still agrees
 *   with the screen.** The field shows the true next occurrence, but that is
 *   a projection, not an edit, and writing it back would trim the rule's
 *   look-back on every unrelated save. So the stored anchor, even one in the
 *   past, is sent whenever the rule as it will be saved still lands next on
 *   the date shown.
 * - **Otherwise the date shown is the anchor.** Changing the cadence or the
 *   days can move where the stored anchor leads: unpick both days of a rule
 *   anchored on the 18th and it would repeat on the 18th, while the field
 *   and `daySetHint` both describe the date shown. Sending that date makes
 *   the saved rule do what the editor said it would.
 * - **Optional fields are absent, never `undefined`.** `exactOptionalPropertyTypes`
 *   tells the two apart, and `toRecurringRuleColumns` turns absent into `null`.
 */
export function buildRecurringItemDraft(
  form: RecurringItemForm,
  original: RecurringItem | null,
  seededNextOccurrence: IsoDate | null,
  today: IsoDate,
): RecurringItemDraft {
  const kind = daySetKind(form.cadence)
  const daysOfMonth = kind === 'month' ? normalizeDaySet(form.daysOfMonth) : undefined
  const daysOfWeek = kind === 'week' ? normalizeDaySet(form.daysOfWeek) : undefined

  const draft: RecurringItemDraft = {
    ...(original ? { id: original.id } : {}),
    name: form.name.trim(),
    kind: form.type,
    amount: form.amount,
    cadence: form.cadence,
    accountId: form.accountId,
    nextOccurrence: form.nextOccurrence,
    // Income never carries the variable flag. The bill-only checkbox is
    // hidden, not cleared, on the Income tab, so the rule is enforced here.
    isVariable: form.type === 'bill' ? form.isVariable : false,
    ...(daysOfMonth ? { daysOfMonth } : {}),
    ...(daysOfWeek ? { daysOfWeek } : {}),
    ...(form.hasStartsOn ? { startsOn: form.startsOn } : {}),
    ...(form.hasEndsOn ? { endsOn: form.endsOn } : {}),
  }

  // A typed date, and every new item, is sent as it stands.
  if (!original || form.nextOccurrence !== seededNextOccurrence) return draft

  const keepingAnchor = { ...draft, id: original.id, nextOccurrence: original.nextOccurrence }
  const next = nextOccurrenceOnOrAfter(keepingAnchor, today)
  // `null` is a rule with nothing left to land on, an ended one: the field
  // has no future date to honour, so the stored anchor and its history stay.
  return next === null || next === form.nextOccurrence ? keepingAnchor : draft
}
