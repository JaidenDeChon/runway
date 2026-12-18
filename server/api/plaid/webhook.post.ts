/**
 * Plaid's webhook. Nobody is signed in: the request is trusted only once its
 * `Plaid-Verification` signature checks out against Plaid's key, and the user
 * it acts for is the one on the stored Item row (ADR 0004).
 *
 * Answers 200 to anything verified, including a webhook Runway ignores, so
 * Plaid does not retry it. An unverified request gets a bare 401 with no
 * reason: why it failed is not the sender's business.
 */

export default defineEventHandler(async (event) => {
  const raw = (await readRawBody(event, 'utf8')) ?? ''
  const signature = getRequestHeader(event, 'plaid-verification') ?? null
  try {
    const result = await usePlaidService(event).handleWebhook(raw, signature)
    if (!result.accepted) {
      console.info('plaid webhook rejected', { reason: result.reason })
      throw createError({ statusCode: 401, message: 'Unauthorized' })
    }
    return { ok: true }
  } catch (thrown) {
    plaidErrorResponse(thrown)
  }
})
