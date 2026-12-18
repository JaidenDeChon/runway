/**
 * Stops syncing one Runway account. It keeps its history and becomes manual
 * from today. When it was the last linked account on its connection, the
 * Item is removed at Plaid and its token deleted.
 */

import { isUuid } from '../../../../lib/plaid/requests'

export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  const accountId = getRouterParam(event, 'id')
  if (!isUuid(accountId))
    throw createError({ statusCode: 404, message: 'That account is not linked to a bank.' })
  try {
    return await usePlaidService(event).stopSyncing(user.id, accountId)
  } catch (thrown) {
    plaidErrorResponse(thrown)
  }
})
