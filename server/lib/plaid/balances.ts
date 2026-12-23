/**
 * Which of Plaid's balances becomes Runway's reading, and which accounts can be
 * linked at all. ADR 0004, "Accounts and modes" and "Balances and history".
 *
 * Runway stores what the owner has: money in an account is positive, money
 * owed is negative. Plaid reports credit cards and loans as a positive amount
 * owed, so those are negated, here and nowhere else.
 */

import { plaidAmountToCents } from './money'

/** The parts of a Plaid account this module reads. Matches Plaid's `AccountBase`. */
export interface PlaidAccountLike {
  readonly account_id: string
  readonly name: string
  readonly official_name?: string | null
  readonly mask?: string | null
  readonly type: string
  readonly subtype?: string | null
  readonly balances: {
    readonly available?: number | null
    readonly current?: number | null
    readonly iso_currency_code?: string | null
    readonly unofficial_currency_code?: string | null
  }
}

const OWED_TYPES = new Set(['credit', 'loan'])

/**
 * Investment and loan balances move with the market or with amortization, not
 * with spending, so they start hidden from the dashboard's combined line. The
 * owner can show them. `brokerage` is Plaid's older name for `investment`.
 */
const HIDDEN_BY_DEFAULT_TYPES = new Set(['investment', 'brokerage', 'loan'])

export function hiddenFromDashboardByDefault(type: string): boolean {
  return HIDDEN_BY_DEFAULT_TYPES.has(type)
}

/**
 * The reading for one account, in signed integer cents, or `null` when Plaid
 * gave no usable balance (the account is then left as it is, not zeroed).
 *
 * - depository: `available`, falling back to `current`. `available` is what
 *   can actually be spent today, pending charges included.
 * - credit, loan: `current`, negated. A card's `available` is the remaining
 *   credit, not the balance.
 * - everything else: `current`.
 */
export function readingCentsFor(account: PlaidAccountLike): number | null {
  const { available, current } = account.balances

  if (account.type === 'depository') {
    const value = available ?? current
    return value == null ? null : plaidAmountToCents(value)
  }

  if (current == null) return null
  const cents = plaidAmountToCents(current)
  if (!OWED_TYPES.has(account.type)) return cents
  return cents === 0 ? 0 : -cents
}

export type Linkability =
  | { readonly linkable: true }
  | { readonly linkable: false; readonly reason: string }

/**
 * Runway has no currency field, so only US dollar accounts can be linked.
 * The reason is written for the mapping screen, which shows it as is.
 */
export function linkabilityOf(account: PlaidAccountLike): Linkability {
  const code = account.balances.iso_currency_code
  if (code === 'USD') return { linkable: true }
  const named = code ?? account.balances.unofficial_currency_code ?? null
  return {
    linkable: false,
    reason: named
      ? `Runway only tracks US dollars, and this account is in ${named}.`
      : 'Runway only tracks US dollars, and Plaid did not say which currency this account is in.',
  }
}
