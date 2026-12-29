/**
 * `import_transactions` (issue #22,
 * `supabase/migrations/20261229200000_transaction_imports.sql`): one statement
 * lands whole, lands once, and lands only on the caller's own account.
 *
 * Drives the same mapping and the same readers the app does, so what is proved
 * is the path a real file takes.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  TRANSACTION_IMPORT_COLUMNS,
  toImportArgs,
  toRecordedSpan,
} from '~~/app/lib/supabase/transactions'
import { guessMapping, parseCsv, readCsv } from '~~/domain/import/csv'
import type { Statement } from '~~/domain/import/statement'
import { toMinorUnits } from '~~/domain/money'
import type { Account } from '~~/domain/types'
import { type AuthContext, secondUserContext } from '../support/auth'
import { adminSql, LOCAL_STACK, USER_A } from '../support/database'
import { removeFixtures, type SeededHousehold, seedHousehold } from '../support/fixtures'

const LABEL = 'transaction-import'
const READ_ON = '2026-08-04'

const checking: Account = {
  id: 'checking',
  name: 'Checking',
  balance: toMinorUnits(1_000),
  balanceAsOf: READ_ON,
  color: 'chart-2',
  isDiscretionarySource: false,
}

function statementFrom(...rows: string[]): Statement {
  const table = parseCsv(['Date,Description,Amount,Balance', ...rows].join('\n'))
  const { statement } = readCsv(table, guessMapping(table))
  if (!statement) throw new Error('the test file did not parse')
  return statement
}

const COFFEE = '08/05/2026,Coffee,-4.50,995.50'
const PAYCHECK = '08/06/2026,Paycheck,1500.00,2495.50'
const RENT = '08/07/2026,Rent,-1200.00,1295.50'

describe.skipIf(LOCAL_STACK === null)('import_transactions', () => {
  let context: AuthContext
  let household: SeededHousehold
  let accountId: string

  const importInto = (target: string, statement: Statement, over: object = {}) =>
    context.client.rpc('import_transactions', { ...toImportArgs(target, statement), ...over })

  /** Everything an import can touch, read as the user. */
  async function state() {
    const [transactions, imports, account, readings] = await Promise.all([
      context.client
        .from('transactions')
        .select('occurred_on, amount_cents, description')
        .eq('account_id', accountId)
        .order('occurred_on'),
      context.client
        .from('transaction_imports')
        .select(TRANSACTION_IMPORT_COLUMNS)
        .eq('account_id', accountId)
        .order('covers_to'),
      context.client
        .from('accounts')
        .select('balance_cents, balance_as_of')
        .eq('id', accountId)
        .single(),
      context.client
        .from('balance_readings')
        .select('balance_cents, as_of')
        .eq('account_id', accountId),
    ])
    return {
      transactions: transactions.data,
      spans: imports.data?.map(toRecordedSpan),
      account: account.data,
      readings: readings.data,
    }
  }

  beforeAll(async () => {
    context = await secondUserContext()
  })

  beforeEach(async () => {
    await removeFixtures(LABEL)
    household = await seedHousehold(context, { label: LABEL, accounts: [checking] })
    accountId = household.accountIds.get('checking') as string
  })

  afterAll(async () => {
    if (!LOCAL_STACK) return
    await removeFixtures(LABEL)
  })

  it('records the transactions, the days and the balance, and keeps the balance it replaced', async () => {
    const { data: added, error } = await importInto(accountId, statementFrom(COFFEE, PAYCHECK))
    expect(error).toBeNull()
    expect(added).toBe(2)
    expect(await state()).toEqual({
      transactions: [
        { occurred_on: '2026-08-05', amount_cents: -450, description: 'Coffee' },
        { occurred_on: '2026-08-06', amount_cents: 150_000, description: 'Paycheck' },
      ],
      spans: [{ accountId, from: '2026-08-05', to: '2026-08-06' }],
      account: { balance_cents: 249_550, balance_as_of: '2026-08-06' },
      readings: [{ balance_cents: 100_000, as_of: READ_ON }],
    })
  })

  it('adds nothing twice, whether the file is repeated or only overlaps', async () => {
    await importInto(accountId, statementFrom(COFFEE, PAYCHECK))
    expect((await importInto(accountId, statementFrom(COFFEE, PAYCHECK))).data).toBe(0)
    expect((await importInto(accountId, statementFrom(PAYCHECK, RENT))).data).toBe(1)
    expect((await state()).transactions?.map(({ description }) => description)).toEqual([
      'Coffee',
      'Paycheck',
      'Rent',
    ])
  })

  it('leaves the balance alone when the file has none', async () => {
    await importInto(accountId, { ...statementFrom(COFFEE, PAYCHECK), balance: null })
    const { account, readings } = await state()
    expect(account).toEqual({ balance_cents: 100_000, balance_as_of: READ_ON })
    expect(readings).toEqual([])
  })

  describe('writes nothing at all when', () => {
    const statement = statementFrom(COFFEE, PAYCHECK)

    it.each<[string, object, string]>([
      ['one transaction is refused', { p_amount_cents: [-450, 0] }, '23514'],
      ['a description is blank', { p_descriptions: ['Coffee', ' '] }, '23514'],
      ['the columns are not in step', { p_descriptions: ['Coffee'] }, 'PT400'],
      ['a source key is missing', { p_source_keys: ['a', null] }, 'PT400'],
      ['a transaction is outside the days covered', { p_covers_from: '2026-08-06' }, 'PT400'],
      ['the balance has no day', { p_balance_as_of: null }, 'PT400'],
      ['the account has a later balance', { p_balance_as_of: '2026-08-03' }, 'PT409'],
    ])('%s', async (_, over, code) => {
      const before = await state()
      const { error } = await importInto(accountId, statement, over)
      expect(error?.code).toBe(code)
      expect(await state()).toEqual(before)
    })

    // Keeping the outgoing balance is the last write of all, so failing it
    // proves the ones before are undone and not merely never reached.
    it('the balance, written last, fails', async () => {
      const before = await state()
      const sql = adminSql()
      try {
        await sql.unsafe('revoke insert on public.balance_readings from authenticated')
        const { error } = await importInto(accountId, statement)
        expect(error?.message).toContain('balance_readings')
      } finally {
        await sql.unsafe('grant insert on public.balance_readings to authenticated')
        await sql.end()
      }
      expect(await state()).toEqual(before)
    })
  })

  it("can't reach another user's account, or an archived one", async () => {
    const sql = adminSql()
    try {
      const [foreign] = await sql<{ id: string }[]>`
        select id from public.accounts where user_id = ${USER_A.id} limit 1
      `
      if (!foreign) throw new Error('user A has no seeded account')
      const counted = () => sql<{ count: string }[]>`
        select count(*)::text as count from public.transactions where account_id = ${foreign.id}
      `
      const [before] = await counted()
      expect((await importInto(foreign.id, statementFrom(COFFEE, PAYCHECK))).error?.code).toBe(
        'PT404',
      )
      expect((await counted())[0]).toEqual(before)
    } finally {
      await sql.end()
    }

    await context.client.from('accounts').update({ archived_on: READ_ON }).eq('id', accountId)
    expect((await importInto(accountId, statementFrom(COFFEE, PAYCHECK))).error?.code).toBe('PT404')
  })
})
