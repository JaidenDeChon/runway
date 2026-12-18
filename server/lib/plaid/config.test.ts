import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { mayLinkBanks, parseAllowedUserIds, readPlaidConfig } from './config'

const KEY = randomBytes(32).toString('base64')
const complete = {
  clientId: 'client',
  secret: 'secret',
  env: 'sandbox',
  tokenKey: KEY,
  webhookUrl: 'https://runway.example/api/plaid/webhook',
  allowedUserIds: '',
}

describe('readPlaidConfig', () => {
  it('reads a complete configuration', () => {
    const result = readPlaidConfig(complete)
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return
    expect(result.config.environment).toBe('sandbox')
    expect(result.config.tokenKey).toHaveLength(32)
    expect(result.config.webhookUrl).toBe(complete.webhookUrl)
  })

  it('names everything missing, and nothing it was given', () => {
    expect(readPlaidConfig(undefined)).toEqual({
      status: 'unavailable',
      missing: [
        'NUXT_PLAID_CLIENT_ID',
        'NUXT_PLAID_SECRET',
        'NUXT_PLAID_ENV',
        'NUXT_PLAID_TOKEN_KEY',
      ],
    })
  })

  it.each(['development', 'prod', 'Sandbox '])('does not guess an environment from %j', (env) => {
    const result = readPlaidConfig({ ...complete, env })
    if (env === 'Sandbox ') {
      expect(result.status).toBe('ready')
    } else {
      expect(result).toEqual({ status: 'unavailable', missing: ['NUXT_PLAID_ENV'] })
    }
  })

  it.each([
    randomBytes(16).toString('base64'),
    randomBytes(33).toString('base64'),
    `${KEY.slice(0, -2)}!!`,
    'not base64 at all',
  ])('refuses a token key that is not 32 bytes of strict base64', (tokenKey) => {
    expect(readPlaidConfig({ ...complete, tokenKey })).toEqual({
      status: 'unavailable',
      missing: ['NUXT_PLAID_TOKEN_KEY'],
    })
  })

  it('treats a blank webhook URL as none', () => {
    const result = readPlaidConfig({ ...complete, webhookUrl: '  ' })
    expect(result.status === 'ready' && result.config.webhookUrl).toBeNull()
  })
})

describe('the production allowlist', () => {
  it('ignores whitespace and empty entries', () => {
    expect([...parseAllowedUserIds(' a , ,b,')]).toEqual(['a', 'b'])
    expect(parseAllowedUserIds(undefined).size).toBe(0)
  })

  function configured(env: string, allowedUserIds: string) {
    const result = readPlaidConfig({ ...complete, env, allowedUserIds })
    if (result.status !== 'ready') throw new Error('expected a ready config')
    return result.config
  }

  it('admits only listed users in production, and nobody when empty', () => {
    expect(mayLinkBanks(configured('production', 'owner'), 'owner')).toBe(true)
    expect(mayLinkBanks(configured('production', 'owner'), 'stranger')).toBe(false)
    expect(mayLinkBanks(configured('production', ''), 'owner')).toBe(false)
  })

  it('does not apply in sandbox', () => {
    expect(mayLinkBanks(configured('sandbox', ''), 'anyone')).toBe(true)
  })
})
