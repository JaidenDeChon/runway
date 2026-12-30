/**
 * Wires Plaid's service to a request: configuration, the SDK, the repository.
 *
 * Every Plaid route goes through `usePlaidService(event)`. When Plaid is not
 * configured (deploy previews, a laptop without sandbox keys) it answers a
 * plain 503 and logs which variables are missing, and nothing else in the app
 * changes: manual balances do not depend on any of this. The variable names
 * stay in the server log: a signed-in visitor has no use for them.
 *
 * Errors leave through `plaidErrorResponse`, which passes on the service's own
 * plain-language messages and turns everything else into a generic 500 after
 * logging only its name. An SDK error carries the request it failed on.
 */

import { type H3Event, isError } from 'h3'
import { readPlaidConfig } from '../lib/plaid/config'
import { createPlaidPort } from '../lib/plaid/plaid-api'
import { plaidRepositoryFor } from '../lib/plaid/repository'
import { createPlaidService, type PlaidService, PlaidServiceError } from '../lib/plaid/service'
import { createWebhookKeyCache } from '../lib/plaid/webhook-keys'

/**
 * One cache for the server's lifetime, not one per request: that is what stops
 * an unverified webhook from costing a Plaid call each.
 */
const webhookKeys = createWebhookKeyCache({ now: () => Date.now() })

function logPlaid(message: string, details: Record<string, string | number | null>): void {
  console.info(message, details)
}

export function usePlaidService(event: H3Event): PlaidService {
  const runtime = useRuntimeConfig(event)
  const result = readPlaidConfig(runtime.plaid)
  if (result.status === 'unavailable') {
    console.info('plaid is not configured', { missing: result.missing.join(', ') })
    throw createError({
      statusCode: 503,
      statusMessage: 'Bank linking is not set up',
      message: 'Bank linking is not available here.',
    })
  }

  return createPlaidService({
    config: result.config,
    plaid: createPlaidPort(result.config),
    repo: plaidRepositoryFor(runtime),
    now: () => Date.now(),
    webhookKeys,
    log: logPlaid,
  })
}

/** Rethrows anything a Plaid route caught as an h3 error that is safe to send. */
export function plaidErrorResponse(thrown: unknown): never {
  if (thrown instanceof PlaidServiceError) {
    throw createError({ statusCode: thrown.statusCode, message: thrown.message })
  }
  // Already an h3 error (a 401 from requireUser, the 503 above). Checked by
  // type, not by shape: an SDK error also carries a `statusCode`.
  if (isError(thrown)) throw thrown
  console.error('plaid route failed', {
    error: thrown instanceof Error ? thrown.name : 'unknown',
  })
  throw createError({ statusCode: 500, message: 'Something went wrong talking to your bank.' })
}
