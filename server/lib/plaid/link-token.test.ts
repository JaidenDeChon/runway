import { describe, expect, it } from 'vitest'
import { linkTokenRequest, TRANSACTIONS_DAYS_REQUESTED } from './link-token'

const USER = '11111111-1111-4111-8111-111111111111'

describe('linkTokenRequest', () => {
  it('asks for two years of Transactions history on a new link, because it cannot be raised later', () => {
    const request = linkTokenRequest({ userId: USER, webhookUrl: null })
    expect(TRANSACTIONS_DAYS_REQUESTED).toBe(730)
    expect(request.products).toEqual(['transactions'])
    expect(request.transactions).toEqual({ days_requested: 730 })
    expect(request.country_codes).toEqual(['US'])
    expect(request.user).toEqual({ client_user_id: USER })
    expect(request).not.toHaveProperty('webhook')
  })

  it('uses update mode with the Item token and no products', () => {
    const request = linkTokenRequest({ userId: USER, webhookUrl: null, accessToken: 'access-x' })
    expect(request.access_token).toBe('access-x')
    expect(request).not.toHaveProperty('products')
    expect(request).not.toHaveProperty('transactions')
  })

  it('includes the webhook URL when one is configured', () => {
    const request = linkTokenRequest({ userId: USER, webhookUrl: 'https://runway.example/hook' })
    expect(request.webhook).toBe('https://runway.example/hook')
  })
})
