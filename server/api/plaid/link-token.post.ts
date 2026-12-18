/**
 * Creates a Plaid Link token: a new connection, or update mode for an
 * existing one when the body names its `itemId`.
 *
 * The production allowlist is checked inside the service, before Plaid is
 * asked for anything. The Plaid user id is the session's user id.
 */

import { parseLinkTokenBody } from '../../lib/plaid/requests'

export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  const parsed = parseLinkTokenBody(await readBody(event).catch(() => undefined))
  if (!parsed.ok) throw createError({ statusCode: 400, message: parsed.message })
  try {
    return await usePlaidService(event).createLinkToken(user.id, parsed.value.itemId)
  } catch (thrown) {
    plaidErrorResponse(thrown)
  }
})
