/**
 * The body of Plaid's `/link/token/create`, built in one place so the rules
 * that cannot be undone later are written down once, under test.
 *
 * **Two years of transactions, from the first link.** An Item's history depth
 * is fixed when it is linked. Phase 2 stores transactions; if phase 1 linked
 * without `days_requested: 730`, every bank would need linking again, and on
 * the Trial plan each re-link spends one of ten slots that never come back.
 *
 * **Update mode repairs, it does not replace.** Reconnecting a broken Item
 * passes its access token and no products, so Plaid repairs the same Item
 * rather than creating a new one (ADR 0004 rule 2).
 */

export const TRANSACTIONS_DAYS_REQUESTED = 730
export const LINK_CLIENT_NAME = 'Runway'

export interface LinkTokenRequest {
  readonly client_name: string
  readonly language: 'en'
  readonly country_codes: readonly ['US']
  readonly user: { readonly client_user_id: string }
  readonly products?: readonly ['transactions']
  readonly transactions?: { readonly days_requested: number }
  readonly access_token?: string
  readonly webhook?: string
}

export interface LinkTokenOptions {
  /** The caller's Supabase user id, from `requireUser`. Plaid's stable id for this person. */
  readonly userId: string
  readonly webhookUrl: string | null
  /** Present for update mode: the existing Item's decrypted access token. */
  readonly accessToken?: string
}

export function linkTokenRequest(options: LinkTokenOptions): LinkTokenRequest {
  const base = {
    client_name: LINK_CLIENT_NAME,
    language: 'en' as const,
    // US only: Runway has no currency field, and only USD accounts can link.
    country_codes: ['US'] as const,
    user: { client_user_id: options.userId },
    ...(options.webhookUrl ? { webhook: options.webhookUrl } : {}),
  }

  if (options.accessToken !== undefined) {
    return { ...base, access_token: options.accessToken }
  }

  return {
    ...base,
    products: ['transactions'] as const,
    transactions: { days_requested: TRANSACTIONS_DAYS_REQUESTED },
  }
}
