import { describe, expect, it } from 'vitest'
import { plaidErrorOf, reconnectCodeFor, webhookActionFor } from './item-errors'
import { plaidSdkError } from './testing'

describe('reconnectCodeFor', () => {
  it.each([
    [{ error_type: 'ITEM_ERROR', error_code: 'ITEM_LOGIN_REQUIRED' }, 'ITEM_LOGIN_REQUIRED'],
    [{ error_type: 'ITEM_ERROR', error_code: 'ITEM_LOCKED' }, 'ITEM_LOCKED'],
    [{ error_type: 'ITEM_ERROR', error_code: null }, 'ITEM_ERROR'],
    [{ error_type: 'ITEM_ERROR', error_code: 'PRODUCT_NOT_READY' }, null],
    [{ error_type: 'INSTITUTION_ERROR', error_code: 'INSTITUTION_DOWN' }, null],
    [{ error_type: 'RATE_LIMIT_EXCEEDED', error_code: 'RATE_LIMIT' }, null],
    [null, null],
  ])('%j → %s', (error, code) => {
    expect(reconnectCodeFor(error)).toBe(code)
  })
})

describe('plaidErrorOf', () => {
  it('reads only the type and code from what the SDK throws', () => {
    const thrown = plaidSdkError('ITEM_ERROR', 'ITEM_LOGIN_REQUIRED')
    Object.assign((thrown as unknown as { body: object }).body, {
      display_message: 'secret detail',
      request_id: 'req-1',
    })
    expect(plaidErrorOf(thrown)).toEqual({
      error_type: 'ITEM_ERROR',
      error_code: 'ITEM_LOGIN_REQUIRED',
    })
  })

  it('is null for anything else', () => {
    expect(plaidErrorOf(new Error('network'))).toBeNull()
    expect(plaidErrorOf('x')).toBeNull()
    expect(plaidErrorOf(null)).toBeNull()
  })
})

describe('webhookActionFor', () => {
  const item = { item_id: 'item-1' }

  it.each([
    [
      { webhook_type: 'TRANSACTIONS', webhook_code: 'SYNC_UPDATES_AVAILABLE', ...item },
      { kind: 'sync', plaidItemId: 'item-1' },
    ],
    [
      { webhook_type: 'TRANSACTIONS', webhook_code: 'DEFAULT_UPDATE', ...item },
      { kind: 'sync', plaidItemId: 'item-1' },
    ],
    [
      {
        webhook_type: 'ITEM',
        webhook_code: 'ERROR',
        error: { error_type: 'ITEM_ERROR', error_code: 'ITEM_LOGIN_REQUIRED' },
        ...item,
      },
      { kind: 'needs-reconnect', plaidItemId: 'item-1', code: 'ITEM_LOGIN_REQUIRED' },
    ],
    [
      { webhook_type: 'ITEM', webhook_code: 'PENDING_EXPIRATION', ...item },
      { kind: 'needs-reconnect', plaidItemId: 'item-1', code: 'PENDING_EXPIRATION' },
    ],
    [
      { webhook_type: 'ITEM', webhook_code: 'USER_PERMISSION_REVOKED', ...item },
      { kind: 'needs-reconnect', plaidItemId: 'item-1', code: 'USER_PERMISSION_REVOKED' },
    ],
    [
      { webhook_type: 'ITEM', webhook_code: 'LOGIN_REPAIRED', ...item },
      { kind: 'repaired', plaidItemId: 'item-1' },
    ],
    [
      { webhook_type: 'ITEM', webhook_code: 'WEBHOOK_UPDATE_ACKNOWLEDGED', ...item },
      { kind: 'ignore' },
    ],
    [
      {
        webhook_type: 'ITEM',
        webhook_code: 'ERROR',
        error: { error_type: 'ITEM_ERROR', error_code: 'PRODUCT_NOT_READY' },
        ...item,
      },
      { kind: 'ignore' },
    ],
    [{ webhook_type: 'AUTH', webhook_code: 'AUTOMATICALLY_VERIFIED', ...item }, { kind: 'ignore' }],
    [{ webhook_type: 'TRANSACTIONS', webhook_code: 'SYNC_UPDATES_AVAILABLE' }, { kind: 'ignore' }],
    [null, { kind: 'ignore' }],
  ])('%j', (body, action) => {
    expect(webhookActionFor(body)).toEqual(action)
  })
})
