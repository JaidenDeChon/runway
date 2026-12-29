/**
 * `public.transactions` (issue #56,
 * `supabase/migrations/20261229190000_transactions.sql`): a transfer is two
 * ordinary rows, and it still moves exactly the money it used to.
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { TRANSACTION_COLUMNS, toTransaction } from '~~/app/lib/supabase/transactions'
import { transferLegs } from '~~/domain/fixtures/transfer-legs'
import { toMinorUnits } from '~~/domain/money'
import { project } from '~~/domain/projection'
import type { Account, RunwayData, Transaction } from '~~/domain/types'
import { type AuthContext, secondUserContext } from '../support/auth'
import { asUserInRolledBackTx, LOCAL_STACK, USER_B } from '../support/database'
import { removeFixtures, type SeededHousehold, seedHousehold } from '../support/fixtures'

const LABEL = 'transactions'
const READ_ON = '2026-08-15'
const MOVED_ON = '2026-08-20'
const MOVED = toMinorUnits(400)

const migration = (name: string) =>
  readFileSync(
    fileURLToPath(new URL(`../../supabase/migrations/${name}.sql`, import.meta.url)),
    'utf8',
  )

const account = (id: string, balance: number): Account => ({
  id,
  name: id,
  balance: toMinorUnits(balance),
  balanceAsOf: READ_ON,
  color: 'chart-2',
  isDiscretionarySource: false,
})

describe.skipIf(LOCAL_STACK === null)('transactions', () => {
  const accounts = [account('checking', 2_000), account('savings', 500)]
  let context: AuthContext
  let household: SeededHousehold

  const accountId = (key: string) => household.accountIds.get(key) as string

  async function readTransactions(): Promise<Transaction[]> {
    const { data, error } = await context.client
      .from('transactions')
      .select(TRANSACTION_COLUMNS)
      .in('account_id', [...household.accountIds.values()])
      .order('amount_cents', { ascending: true })
    if (error) throw new Error(`could not read transactions: ${error.code}`)
    return data.map(toTransaction)
  }

  beforeAll(async () => {
    context = await secondUserContext()
  })

  beforeEach(async () => {
    await removeFixtures(LABEL)
    household = await seedHousehold(context, {
      label: LABEL,
      accounts,
      transactions: transferLegs({
        id: 'move',
        from: 'checking',
        to: 'savings',
        amount: MOVED,
        date: MOVED_ON,
      }),
    })
  })

  afterAll(async () => {
    if (!LOCAL_STACK) return
    await removeFixtures(LABEL)
  })

  it('reads a transfer back as two rows in one group and projects both balances through it', async () => {
    const transactions = await readTransactions()
    expect(
      transactions.map(({ accountId, amount, date }) => ({ accountId, amount, date })),
    ).toEqual([
      { accountId: accountId('checking'), amount: -MOVED, date: MOVED_ON },
      { accountId: accountId('savings'), amount: MOVED, date: MOVED_ON },
    ])
    expect(transactions[0]?.transferGroupId).toBeDefined()
    expect(transactions[1]?.transferGroupId).toBe(transactions[0]?.transferGroupId)

    const data: RunwayData = {
      accounts: accounts.map((entry) => ({ ...entry, id: accountId(entry.id) })),
      recurringItems: [],
      transactions,
      recordedSpans: [],
      balanceHistory: [],
      monthlyDiscretionarySpend: 0,
      safetyCushion: 0,
      timeZone: null,
      occurrenceOverrides: [],
    }
    const { byAccount, combined } = project(data, { start: READ_ON, end: '2026-08-31' })
    expect(byAccount.map((series) => series.summary.ending)).toEqual([
      toMinorUnits(1_600),
      toMinorUnits(900),
    ])
    expect(new Set(combined.map((point) => point.balance))).toEqual(new Set([toMinorUnits(2_500)]))
  })

  it('refuses a group that could not be a transfer', async () => {
    const group = (await readTransactions())[0]?.transferGroupId as string
    const third = (amount: number, account: string) =>
      context.client.from('transactions').insert({
        user_id: household.userId,
        account_id: accountId(account),
        occurred_on: MOVED_ON,
        amount_cents: amount,
        description: 'Transfer',
        transfer_group_id: group,
      })
    // A second outflow, and a second half on an account already in the group.
    expect((await third(-1, 'savings')).error?.code).toBe('23505')
    expect((await third(1, 'checking')).error?.code).toBe('23505')
  })

  it('refuses a transaction that moves nothing or says nothing', async () => {
    const insert = (over: object) =>
      context.client.from('transactions').insert({
        user_id: household.userId,
        account_id: accountId('checking'),
        occurred_on: MOVED_ON,
        amount_cents: -1,
        description: 'Coffee',
        ...over,
      })
    expect((await insert({ amount_cents: 0 })).error?.code).toBe('23514')
    expect((await insert({ description: '  ' })).error?.code).toBe('23514')
    expect((await insert({})).error).toBeNull()
  })

  it("keeps the other account's half when one account is deleted", async () => {
    await context.client.from('accounts').delete().eq('id', accountId('checking'))
    const left = await readTransactions()
    expect(left.map(({ accountId, amount }) => ({ accountId, amount }))).toEqual([
      { accountId: accountId('savings'), amount: MOVED },
    ])
  })

  it('folds every row of the old transfers table into a pair, then drops the table', async () => {
    // Rebuilds the table this migration consumed, exactly as it was created,
    // and runs the real migration file over it. All of it rolls back.
    const createTransfers = /create table public\.transfers \([\s\S]*?\n\);/.exec(
      migration('20260819171405_core_domain_schema'),
    )?.[0]
    if (!createTransfers) throw new Error('the core schema no longer creates public.transfers')

    const rows = await asUserInRolledBackTx(USER_B.id, async (tx, asAdmin) => {
      await asAdmin()
      await tx.unsafe('drop table public.transactions')
      await tx.unsafe(createTransfers)
      await tx`
        insert into public.transfers (user_id, from_account_id, to_account_id, amount_cents, occurs_on)
        values (${USER_B.id}, ${accountId('checking')}, ${accountId('savings')}, 1234, '2026-07-01'),
               (${USER_B.id}, ${accountId('savings')}, ${accountId('checking')}, 5678, '2026-07-02')
      `
      await tx.unsafe(migration('20261229190000_transactions'))
      const [gone] = await tx<{ table: string | null }[]>`
        select to_regclass('public.transfers')::text as table
      `
      expect(gone?.table).toBeNull()
      return await tx<{ account_id: string; occurred_on: string; amount_cents: string }[]>`
        select account_id, occurred_on::text, amount_cents::text from public.transactions
        order by occurred_on, amount_cents
      `
    })
    expect(rows.map((row) => [row.occurred_on, row.account_id, Number(row.amount_cents)])).toEqual([
      ['2026-07-01', accountId('checking'), -1234],
      ['2026-07-01', accountId('savings'), 1234],
      ['2026-07-02', accountId('savings'), -5678],
      ['2026-07-02', accountId('checking'), 5678],
    ])
  })
})
