/**
 * The daily reading, for every connected bank (ADR 0004: "one reading per
 * linked account per day").
 *
 * Called once a day by the Netlify scheduled function in
 * `netlify/functions/plaid-daily.mts`, which only runs on the published
 * production deploy. Nitro's own scheduled tasks are not supported on
 * Netlify, so the schedule lives there and the work lives here, behind a
 * shared secret: `NUXT_PLAID_CRON_SECRET`, set in Netlify's Production
 * context only. With no secret configured the route does not exist (404),
 * which is the state of every deploy preview and every laptop.
 *
 * Locally, run it by hand with the secret from your `.env`:
 *   curl -X POST -H "Authorization: Bearer $NUXT_PLAID_CRON_SECRET" \
 *     http://localhost:3000/api/plaid/daily
 */

import { createHash, timingSafeEqual } from 'node:crypto'

function sameSecret(given: string, expected: string): boolean {
  // Hashing first makes the comparison length-independent.
  const a = createHash('sha256').update(given).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}

export default defineEventHandler(async (event) => {
  const expected = useRuntimeConfig(event).plaid.cronSecret?.trim() ?? ''
  if (!expected) throw createError({ statusCode: 404 })

  const header = getRequestHeader(event, 'authorization') ?? ''
  const given = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : ''
  if (!given || !sameSecret(given, expected)) {
    throw createError({ statusCode: 401, message: 'Unauthorized' })
  }

  try {
    const counts = await usePlaidService(event).runDaily()
    console.info('plaid daily sync', counts)
    return { counts }
  } catch (thrown) {
    plaidErrorResponse(thrown)
  }
})
