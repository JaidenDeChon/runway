/**
 * Reading the two values every bank writes differently: amounts and dates.
 *
 * Both return `null` for text they can't read with certainty. Guessing at money
 * is worse than asking about it.
 */

import type { IsoDate } from '../dates'
import { isIsoDate } from '../dates'
import type { MinorUnits } from '../money'

const CENTS_DIGITS = 2
const CENTS_PER_UNIT = 100
/** Digits in a thousands group, which is how `1,234` differs from `12,34`. */
const THOUSANDS_GROUP = 3

/**
 * `$1,234.56`, `(12.00)`, `12.00-`, `1.234,56` and `12.00 DR` as signed integer
 * cents. Read from the digits, never through a float.
 */
export function parseAmount(text: string): MinorUnits | null {
  const trimmed = text.trim()
  const isNegative = /^\(.*\)$|^[-−]|[-−]$|\bDR$/i.test(trimmed.replace(/^[^\d(−-]+(?=[-−(])/, ''))
  const digits = trimmed.replace(/\b(?:CR|DR|[A-Z]{3})\b/gi, '').replace(/[\s$€£¥()+−'-]/g, '')
  if (!/^[\d.,]*\d[\d.,]*$/.test(digits)) return null

  const decimalAt = decimalIndex(digits)
  const whole = digits.slice(0, decimalAt).replace(/[.,]/g, '')
  const fraction = digits.slice(decimalAt + 1).replace(/0+$/, '')
  if (/[.,]/.test(fraction) || fraction.length > CENTS_DIGITS) return null

  const cents = Number(whole) * CENTS_PER_UNIT + Number(fraction.padEnd(CENTS_DIGITS, '0'))
  if (!Number.isSafeInteger(cents)) return null
  return isNegative && cents !== 0 ? -cents : cents
}

/**
 * Where the decimal separator is, or the length of the text when there is none.
 *
 * With both separators present it is the last one. With one kind, repeated or
 * followed by exactly three digits after a comma, it is grouping thousands.
 */
function decimalIndex(digits: string): number {
  const last = Math.max(digits.lastIndexOf('.'), digits.lastIndexOf(','))
  if (last === -1) return digits.length
  const separator = digits[last]
  const hasBoth = digits.includes('.') && digits.includes(',')
  const isRepeated = digits.indexOf(separator as string) !== last
  if (isRepeated) return digits.length
  if (hasBoth) return last
  const isGroupingComma = separator === ',' && digits.length - last - 1 === THOUSANDS_GROUP
  return isGroupingComma ? digits.length : last
}

/** Which of the first two numbers in `03/04/2026` is the month. */
export type DateOrder = 'month-first' | 'day-first'

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const MONTHS_IN_YEAR = 12
const CENTURY = '20'

const YEAR_FIRST = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/
/** `20260805`, or with OFX's hours, minutes and seconds run on behind it. */
const COMPACT = /^(\d{4})(\d{2})(\d{2})(?:\d{4}(?:\d{2})?)?(?!\d)/
const YEAR_LAST = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{4}|\d{2})(?!\d)/
const MONTH_NAME_FIRST = /^([a-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})/i
const MONTH_NAME_SECOND = /^(\d{1,2})[- ]([a-z]{3})[a-z]*\.?[- ](\d{4}|\d{2})(?!\d)/i

function isoFrom(year: string, month: number | string, day: string): IsoDate | null {
  const fullYear = year.length === 2 ? `${CENTURY}${year}` : year
  const iso = `${fullYear}-${String(month).padStart(2, '0')}-${day.padStart(2, '0')}`
  return isIsoDate(iso) ? iso : null
}

/** A calendar day in any common layout. A time after it is ignored. */
export function parseDate(text: string, order: DateOrder): IsoDate | null {
  const value = text.trim()

  const yearFirst = YEAR_FIRST.exec(value) ?? COMPACT.exec(value)
  if (yearFirst) return isoFrom(yearFirst[1] ?? '', yearFirst[2] ?? '', yearFirst[3] ?? '')

  const yearLast = YEAR_LAST.exec(value)
  if (yearLast) {
    const [, first = '', second = '', year = ''] = yearLast
    return order === 'month-first' ? isoFrom(year, first, second) : isoFrom(year, second, first)
  }

  const named = MONTH_NAME_FIRST.exec(value)
  if (named) return isoFrom(named[3] ?? '', monthNumber(named[1]), named[2] ?? '')
  const namedSecond = MONTH_NAME_SECOND.exec(value)
  if (namedSecond)
    return isoFrom(namedSecond[3] ?? '', monthNumber(namedSecond[2]), namedSecond[1] ?? '')
  return null
}

function monthNumber(name = ''): number {
  return MONTHS.indexOf(name.toLowerCase()) + 1
}

export interface GuessedDateOrder {
  readonly order: DateOrder
  /** False when no date in the file settles it, as in a file of only `03/04`s. */
  readonly isCertain: boolean
}

/** Works out the order from the dates themselves: a 25 can only be a day. */
export function guessDateOrder(values: readonly string[]): GuessedDateOrder {
  let sawYearLast = false
  for (const value of values) {
    const match = YEAR_LAST.exec(value.trim())
    if (!match) continue
    sawYearLast = true
    if (Number(match[1]) > MONTHS_IN_YEAR) return { order: 'day-first', isCertain: true }
    if (Number(match[2]) > MONTHS_IN_YEAR) return { order: 'month-first', isCertain: true }
  }
  return { order: 'month-first', isCertain: !sawYearLast }
}
