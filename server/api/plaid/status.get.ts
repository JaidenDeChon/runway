/**
 * Whether bank linking is available to the caller, and their connections.
 *
 * Unlike the other Plaid routes this one does not 503 when Plaid is not
 * configured: "not available here" is an answer the connect button needs
 * (deploy previews have no Plaid variables at all, ADR 0004 "Environments").
 */

import { readPlaidConfig } from '../../lib/plaid/config'

export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  if (readPlaidConfig(useRuntimeConfig(event).plaid).status === 'unavailable') {
    return { available: false as const }
  }
  try {
    return { available: true as const, ...(await usePlaidService(event).status(user.id)) }
  } catch (thrown) {
    plaidErrorResponse(thrown)
  }
})
