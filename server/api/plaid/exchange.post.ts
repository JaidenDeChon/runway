/**
 * Finishes a new connection from Link's `public_token`, and returns the bank's
 * accounts for the mapping step. Nothing is linked yet: each account starts
 * unmapped until the owner adopts, creates or skips it.
 */

import { parseExchangeBody } from '../../lib/plaid/requests'

export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  const parsed = parseExchangeBody(await readBody(event).catch(() => undefined))
  if (!parsed.ok) throw createError({ statusCode: 400, message: parsed.message })
  try {
    return await usePlaidService(event).exchange(user.id, parsed.value)
  } catch (thrown) {
    plaidErrorResponse(thrown)
  }
})
