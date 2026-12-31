/**
 * A cache in front of Plaid's `/webhook_verification_key/get`.
 *
 * The webhook route is public, and the key id it looks up comes from a JWT
 * header nobody has verified yet. Without this, every junk POST would cost an
 * authenticated Plaid call under Runway's client id, and a flood could use up
 * Plaid's rate limit and break real verification and syncs.
 *
 * So a key id must look like one of Plaid's before it is looked up, each
 * answer (a key or "no such key") is kept for a while, and only a few new key
 * ids are looked up per minute. Plaid signs with very few keys at a time, so a
 * real webhook almost always hits the cache.
 *
 * The cache lives in memory. On a serverless host each warm instance has its
 * own, which is enough: the point is that one request can no longer buy one
 * Plaid call.
 */

import type { PlaidWebhookKey } from './webhook-verification'

/** Plaid's key ids are UUIDs; this allows any short id made of the same characters. */
const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/

const MINUTE_MS = 60_000

export const WEBHOOK_KEY_CACHE_DEFAULTS = {
  /** How long a key Plaid returned is kept. Its own expiry is still checked on every use. */
  hitTtlMs: 60 * MINUTE_MS,
  /** How long "Plaid has no such key" is kept, so a repeated bad id costs nothing. */
  missTtlMs: 5 * MINUTE_MS,
  /** New key ids looked up at Plaid per window. A real rotation needs one. */
  maxLookupsPerWindow: 10,
  windowMs: MINUTE_MS,
  /** Most key ids remembered at once, so random ids cannot grow the cache without bound. */
  maxEntries: 100,
} as const

export interface WebhookKeyCacheOptions {
  readonly now: () => number
  readonly hitTtlMs?: number
  readonly missTtlMs?: number
  readonly maxLookupsPerWindow?: number
  readonly windowMs?: number
  readonly maxEntries?: number
}

export interface WebhookKeyCache {
  /** The key for `kid`, from the cache or from `fetchKey`. `null` for a bad, unknown or throttled id. */
  get(
    kid: string,
    fetchKey: (kid: string) => Promise<PlaidWebhookKey | null>,
  ): Promise<PlaidWebhookKey | null>
}

export function isPlausibleKeyId(kid: string): boolean {
  return KEY_ID_PATTERN.test(kid)
}

export function createWebhookKeyCache(options: WebhookKeyCacheOptions): WebhookKeyCache {
  const settings = { ...WEBHOOK_KEY_CACHE_DEFAULTS, ...options }
  const entries = new Map<string, { key: PlaidWebhookKey | null; expiresAt: number }>()
  let windowStart = Number.NEGATIVE_INFINITY
  let lookupsInWindow = 0

  function mayLookUp(now: number): boolean {
    if (now - windowStart >= settings.windowMs) {
      windowStart = now
      lookupsInWindow = 0
    }
    if (lookupsInWindow >= settings.maxLookupsPerWindow) return false
    lookupsInWindow += 1
    return true
  }

  function remember(kid: string, key: PlaidWebhookKey | null, now: number): void {
    if (entries.size >= settings.maxEntries && !entries.has(kid)) {
      // Drop the oldest entry. A Map iterates in insertion order.
      const oldest = entries.keys().next()
      if (!oldest.done) entries.delete(oldest.value)
    }
    const ttl = key ? settings.hitTtlMs : settings.missTtlMs
    entries.set(kid, { key, expiresAt: now + ttl })
  }

  return {
    async get(kid, fetchKey) {
      if (!isPlausibleKeyId(kid)) return null

      const now = settings.now()
      const cached = entries.get(kid)
      if (cached && cached.expiresAt > now) return cached.key
      if (cached) entries.delete(kid)

      if (!mayLookUp(now)) return null

      const key = await fetchKey(kid)
      remember(kid, key, now)
      return key
    },
  }
}
