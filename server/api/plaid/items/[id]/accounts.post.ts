/**
 * Applies the owner's mapping for a connection's accounts: adopt an existing
 * Runway account, create a new one, or skip. Every choice is checked before
 * any is applied, so a refused choice changes nothing.
 */

import { isUuid, parseAccountChoices } from '../../../../lib/plaid/requests'

export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  const itemId = getRouterParam(event, 'id')
  if (!isUuid(itemId))
    throw createError({ statusCode: 404, message: 'That bank connection was not found.' })
  const parsed = parseAccountChoices(await readBody(event).catch(() => undefined))
  if (!parsed.ok) throw createError({ statusCode: 400, message: parsed.message })
  try {
    const service = usePlaidService(event)
    await service.applyChoices(user.id, itemId, parsed.value)
    return { accounts: await service.listItemAccounts(user.id, itemId) }
  } catch (thrown) {
    plaidErrorResponse(thrown)
  }
})
