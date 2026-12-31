/**
 * Plaid access tokens, encrypted at rest. ADR 0004, "Sync and custody".
 *
 * AES-256-GCM under `NUXT_PLAID_TOKEN_KEY`, a fresh 12-byte IV for every
 * encryption, and the Item's own row id as additional authenticated data. The
 * AAD is what stops a ciphertext being copied onto a different Item row: it
 * still decrypts only under the id it was written for, so a swapped row fails
 * closed instead of syncing someone else's bank into the wrong place.
 *
 * Stored text: `v1.<iv>.<tag>.<ciphertext>`, each part base64url. The version
 * prefix leaves room to rotate the scheme without guessing at old rows.
 *
 * Errors never include the token, the key or the ciphertext.
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

const VERSION = 'v1'
const ALGORITHM = 'aes-256-gcm'
const IV_BYTES = 12
const TAG_BYTES = 16
const KEY_BYTES = 32

export class TokenCryptoError extends Error {
  constructor(problem: string) {
    super(`Could not read a stored Plaid token: ${problem}.`)
    this.name = 'TokenCryptoError'
  }
}

function assertKey(key: Buffer): void {
  if (key.length !== KEY_BYTES) throw new TokenCryptoError('the key is not 32 bytes')
}

export function encryptAccessToken(token: string, key: Buffer, itemRowId: string): string {
  assertKey(key)
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES })
  cipher.setAAD(Buffer.from(itemRowId, 'utf8'))
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return [VERSION, iv, tag, ciphertext]
    .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
    .join('.')
}

export function decryptAccessToken(stored: string, key: Buffer, itemRowId: string): string {
  assertKey(key)
  const parts = stored.split('.')
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new TokenCryptoError('unrecognized format')
  }
  const [, ivText = '', tagText = '', ciphertextText = ''] = parts
  const iv = Buffer.from(ivText, 'base64url')
  const tag = Buffer.from(tagText, 'base64url')
  const ciphertext = Buffer.from(ciphertextText, 'base64url')
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES || ciphertext.length === 0) {
    throw new TokenCryptoError('unrecognized format')
  }

  try {
    const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES })
    decipher.setAAD(Buffer.from(itemRowId, 'utf8'))
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
  } catch {
    // Wrong key, wrong item, or a tampered row. All three mean the same thing
    // to the caller, and which one it was is not worth an oracle.
    throw new TokenCryptoError('it does not authenticate under this key and item')
  }
}
