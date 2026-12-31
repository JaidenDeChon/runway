/**
 * The one file that touches Plaid's SDK. Server-only: nothing under `app/`
 * imports it, and its credentials come from server-only runtime config.
 *
 * Only the calls `PlaidPort` names exist here. In particular there is no
 * `/accounts/balance/get`: it asks the bank live and is billed in production,
 * where `/accounts/get` is free and returns the balances Plaid already has
 * (ADR 0004, "The Trial plan").
 */

import { PlaidClient, PlaidEnvironment } from 'plaid'
import type { PlaidConfig } from './config'
import type { PlaidPort } from './ports'

const BASE_URLS = {
  sandbox: PlaidEnvironment.Sandbox,
  production: PlaidEnvironment.Production,
} as const

export function createPlaidPort(config: PlaidConfig): PlaidPort {
  const client = new PlaidClient({
    environment: BASE_URLS[config.environment],
    clientId: config.clientId,
    secret: config.secret,
    // The SDK's default, stated: a logged request would carry an access token.
    logging: { silent: true },
  })

  return {
    async createLinkToken(request) {
      const { products, country_codes, ...rest } = request
      const response = await client.link.createToken({
        ...rest,
        country_codes: [...country_codes],
        ...(products ? { products: [...products] } : {}),
      })
      return { linkToken: response.link_token, expiration: response.expiration }
    },

    async exchangePublicToken(publicToken) {
      const response = await client.item.exchangePublicToken({ public_token: publicToken })
      return { accessToken: response.access_token, plaidItemId: response.item_id }
    },

    async getItemInstitution(accessToken) {
      const response = await client.item.get({ access_token: accessToken })
      return response.item.institution_id ?? null
    },

    async getInstitutionName(institutionId) {
      const response = await client.institutions.getById({
        institution_id: institutionId,
        country_codes: ['US'],
      })
      return response.institution.name
    },

    async getAccounts(accessToken) {
      const response = await client.accounts.get({ access_token: accessToken })
      return response.accounts
    },

    async removeItem(accessToken) {
      await client.item.remove({ access_token: accessToken })
    },

    async getWebhookKey(kid) {
      try {
        const response = await client.webhook.getVerificationKey({ key_id: kid })
        return response.key
      } catch {
        // An unknown kid is Plaid answering "no such key". Either way the
        // webhook is unverifiable and is rejected.
        return null
      }
    },
  }
}
