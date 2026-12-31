/**
 * Records today's reading for the caller's linked accounts now: the
 * on-demand path the page load and the Refresh button use (ADR 0004). Plaid's
 * cached balances only, so it costs nothing in production.
 */

export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  try {
    return { results: await usePlaidService(event).refresh(user.id) }
  } catch (thrown) {
    plaidErrorResponse(thrown)
  }
})
