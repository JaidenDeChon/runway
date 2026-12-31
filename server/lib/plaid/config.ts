/**
 * Plaid's server-only configuration, read once and checked once.
 *
 * `nuxt.config.ts` declares `runtimeConfig.plaid` with empty-string defaults so
 * nothing is baked into the build; Nitro fills it from the `NUXT_PLAID_*`
 * variables in `.env.example` at runtime. This module turns that loose bag of
 * strings into either a usable configuration or a reason Plaid is off.
 *
 * "Off" is a real state, not an error. Netlify deploy previews get no Plaid
 * variables at all (ADR 0004, "Environments"), and the connect button there
 * shows as unavailable rather than failing.
 *
 * Nothing here ever interpolates a value into a message. The names of the
 * variables are enough to fix any problem, and a habit of printing secrets is
 * not one to start in the module every Plaid route calls.
 */

export type PlaidEnvironment = 'sandbox' | 'production'

export interface PlaidConfig {
  readonly environment: PlaidEnvironment
  readonly clientId: string
  readonly secret: string
  /** 32 bytes for AES-256-GCM. Decoded from base64 once, here. */
  readonly tokenKey: Buffer
  /** Where Plaid sends webhooks, or `null` when Plaid cannot reach this deployment. */
  readonly webhookUrl: string | null
  /** Supabase user ids allowed to create a link token in production. */
  readonly allowedUserIds: ReadonlySet<string>
}

export type PlaidConfigResult =
  | { readonly status: 'ready'; readonly config: PlaidConfig }
  | { readonly status: 'unavailable'; readonly missing: readonly string[] }

/** The shape of `runtimeConfig.plaid`. Every field is optional, because the environment decides. */
export interface RawPlaidConfig {
  readonly clientId?: string
  readonly secret?: string
  readonly env?: string
  readonly tokenKey?: string
  readonly webhookUrl?: string
  readonly allowedUserIds?: string
}

const TOKEN_KEY_BYTES = 32

function decodeTokenKey(raw: string): Buffer | null {
  // Strict base64: Buffer.from would quietly drop characters it does not
  // understand and hand back a shorter key.
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) return null
  const key = Buffer.from(raw, 'base64')
  return key.length === TOKEN_KEY_BYTES ? key : null
}

/**
 * Splits the comma-separated allowlist. Whitespace and empty entries are
 * ignored, so a trailing comma does not admit an empty id.
 */
export function parseAllowedUserIds(raw: string | undefined): ReadonlySet<string> {
  return new Set(
    (raw ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter((id) => id.length > 0),
  )
}

/**
 * Narrows runtime config into a usable configuration, or names what is missing.
 *
 * An unknown `NUXT_PLAID_ENV` is reported as missing rather than defaulted:
 * guessing `production` would spend Trial slots, and guessing `sandbox` would
 * quietly put fake banks into a real account.
 */
export function readPlaidConfig(raw: RawPlaidConfig | undefined): PlaidConfigResult {
  const clientId = raw?.clientId?.trim() ?? ''
  const secret = raw?.secret?.trim() ?? ''
  const env = raw?.env?.trim().toLowerCase() ?? ''
  const tokenKeyText = raw?.tokenKey?.trim() ?? ''
  const webhookUrl = raw?.webhookUrl?.trim() ?? ''

  const missing: string[] = []
  if (!clientId) missing.push('NUXT_PLAID_CLIENT_ID')
  if (!secret) missing.push('NUXT_PLAID_SECRET')
  if (env !== 'sandbox' && env !== 'production') missing.push('NUXT_PLAID_ENV')
  const tokenKey = tokenKeyText ? decodeTokenKey(tokenKeyText) : null
  if (!tokenKey) missing.push('NUXT_PLAID_TOKEN_KEY')

  if (missing.length > 0 || !tokenKey) return { status: 'unavailable', missing }

  return {
    status: 'ready',
    config: {
      environment: env as PlaidEnvironment,
      clientId,
      secret,
      tokenKey,
      webhookUrl: webhookUrl || null,
      allowedUserIds: parseAllowedUserIds(raw?.allowedUserIds),
    },
  }
}

/**
 * ADR 0004 rule 3: in production, only an allowlisted user may start a link.
 *
 * Sign-up is open, and every link anyone makes spends one of the owner's ten
 * Trial slots and makes Runway the custodian of a stranger's bank tokens. An
 * empty list admits nobody. Sandbox is not allowlisted: its Items are free and
 * fake.
 */
export function mayLinkBanks(config: PlaidConfig, userId: string): boolean {
  if (config.environment === 'sandbox') return true
  return config.allowedUserIds.has(userId)
}
