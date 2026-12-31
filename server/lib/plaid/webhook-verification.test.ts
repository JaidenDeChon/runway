import { describe, expect, it } from 'vitest'
import { webhookSigner } from './testing'
import {
  MAX_WEBHOOK_AGE_SECONDS,
  type PlaidWebhookKey,
  verifyPlaidWebhook,
} from './webhook-verification'

const NOW = Date.parse('2026-12-18T05:00:00Z')
const NOW_SECONDS = Math.floor(NOW / 1000)
const BODY =
  '{"webhook_type":"TRANSACTIONS","webhook_code":"SYNC_UPDATES_AVAILABLE","item_id":"item-1"}'
const signer = webhookSigner('kid-1')

function verify(
  signature: string | null,
  options: { body?: string; key?: PlaidWebhookKey | null } = {},
) {
  const key = options.key === undefined ? signer.key : options.key
  return verifyPlaidWebhook({
    body: options.body ?? BODY,
    signature,
    now: NOW,
    getKey: async (kid) => (key && kid === key.kid ? key : null),
  })
}

describe('verifyPlaidWebhook', () => {
  it('accepts a fresh, correctly signed body', async () => {
    expect(await verify(signer.sign(BODY, NOW_SECONDS))).toEqual({ ok: true })
  })

  it('accepts one right at the age limit', async () => {
    expect(await verify(signer.sign(BODY, NOW_SECONDS - MAX_WEBHOOK_AGE_SECONDS))).toEqual({
      ok: true,
    })
  })

  it.each([
    ['missing-signature', null],
    ['missing-signature', '  '],
    ['malformed-signature', 'not-a-jwt'],
    ['malformed-signature', 'a.b.c'],
  ])('rejects as %s: %j', async (reason, signature) => {
    expect(await verify(signature)).toEqual({ ok: false, reason })
  })

  it('rejects anything but ES256, including none', async () => {
    for (const alg of ['none', 'HS256', 'RS256']) {
      expect(await verify(signer.sign(BODY, NOW_SECONDS, { header: { alg } }))).toEqual({
        ok: false,
        reason: 'unsupported-algorithm',
      })
    }
  })

  it('rejects a key Plaid does not know, or has expired', async () => {
    expect(await verify(signer.sign(BODY, NOW_SECONDS), { key: null })).toEqual({
      ok: false,
      reason: 'unknown-key',
    })
    expect(
      await verify(signer.sign(BODY, NOW_SECONDS), {
        key: { ...signer.key, expired_at: NOW_SECONDS },
      }),
    ).toEqual({ ok: false, reason: 'expired-key' })
  })

  it('rejects a signature from another key', async () => {
    const impostor = webhookSigner('kid-1')
    expect(await verify(impostor.sign(BODY, NOW_SECONDS))).toEqual({
      ok: false,
      reason: 'bad-signature',
    })
  })

  it('rejects an old or far-future token', async () => {
    expect(await verify(signer.sign(BODY, NOW_SECONDS - MAX_WEBHOOK_AGE_SECONDS - 1))).toEqual({
      ok: false,
      reason: 'stale',
    })
    expect(await verify(signer.sign(BODY, NOW_SECONDS + 120))).toEqual({
      ok: false,
      reason: 'stale',
    })
  })

  it('rejects a body that is not the one signed, by even one byte', async () => {
    const signature = signer.sign(BODY, NOW_SECONDS)
    expect(await verify(signature, { body: `${BODY} ` })).toEqual({
      ok: false,
      reason: 'body-mismatch',
    })
  })

  it('rejects a payload that names a different hash', async () => {
    const signature = signer.sign(BODY, NOW_SECONDS, { bodyHash: '0'.repeat(64) })
    expect(await verify(signature)).toEqual({ ok: false, reason: 'body-mismatch' })
  })
})
