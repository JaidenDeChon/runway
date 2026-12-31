/** A connection's bank accounts and what each is mapped to, read fresh from Plaid. */

import { isUuid } from '../../../../lib/plaid/requests'

export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  const itemId = getRouterParam(event, 'id')
  if (!isUuid(itemId))
    throw createError({ statusCode: 404, message: 'That bank connection was not found.' })
  try {
    return { accounts: await usePlaidService(event).listItemAccounts(user.id, itemId) }
  } catch (thrown) {
    plaidErrorResponse(thrown)
  }
})
