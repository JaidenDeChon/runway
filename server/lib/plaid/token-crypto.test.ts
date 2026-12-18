import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { decryptAccessToken, encryptAccessToken, TokenCryptoError } from './token-crypto'

const KEY = randomBytes(32)
const ITEM = '6f1c1e2a-1d3b-4c5d-8e9f-0a1b2c3d4e5f'
const OTHER_ITEM = '7a2d2f3b-2e4c-4d6e-9f0a-1b2c3d4e5f60'
const TOKEN = 'access-sandbox-de3ce8ef-33f8-452c-a685-8671031fc0f6'

describe('access token encryption', () => {
  it('round-trips, and the stored text does not contain the token', () => {
    const stored = encryptAccessToken(TOKEN, KEY, ITEM)
    expect(stored).not.toContain('access-sandbox')
    expect(stored.startsWith('v1.')).toBe(true)
    expect(decryptAccessToken(stored, KEY, ITEM)).toBe(TOKEN)
  })

  it('uses a fresh IV every time', () => {
    expect(encryptAccessToken(TOKEN, KEY, ITEM)).not.toBe(encryptAccessToken(TOKEN, KEY, ITEM))
  })

  it('refuses the wrong key', () => {
    const stored = encryptAccessToken(TOKEN, KEY, ITEM)
    expect(() => decryptAccessToken(stored, randomBytes(32), ITEM)).toThrow(TokenCryptoError)
  })

  it('refuses a ciphertext moved onto another Item row', () => {
    const stored = encryptAccessToken(TOKEN, KEY, ITEM)
    expect(() => decryptAccessToken(stored, KEY, OTHER_ITEM)).toThrow(TokenCryptoError)
  })

  it('refuses a tampered ciphertext', () => {
    const [version, iv, tag, body = ''] = encryptAccessToken(TOKEN, KEY, ITEM).split('.')
    const flipped = Buffer.from(body, 'base64url')
    flipped[0] = (flipped[0] ?? 0) ^ 1
    const tampered = [version, iv, tag, flipped.toString('base64url')].join('.')
    expect(() => decryptAccessToken(tampered, KEY, ITEM)).toThrow(TokenCryptoError)
  })

  it.each(['', 'plain-token', 'v2.a.b.c', 'v1.a.b'])('refuses the unrecognized %j', (stored) => {
    expect(() => decryptAccessToken(stored, KEY, ITEM)).toThrow(TokenCryptoError)
  })

  it('refuses a key that is not 32 bytes', () => {
    expect(() => encryptAccessToken(TOKEN, randomBytes(16), ITEM)).toThrow(TokenCryptoError)
  })

  it('never puts the token or key in an error', () => {
    const stored = encryptAccessToken(TOKEN, KEY, ITEM)
    try {
      decryptAccessToken(stored, KEY, OTHER_ITEM)
    } catch (error) {
      expect(String(error)).not.toContain(TOKEN)
      expect(String(error)).not.toContain(KEY.toString('base64'))
    }
  })
})
