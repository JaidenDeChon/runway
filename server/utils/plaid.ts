/**
 * Wires Plaid's service to a request: configuration, the SDK, the repository.
 *
 * Every Plaid route goes through `usePlaidService(event)`. When Plaid is not
 * configured (deploy previews, a laptop without sandbox keys) it answers 503
 * naming the variables to set, and nothing else in the app changes: manual
 * balances do not depend on any of this.
 *
 * Errors leave through `plaidErrorResponse`, which passes on the service's own
 * plain-language messages and turns everything else into a generic 500 after
 * logging only its name. An SDK error carries the request it failed on.
 */

import type { H3Event } from 'h3'
import { readPlaidConfig } from '../lib/plaid/config'
import { createPlaidPort } from '../lib/plaid/plaid-api'
import { plaidRepositoryFor } from '../lib/plaid/repository'
import { createPlaidService, type PlaidService, PlaidServiceError } from '../lib/plaid/service'

function logPlaid(message: string, details: Record<string, string | number | null>): void {
  console.info(message, details)
}

export function usePlaidService(event: H3Event): PlaidService {
  const runtime = useRuntimeConfig(event)
  const result = readPlaidConfig(runtime.plaid)
  if (result.status === 'unavailable') {
    throw createError({
      statusCode: 503,
      statusMessage: 'Bank linking is not set up',
      message: `Bank linking is off on this server. Missing: ${result.missing.join(', ')}.`,
    })
  }

  return createPlaidService({
    config: result.config,
    plaid: createPlaidPort(result.config),
    repo: plaidRepositoryFor(runtime),
    now: () => Date.now(),
    log: logPlaid,
  })
}

/** Rethrows anything a Plaid route caught as an h3 error that is safe to send. */
export function plaidErrorResponse(thrown: unknown): never {
  if (thrown instanceof PlaidServiceError) {
    throw createError({ statusCode: thrown.statusCode, message: thrown.message })
  }
  // Already an h3 error (a 401 from requireUser, the 503 above).
  if (thrown !== null && typeof thrown === 'object' && 'statusCode' in thrown) throw thrown
  console.error('plaid route failed', {
    error: thrown instanceof Error ? thrown.name : 'unknown',
  })
  throw createError({ statusCode: 500, message: 'Something went wrong talking to your bank.' })
}
