/**
 * Deciding what a Plaid error or webhook means for an Item. ADR 0004: linked
 * accounts leave the stale-balance warning and get a *needs reconnect* state
 * from Item errors instead.
 *
 * "Needs reconnect" is the owner's job: it is repaired in Link's update mode.
 * Anything Plaid expects to clear on its own (an institution that is down, a
 * product still preparing, a rate limit) leaves the Item as it was and is
 * simply tried again tomorrow. Marking those as broken would ask the owner to
 * repair something that is not theirs to repair.
 */

/** The parts of Plaid's error object this module reads. */
export interface PlaidErrorLike {
  readonly error_type?: string | null
  readonly error_code?: string | null
}

/** `ITEM_ERROR` codes that clear by themselves. */
const TRANSIENT_ITEM_ERRORS = new Set(['PRODUCT_NOT_READY', 'ITEM_PRODUCT_NOT_READY'])

/** The Item-level error code to record, or `null` when the error does not need the owner. */
export function reconnectCodeFor(error: PlaidErrorLike | null | undefined): string | null {
  if (error?.error_type !== 'ITEM_ERROR') return null
  const code = error.error_code ?? 'ITEM_ERROR'
  return TRANSIENT_ITEM_ERRORS.has(code) ? null : code
}

/**
 * Pulls Plaid's error out of whatever the SDK threw. The SDK's `PlaidError`
 * carries Plaid's response at `body`. Only the type and code are kept: the
 * rest can echo request details, and the error's own `message` prints the
 * whole body, so it is never logged.
 */
export function plaidErrorOf(thrown: unknown): PlaidErrorLike | null {
  if (thrown === null || typeof thrown !== 'object') return null
  const body = (thrown as { body?: unknown }).body
  if (body === null || typeof body !== 'object') return null
  const { error_type, error_code } = body as Record<string, unknown>
  if (typeof error_type !== 'string' && typeof error_code !== 'string') return null
  return {
    error_type: typeof error_type === 'string' ? error_type : null,
    error_code: typeof error_code === 'string' ? error_code : null,
  }
}

export type WebhookAction =
  | { readonly kind: 'sync'; readonly plaidItemId: string }
  | { readonly kind: 'needs-reconnect'; readonly plaidItemId: string; readonly code: string }
  | { readonly kind: 'repaired'; readonly plaidItemId: string }
  | { readonly kind: 'ignore' }

/**
 * What to do with a verified webhook body. Only identifiers and codes are
 * read; nothing else in the body is trusted to mean anything.
 */
export function webhookActionFor(body: unknown): WebhookAction {
  if (body === null || typeof body !== 'object') return { kind: 'ignore' }
  const { webhook_type, webhook_code, item_id, error } = body as Record<string, unknown>
  if (typeof item_id !== 'string' || item_id.length === 0) return { kind: 'ignore' }

  if (webhook_type === 'TRANSACTIONS') {
    return webhook_code === 'SYNC_UPDATES_AVAILABLE' || webhook_code === 'DEFAULT_UPDATE'
      ? { kind: 'sync', plaidItemId: item_id }
      : { kind: 'ignore' }
  }

  if (webhook_type !== 'ITEM') return { kind: 'ignore' }

  switch (webhook_code) {
    case 'ERROR': {
      const code = reconnectCodeFor(error as PlaidErrorLike | null)
      return code ? { kind: 'needs-reconnect', plaidItemId: item_id, code } : { kind: 'ignore' }
    }
    case 'PENDING_EXPIRATION':
    case 'PENDING_DISCONNECT':
    case 'USER_PERMISSION_REVOKED':
    case 'USER_ACCOUNT_REVOKED':
      return { kind: 'needs-reconnect', plaidItemId: item_id, code: webhook_code }
    case 'LOGIN_REPAIRED':
      return { kind: 'repaired', plaidItemId: item_id }
    default:
      return { kind: 'ignore' }
  }
}
