import { describe, expect, it } from 'vitest'
import type { Statement } from '~~/domain/import/statement'
import { type SelectedTransactionRow, toImportArgs, toTransaction } from './transactions'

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

describe('toImportArgs', () => {
  const statement: Statement = {
    transactions: [
      { date: '2026-08-01', amount: -450, description: 'Coffee', sourceKey: 'ofx:1' },
      { date: '2026-08-02', amount: 900, description: 'Refund', sourceKey: 'ofx:2' },
    ],
    coversFrom: '2026-08-01',
    coversTo: '2026-08-05',
    balance: { amount: 12_345, asOf: '2026-08-05' },
  }

  it('lays the transactions out in columns that stay in step', () => {
    expect(toImportArgs('account-1', statement)).toEqual({
      p_account_id: 'account-1',
      p_covers_from: '2026-08-01',
      p_covers_to: '2026-08-05',
      p_occurred_on: ['2026-08-01', '2026-08-02'],
      p_amount_cents: [-450, 900],
      p_descriptions: ['Coffee', 'Refund'],
      p_source_keys: ['ofx:1', 'ofx:2'],
      p_balance_cents: 12_345,
      p_balance_as_of: '2026-08-05',
    })
  })

  it('says nothing about a balance the statement does not have', () => {
    const args = toImportArgs('account-1', { ...statement, balance: null })
    expect(args).not.toHaveProperty('p_balance_cents')
    expect(args).not.toHaveProperty('p_balance_as_of')
  })
})
