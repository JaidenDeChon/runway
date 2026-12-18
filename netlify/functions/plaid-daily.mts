/**
 * Netlify scheduled function: asks the app for the daily Plaid reading.
 *
 * Netlify runs scheduled functions on the published production deploy only,
 * never on deploy previews, which matches ADR 0004's environments table. The
 * work itself is `server/api/plaid/daily.post.ts`; this only rings the bell,
 * with the shared secret both sides read from `NUXT_PLAID_CRON_SECRET`.
 *
 * Runs at 11:00 UTC, which is early morning across US time zones. Each user's
 * reading is dated by their own home time zone, not by this clock.
 */

export default async (): Promise<Response> => {
  const site = process.env.URL
  const secret = process.env.NUXT_PLAID_CRON_SECRET?.trim()
  if (!site || !secret) {
    console.error('plaid daily: URL or NUXT_PLAID_CRON_SECRET is not set; nothing ran')
    return new Response(null, { status: 500 })
  }

  const response = await fetch(new URL('/api/plaid/daily', site), {
    method: 'POST',
    headers: { authorization: `Bearer ${secret}` },
  })
  // The body is counts only (synced, failed, needs reconnect).
  console.info('plaid daily', { status: response.status, counts: await response.text() })
  return new Response(null, { status: response.ok ? 200 : 502 })
}

// Netlify reads this export; no package is needed for it.
export const config = { schedule: '0 11 * * *' }
