/**
 * Verifying that a webhook really came from Plaid, before anything in it is
 * read. ADR 0004, "Sync and custody"; Plaid's "Webhook verification" docs.
 *
 * Plaid signs every webhook with a JWT in the `Plaid-Verification` header:
 *
 *   header   { alg: 'ES256', kid, typ: 'JWT' }
 *   payload  { iat, request_body_sha256 }
 *
 * The public key for `kid` comes from `/webhook_verification_key/get`. A
 * request is accepted only when all of these hold, checked in this order so
 * the cheap refusals come first:
 *
 *   1. the header is a three-part JWT whose `alg` is exactly ES256 (never
 *      `none`, never HS256 with the public key as a secret);
 *   2. Plaid returns a key for its `kid`, and that key has not expired;
 *   3. the signature verifies under that key;
 *   4. it was issued no more than five minutes ago, and not in the future;
 *   5. the SHA-256 of the raw body matches `request_body_sha256`.
 *
 * The body is never parsed until this returns `ok`. Nothing here logs.
 */

import { createHash, createPublicKey, timingSafeEqual, verify } from 'node:crypto'

/** Plaid's verification key, as `/webhook_verification_key/get` returns it. */
export interface PlaidWebhookKey {
  readonly alg: string
  readonly crv: string
  readonly kid: string
  readonly kty: string
  readonly x: string
  readonly y: string
  readonly expired_at?: number | null
}

export type WebhookVerification =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: WebhookRejection }

export type WebhookRejection =
  | 'missing-signature'
  | 'malformed-signature'
  | 'unsupported-algorithm'
  | 'unknown-key'
  | 'expired-key'
  | 'bad-signature'
  | 'stale'
  | 'body-mismatch'

export interface VerifyWebhookInput {
  /** The raw request body, exactly as received. */
  readonly body: string
  /** The `Plaid-Verification` header. */
  readonly signature: string | null | undefined
  /** Milliseconds since the epoch. A parameter, so a test can hold the clock still. */
  readonly now: number
  /** Looks up Plaid's key for a `kid`; `null` when Plaid has none. */
  readonly getKey: (kid: string) => Promise<PlaidWebhookKey | null>
}

export const MAX_WEBHOOK_AGE_SECONDS = 5 * 60
/** Allowance for a clock slightly ahead of ours. */
const FUTURE_SKEW_SECONDS = 30

function decodeJsonPart(part: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8')
  const right = Buffer.from(b, 'utf8')
  return left.length === right.length && timingSafeEqual(left, right)
}

const reject = (reason: WebhookRejection): WebhookVerification => ({ ok: false, reason })

export async function verifyPlaidWebhook(input: VerifyWebhookInput): Promise<WebhookVerification> {
  const token = input.signature?.trim()
  if (!token) return reject('missing-signature')

  const parts = token.split('.')
  if (parts.length !== 3) return reject('malformed-signature')
  const [headerPart = '', payloadPart = '', signaturePart = ''] = parts

  const header = decodeJsonPart(headerPart)
  if (!header) return reject('malformed-signature')
  if (header.alg !== 'ES256') return reject('unsupported-algorithm')
  if (typeof header.kid !== 'string' || header.kid.length === 0) {
    return reject('malformed-signature')
  }

  const key = await input.getKey(header.kid)
  if (!key) return reject('unknown-key')
  if (key.expired_at != null) return reject('expired-key')

  let signatureValid = false
  try {
    const publicKey = createPublicKey({
      key: { kty: key.kty, crv: key.crv, x: key.x, y: key.y },
      format: 'jwk',
    })
    signatureValid = verify(
      'sha256',
      Buffer.from(`${headerPart}.${payloadPart}`, 'utf8'),
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signaturePart, 'base64url'),
    )
  } catch {
    signatureValid = false
  }
  if (!signatureValid) return reject('bad-signature')

  const payload = decodeJsonPart(payloadPart)
  if (!payload) return reject('malformed-signature')

  const issuedAt = payload.iat
  const nowSeconds = Math.floor(input.now / 1000)
  if (typeof issuedAt !== 'number' || !Number.isFinite(issuedAt)) return reject('stale')
  if (nowSeconds - issuedAt > MAX_WEBHOOK_AGE_SECONDS) return reject('stale')
  if (issuedAt - nowSeconds > FUTURE_SKEW_SECONDS) return reject('stale')

  const claimed = payload.request_body_sha256
  if (typeof claimed !== 'string') return reject('body-mismatch')
  const actual = createHash('sha256').update(input.body, 'utf8').digest('hex')
  if (!sameText(actual, claimed.toLowerCase())) return reject('body-mismatch')

  return { ok: true }
}
