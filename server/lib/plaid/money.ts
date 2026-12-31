/**
 * Plaid's amounts, turned into integer cents at the edge.
 *
 * Plaid sends money as JSON numbers (`110.12`). `Math.round(110.12 * 100)`
 * happens to work for that one, and fails for others: `1.005 * 100` is
 * `100.49999999999999`. So the number is read as the decimal text it was sent
 * as, and the digits are moved, never multiplied. `String(n)` gives the
 * shortest text that round-trips to the same double, which for any amount a
 * bank reports is exactly the decimal the JSON carried.
 *
 * Errors name the problem and never the value: an amount is a balance, and a
 * balance must not reach a log.
 */

export class PlaidAmountError extends Error {
  constructor(problem: string) {
    super(`Plaid sent an amount Runway cannot read: ${problem}.`)
    this.name = 'PlaidAmountError'
  }
}

const DECIMAL = /^(-)?(\d+)(?:\.(\d+))?$/

/**
 * Converts a decimal amount, as a number or as text, into integer cents.
 *
 * More than two decimal places is rounded half away from zero on the digits
 * themselves. Plaid documents amounts as two-place decimals for USD, so this
 * only matters for an account Runway refuses anyway, but a reading of
 * `12.345` should not throw where `12.34` would not.
 */
export function plaidAmountToCents(amount: number | string): number {
  if (typeof amount === 'number' && !Number.isFinite(amount)) {
    throw new PlaidAmountError('not a finite number')
  }
  const text = typeof amount === 'number' ? String(amount) : amount.trim()
  const match = DECIMAL.exec(text)
  if (!match) throw new PlaidAmountError('not a plain decimal')

  const [, sign, whole = '0', fraction = ''] = match
  const padded = fraction.padEnd(3, '0')
  let cents = BigInt(whole) * 100n + BigInt(padded.slice(0, 2))
  if (Number(padded[2]) >= 5) cents += 1n

  const signed = sign ? -cents : cents
  if (signed > BigInt(Number.MAX_SAFE_INTEGER) || signed < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new PlaidAmountError('too large')
  }
  // `-0` would compare equal to 0 and still print as "-0" somewhere.
  return signed === 0n ? 0 : Number(signed)
}
