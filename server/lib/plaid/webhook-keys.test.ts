import { describe, expect, it } from 'vitest'
import { webhookSigner } from './testing'
import { createWebhookKeyCache, isPlausibleKeyId, WEBHOOK_KEY_CACHE_DEFAULTS } from './webhook-keys'
import type { PlaidWebhookKey } from './webhook-verification'

const KEY_ID = '6c5516e1-92dc-479e-a8ff-5a51992e0001'
const KEY = webhookSigner(KEY_ID).key
const START = Date.UTC(2026, 11, 30)

function counting(answer: (kid: string) => PlaidWebhookKey | null = () => KEY) {
  const calls: string[] = []
  return {
    calls,
    fetchKey: async (kid: string) => {
      calls.push(kid)
      return answer(kid)
    },
  }
}

function clock() {
  let now = START
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms
    },
  }
}

describe('isPlausibleKeyId', () => {
  it.each([KEY_ID, 'abcdEFGH_1234-5678'])('accepts %s', (kid) => {
    expect(isPlausibleKeyId(kid)).toBe(true)
  })

  it.each(['', 'short', 'has space in it', 'x'.repeat(65), '../../etc/passwd', 'kid;drop'])(
    'refuses %j',
    (kid) => {
      expect(isPlausibleKeyId(kid)).toBe(false)
    },
  )
})

describe('createWebhookKeyCache', () => {
  it('asks Plaid once for a key and serves repeats from memory', async () => {
    const time = clock()
    const cache = createWebhookKeyCache({ now: time.now })
    const plaid = counting()
    expect(await cache.get(KEY_ID, plaid.fetchKey)).toBe(KEY)
    expect(await cache.get(KEY_ID, plaid.fetchKey)).toBe(KEY)
    expect(plaid.calls).toEqual([KEY_ID])
  })

  it('asks again once a key has been kept for its full time', async () => {
    const time = clock()
    const cache = createWebhookKeyCache({ now: time.now })
    const plaid = counting()
    await cache.get(KEY_ID, plaid.fetchKey)
    time.advance(WEBHOOK_KEY_CACHE_DEFAULTS.hitTtlMs)
    await cache.get(KEY_ID, plaid.fetchKey)
    expect(plaid.calls).toEqual([KEY_ID, KEY_ID])
  })

  it('remembers that Plaid has no such key, for a shorter time', async () => {
    const time = clock()
    const cache = createWebhookKeyCache({ now: time.now })
    const plaid = counting(() => null)
    expect(await cache.get(KEY_ID, plaid.fetchKey)).toBeNull()
    expect(await cache.get(KEY_ID, plaid.fetchKey)).toBeNull()
    expect(plaid.calls).toHaveLength(1)
    time.advance(WEBHOOK_KEY_CACHE_DEFAULTS.missTtlMs)
    await cache.get(KEY_ID, plaid.fetchKey)
    expect(plaid.calls).toHaveLength(2)
  })

  it('never asks Plaid about an id that does not look like one of its key ids', async () => {
    const cache = createWebhookKeyCache({ now: clock().now })
    const plaid = counting()
    expect(await cache.get('not a key id', plaid.fetchKey)).toBeNull()
    expect(plaid.calls).toEqual([])
  })

  it('caps how many new ids are looked up per window, then allows more in the next', async () => {
    const time = clock()
    const cache = createWebhookKeyCache({ now: time.now })
    const plaid = counting(() => null)
    const limit = WEBHOOK_KEY_CACHE_DEFAULTS.maxLookupsPerWindow
    const ids = Array.from({ length: limit + 3 }, (_, index) => `random-key-id-${index}`)

    for (const kid of ids) await cache.get(kid, plaid.fetchKey)
    expect(plaid.calls).toHaveLength(limit)

    time.advance(WEBHOOK_KEY_CACHE_DEFAULTS.windowMs)
    await cache.get('one-more-key-id', plaid.fetchKey)
    expect(plaid.calls).toHaveLength(limit + 1)
  })

  it('keeps a bounded number of ids, dropping the oldest first', async () => {
    const time = clock()
    const maxEntries = 3
    const cache = createWebhookKeyCache({ now: time.now, maxEntries, maxLookupsPerWindow: 100 })
    const plaid = counting()
    const ids = ['key-id-aaaa', 'key-id-bbbb', 'key-id-cccc', 'key-id-dddd']
    for (const kid of ids) await cache.get(kid, plaid.fetchKey)

    // The newest three are still cached; the first was dropped and costs a lookup again.
    for (const kid of ids.slice(1)) await cache.get(kid, plaid.fetchKey)
    expect(plaid.calls).toHaveLength(ids.length)
    await cache.get('key-id-aaaa', plaid.fetchKey)
    expect(plaid.calls).toHaveLength(ids.length + 1)
  })
})
