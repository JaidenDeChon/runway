/**
 * Parsing the bodies the Plaid routes accept.
 *
 * Every route learns *who* is calling from `requireUser(event)`, never from
 * here: none of these shapes has a user id field, and an extra field is
 * ignored rather than read. What a body may carry is the owner's choices: which
 * Item, which Runway account, a name and a colour.
 *
 * Each parser returns the parsed value or a message for a 400. Messages name
 * the field, never echo its value.
 */

import { ACCOUNT_COLORS, type AccountColor } from '../../../domain/types'

export type Parsed<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly message: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** Mirrors `accounts.name`'s check in `20260819171405_core_domain_schema.sql`. Change both together. */
const ACCOUNT_NAME_MAX = 80
/** Plaid's ids are opaque strings; this only keeps an absurd one out of a query. */
const PLAID_ID_MAX = 200
/** Longer than any IANA zone name, so a real zone always fits and junk is refused before `Intl`. */
const TIME_ZONE_MAX = 64

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function fail<T>(message: string): Parsed<T> {
  return { ok: false, message }
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value)
}

function isPlaidId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= PLAID_ID_MAX
}

/** Whether a string names a real IANA time zone. `Intl` is the only authority. */
export function isTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > TIME_ZONE_MAX) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}

// ── /api/plaid/link-token ───────────────────────────────────────────────────

export interface LinkTokenBody {
  /** Present to repair an existing Item in update mode. */
  readonly itemId: string | null
}

export function parseLinkTokenBody(body: unknown): Parsed<LinkTokenBody> {
  if (body === undefined || body === null || body === '')
    return { ok: true, value: { itemId: null } }
  if (!isRecord(body)) return fail('Expected a JSON object.')
  if (body.itemId === undefined || body.itemId === null)
    return { ok: true, value: { itemId: null } }
  if (!isUuid(body.itemId)) return fail('itemId must be a connection id.')
  return { ok: true, value: { itemId: body.itemId } }
}

// ── /api/plaid/exchange ─────────────────────────────────────────────────────

export interface ExchangeBody {
  readonly publicToken: string
  /** From Link's metadata. Checked again against Plaid after the exchange. */
  readonly institutionId: string
  /** The owner's home time zone, confirmed on their first link. */
  readonly timeZone: string | null
}

export function parseExchangeBody(body: unknown): Parsed<ExchangeBody> {
  if (!isRecord(body)) return fail('Expected a JSON object.')
  if (!isPlaidId(body.publicToken)) return fail('publicToken is required.')
  if (!isPlaidId(body.institutionId)) return fail('institutionId is required.')
  let timeZone: string | null = null
  if (body.timeZone !== undefined && body.timeZone !== null) {
    if (!isTimeZone(body.timeZone)) return fail('timeZone must be an IANA time zone.')
    timeZone = body.timeZone
  }
  return {
    ok: true,
    value: { publicToken: body.publicToken, institutionId: body.institutionId, timeZone },
  }
}

// ── /api/plaid/items/:id/accounts ───────────────────────────────────────────

export type AccountChoice =
  | { readonly plaidAccountId: string; readonly action: 'adopt'; readonly accountId: string }
  | {
      readonly plaidAccountId: string
      readonly action: 'create'
      readonly name: string
      readonly color: AccountColor
    }
  | { readonly plaidAccountId: string; readonly action: 'skip' }

function parseChoice(raw: unknown, index: number): Parsed<AccountChoice> {
  const where = `choices[${index}]`
  if (!isRecord(raw)) return fail(`${where} must be an object.`)
  if (!isPlaidId(raw.plaidAccountId)) return fail(`${where}.plaidAccountId is required.`)
  const plaidAccountId = raw.plaidAccountId

  switch (raw.action) {
    case 'adopt':
      if (!isUuid(raw.accountId)) return fail(`${where}.accountId must be an account id.`)
      return { ok: true, value: { plaidAccountId, action: 'adopt', accountId: raw.accountId } }
    case 'create': {
      const name = typeof raw.name === 'string' ? raw.name.trim() : ''
      if (name.length === 0 || name.length > ACCOUNT_NAME_MAX) {
        return fail(`${where}.name must be 1 to ${ACCOUNT_NAME_MAX} characters.`)
      }
      if (!ACCOUNT_COLORS.includes(raw.color as AccountColor)) {
        return fail(`${where}.color must be one of ${ACCOUNT_COLORS.join(', ')}.`)
      }
      return {
        ok: true,
        value: { plaidAccountId, action: 'create', name, color: raw.color as AccountColor },
      }
    }
    case 'skip':
      return { ok: true, value: { plaidAccountId, action: 'skip' } }
    default:
      return fail(`${where}.action must be adopt, create or skip.`)
  }
}

/**
 * One choice per Plaid account, and no Runway account adopted twice. The
 * database's unique index would refuse a double adoption too; refusing it here
 * gives the owner a reason instead of a 500.
 */
export function parseAccountChoices(body: unknown): Parsed<readonly AccountChoice[]> {
  if (!isRecord(body) || !Array.isArray(body.choices)) return fail('choices must be a list.')
  if (body.choices.length === 0) return fail('choices must not be empty.')

  const choices: AccountChoice[] = []
  const seenPlaid = new Set<string>()
  const seenAdopted = new Set<string>()
  for (const [index, raw] of body.choices.entries()) {
    const parsed = parseChoice(raw, index)
    if (!parsed.ok) return parsed
    const choice = parsed.value
    if (seenPlaid.has(choice.plaidAccountId)) {
      return fail(`choices[${index}] repeats a bank account already chosen.`)
    }
    seenPlaid.add(choice.plaidAccountId)
    if (choice.action === 'adopt') {
      if (seenAdopted.has(choice.accountId)) {
        return fail(`choices[${index}] adopts an account another choice already adopts.`)
      }
      seenAdopted.add(choice.accountId)
    }
    choices.push(choice)
  }
  return { ok: true, value: choices }
}
