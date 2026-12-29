import { describe, expect, it } from 'vitest'
import { type SelectedTransactionRow, toTransaction } from './transactions'

const row: SelectedTransactionRow = {
  id: 'txn-1',
  account_id: 'account-1',
  occurred_on: '2026-08-01',
  amount_cents: -40_000,
  description: 'Transfer',
  transfer_group_id: 'group-1',
}

describe('toTransaction', () => {
  it('carries a row across with its sign and its transfer group', () => {
    expect(toTransaction(row)).toEqual({
      id: 'txn-1',
      accountId: 'account-1',
      date: '2026-08-01',
      amount: -40_000,
      description: 'Transfer',
      transferGroupId: 'group-1',
    })
  })

  it('leaves the group absent, not undefined, on an ordinary transaction', () => {
    expect(toTransaction({ ...row, transfer_group_id: null })).not.toHaveProperty('transferGroupId')
  })
})
