/**
 * The app's reads use an index at a size where not using one would hurt
 * (issue #21).
 *
 * Fills the tables with twenty large households inside a transaction that is
 * always rolled back, then asks the planner how it would run the queries
 * `app/composables/useRunwayData.ts` sends, as the user RLS sees. The queries
 * are written out again here because PostgREST builds the real ones: change one
 * there and change it here.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addDays } from '../../domain/dates'
import { LARGE_HOUSEHOLD_SIZE, LARGE_HOUSEHOLD_TODAY } from '../../domain/fixtures/large-household'
import { asUserInRolledBackTx, LOCAL_STACK } from '../support/database'

const HOUSEHOLDS = 20
/** The most rows the API returns at once, which is what each read asks for. */
const PAGE_ROWS = 1000
const FIRST_HOUSEHOLD = '10000000-0000-4000-8000-000000000001'

const { accounts, rules, historyDays, daysBetweenReadings } = LARGE_HOUSEHOLD_SIZE
const HISTORY_START = addDays(LARGE_HOUSEHOLD_TODAY, -historyDays)
const READINGS = Math.floor(historyDays / daysBetweenReadings)
const RULES_PER_ACCOUNT = rules / accounts

const FILL = `
  insert into auth.users (id, instance_id, aud, role, email)
  select ('10000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
         '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'plan-' || n || '@runway.test'
    from generate_series(1, ${HOUSEHOLDS}) n;

  insert into public.accounts (user_id, name, color, balance_cents, balance_as_of)
  select u.id, 'plan ' || n, 'chart-2', 1000, '${LARGE_HOUSEHOLD_TODAY}'
    from auth.users u, generate_series(1, ${accounts}) n where u.email like 'plan-%';

  insert into public.transactions (user_id, account_id, occurred_on, amount_cents, description)
  select a.user_id, a.id, date '${HISTORY_START}' + n, -1 - n, 'Transaction'
    from public.accounts a, generate_series(0, ${historyDays}) n where a.name like 'plan %';

  insert into public.balance_readings (user_id, account_id, balance_cents, as_of)
  select a.user_id, a.id, n, date '${HISTORY_START}' + n * ${daysBetweenReadings}
    from public.accounts a, generate_series(1, ${READINGS}) n where a.name like 'plan %';

  insert into public.recurring_rules
         (user_id, account_id, name, kind, amount_cents, cadence, anchor_date)
  select a.user_id, a.id, 'plan rule ' || n, 'bill', 100, 'weekly', '2026-05-01'
    from public.accounts a, generate_series(1, ${RULES_PER_ACCOUNT}) n where a.name like 'plan %';

  insert into public.occurrences
         (user_id, account_id, rule_id, projected_date, projected_amount_cents, is_overridden)
  select r.user_id, r.account_id, r.id, date '2026-05-17' + n * 7, -100, n % 16 = 0
    from public.recurring_rules r, generate_series(0, 64) n where r.name like 'plan rule %';

  insert into public.transaction_imports (user_id, account_id, covers_from, covers_to)
  select a.user_id, a.id, w.starts_on, w.starts_on + ${daysBetweenReadings - 1}
    from public.accounts a,
         lateral (select date '${HISTORY_START}' + n * ${daysBetweenReadings} as starts_on
                    from generate_series(1, ${READINGS}) n) w
   where a.name like 'plan %';

  analyze public.accounts, public.transactions, public.balance_readings,
          public.recurring_rules, public.occurrences, public.transaction_imports;
`

const QUERIES = {
  'transactions the forecast needs': `
    select id, account_id, occurred_on, amount_cents, description, transfer_group_id
      from public.transactions where occurred_on >= '2026-05-17'
     order by occurred_on desc, id limit ${PAGE_ROWS}`,
  'transactions an import compares against': `
    select occurred_on, amount_cents, source_key from public.transactions
     where account_id = '10000000-0000-4000-8000-000000000001'
       and occurred_on between '2026-07-01' and '2026-07-31'
     order by occurred_on, id limit ${PAGE_ROWS}`,
  'past balance readings': `
    select account_id, balance_cents, as_of from public.balance_readings
     order by as_of, id limit ${PAGE_ROWS}`,
  'edited occurrences': `
    select rule_id, projected_date from public.occurrences
     where is_overridden and status = 'projected'
     order by projected_date, id limit ${PAGE_ROWS}`,
  'recurring rules': `
    select id from public.recurring_rules order by anchor_date, id`,
  'imported days': `
    select account_id, covers_from, covers_to from public.transaction_imports
     order by id limit ${PAGE_ROWS}`,
} as const

/** Generous for a local index scan, and far below reading twenty households' rows. */
const MAX_ROWS_READ_PER_ROW_RETURNED = 20

interface PlanNode {
  readonly 'Node Type': string
  readonly 'Relation Name'?: string
  readonly 'Actual Rows': number
  readonly 'Rows Removed by Filter'?: number
  readonly Plans?: readonly PlanNode[]
}

const nodesOf = (node: PlanNode): PlanNode[] => [node, ...(node.Plans ?? []).flatMap(nodesOf)]

describe.skipIf(LOCAL_STACK === null)('query plans at scale', () => {
  const plans = new Map<string, PlanNode[]>()

  beforeAll(async () => {
    await asUserInRolledBackTx(FIRST_HOUSEHOLD, async (tx, asAdmin, asAuthenticated) => {
      await asAdmin()
      await tx.unsafe(FILL)
      await asAuthenticated()
      for (const [name, query] of Object.entries(QUERIES)) {
        const [row] = await tx.unsafe<{ 'QUERY PLAN': { Plan: PlanNode }[] }[]>(
          `explain (analyze, format json) ${query}`,
        )
        const plan = row?.['QUERY PLAN'][0]?.Plan
        if (!plan) throw new Error(`no plan came back for ${name}`)
        plans.set(name, nodesOf(plan))
      }
    })
  }, 60_000)

  afterAll(() => plans.clear())

  it.each(Object.keys(QUERIES))('reads %s through an index', (name) => {
    const nodes = plans.get(name) ?? []
    expect(nodes.some((node) => node['Node Type'].includes('Index'))).toBe(true)
    expect(nodes.filter((node) => node['Node Type'] === 'Seq Scan')).toEqual([])
    for (const node of nodes) {
      const discarded = node['Rows Removed by Filter'] ?? 0
      expect(discarded).toBeLessThanOrEqual(node['Actual Rows'] * MAX_ROWS_READ_PER_ROW_RETURNED)
    }
  })
})
