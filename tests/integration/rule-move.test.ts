/**
 * `public.move_recurring_rule` (issue #69,
 * `supabase/migrations/20261229180000_move_recurring_rule.sql`).
 *
 * Moving a recurring item to another account is a rule split, so this mirrors
 * `rule-split.test.ts`'s boundary coverage. The extra claim a move makes is
 * that nothing about the forecast changes but the account: the projection test
 * runs the real engine over the stored rows before and after, hand edits
 * included, and compares every day.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { OVERRIDE_COLUMNS, toOccurrenceOverride } from '~~/app/lib/supabase/occurrences'
import { RECURRING_RULE_COLUMNS, toRecurringItem } from '~~/app/lib/supabase/recurring-items'
import type { IsoDate } from '~~/domain/dates'
import { materializationWindow } from '~~/domain/materialization'
import { toMinorUnits } from '~~/domain/money'
import { project } from '~~/domain/projection'
import type { Account, RecurringItem, RunwayData } from '~~/domain/types'
import { type AuthContext, secondUserContext } from '../support/auth'
import { adminSql, LOCAL_STACK } from '../support/database'
import { removeFixtures, seedHousehold } from '../support/fixtures'
import { regenerate } from '../support/regenerate'

const LABEL = 'rule-move'
const TODAY = '2026-09-03'
const WINDOW = materializationWindow(TODAY)
const RENT = toMinorUnits(1_650)

interface OccurrenceRow {
  readonly projected_date: string
  readonly account_id: string
  readonly actual_amount_cents: number | null
  readonly is_overridden: boolean
  readonly status: string
}

describe.skipIf(LOCAL_STACK === null)('move_recurring_rule', () => {
  let context: AuthContext
  let caseIndex = 0

  interface Case {
    readonly ruleId: string
    readonly from: string
    readonly to: string
    readonly accounts: readonly Account[]
  }

  async function seedRent(over: Partial<RecurringItem> = {}): Promise<Case> {
    caseIndex += 1
    const accounts: Account[] = ['from', 'to'].map((id) => ({
      id,
      name: `${id} ${caseIndex}`,
      balance: toMinorUnits(10_000),
      balanceAsOf: TODAY,
      color: 'chart-3',
      isDiscretionarySource: false,
    }))
    const household = await seedHousehold(context, {
      label: LABEL,
      accounts,
      recurringItems: [
        {
          id: 'rent',
          name: `Rent ${caseIndex}`,
          kind: 'bill',
          amount: RENT,
          cadence: 'monthly',
          accountId: 'from',
          nextOccurrence: '2026-08-01',
          isVariable: false,
          ...over,
        },
      ],
      materializeOccurrences: WINDOW,
    })
    const id = (key: string) => household.accountIds.get(key) as string
    return {
      ruleId: household.ruleIds.get('rent') as string,
      from: id('from'),
      to: id('to'),
      accounts: accounts.map((account) => ({ ...account, id: id(account.id) })),
    }
  }

  async function move(seeded: Case, effectiveFrom: IsoDate, accountId = seeded.to) {
    return await context.client.rpc('move_recurring_rule', {
      p_rule_id: seeded.ruleId,
      p_account_id: accountId,
      p_effective_from: effectiveFrom,
    })
  }

  /** Moves, then regenerates both halves, exactly as `moveRecurringItem` does. */
  async function moveAndRegenerate(seeded: Case, effectiveFrom: IsoDate) {
    const { data, error } = await move(seeded, effectiveFrom)
    if (error) throw new Error(`move_recurring_rule failed: ${error.code}`)
    const row = data?.[0]
    if (!row) throw new Error('move_recurring_rule returned no row')
    const closedId = row.closed_rule_id as string | null
    const successorId = row.successor_rule_id
    const ids = [closedId, successorId].filter((id): id is string => id !== null)
    await regenerate(context, ids, WINDOW, await readItems(ids))
    return { closedId, successorId, ids }
  }

  async function readItems(ruleIds: readonly string[]): Promise<RecurringItem[]> {
    const { data, error } = await context.client
      .from('recurring_rules')
      .select(RECURRING_RULE_COLUMNS)
      .in('id', [...ruleIds])
    if (error) throw new Error(`could not read rules: ${error.code}`)
    return data.map(toRecurringItem)
  }

  async function readItem(ruleId: string): Promise<RecurringItem> {
    const [item] = await readItems([ruleId])
    if (!item) throw new Error('rule not found')
    return item
  }

  async function readOccurrences(ruleId: string): Promise<OccurrenceRow[]> {
    const { data, error } = await context.client
      .from('occurrences')
      .select('projected_date, account_id, actual_amount_cents, is_overridden, status')
      .eq('rule_id', ruleId)
      .order('projected_date', { ascending: true })
    if (error) throw new Error(`could not read occurrences: ${error.code}`)
    return data
  }

  /** The app's own read of these rules, run through the engine. */
  async function forecast(seeded: Case, ruleIds: readonly string[]) {
    const { data, error } = await context.client
      .from('occurrences')
      .select(OVERRIDE_COLUMNS)
      .in('rule_id', [...ruleIds])
      .eq('is_overridden', true)
      .eq('status', 'projected')
    if (error) throw new Error(`could not read overrides: ${error.code}`)
    const household: RunwayData = {
      accounts: seeded.accounts,
      recurringItems: await readItems(ruleIds),
      transactions: [],
      recordedSpans: [],
      balanceHistory: [],
      monthlyDiscretionarySpend: 0,
      safetyCushion: 0,
      timeZone: null,
      occurrenceOverrides: data.map(toOccurrenceOverride),
    }
    return project(household, { start: WINDOW.start, end: WINDOW.end })
  }

  async function overrideOccurrence(ruleId: string, date: IsoDate, amount: number) {
    const { error } = await context.client.rpc('override_occurrence', {
      p_rule_id: ruleId,
      p_projected_date: date,
      p_projected_amount_cents: -RENT,
      p_actual_amount_cents: -amount,
      p_actual_date: null as unknown as string,
    })
    if (error) throw new Error(`override_occurrence failed: ${error.code}`)
  }

  async function settle(ruleId: string, date: IsoDate): Promise<void> {
    // Nothing in the app settles an occurrence yet (#26), so this is the admin
    // connection's job.
    const sql = adminSql()
    try {
      await sql`
        update public.occurrences
           set status = 'confirmed', actual_amount_cents = projected_amount_cents
         where rule_id = ${ruleId} and projected_date = ${date}
      `
    } finally {
      await sql.end()
    }
  }

  beforeAll(async () => {
    await removeFixtures(LABEL)
    context = await secondUserContext()
  })

  afterAll(async () => {
    if (!LOCAL_STACK) return
    await removeFixtures(LABEL)
  })

  it('closes the rule the day before and opens the same schedule on the new account', async () => {
    const seeded = await seedRent({ endsOn: '2027-06-30' })
    const before = await readItem(seeded.ruleId)
    const { closedId, successorId } = await moveAndRegenerate(seeded, '2026-10-01')

    expect(closedId).toBe(seeded.ruleId)
    expect(await readItem(seeded.ruleId)).toEqual({ ...before, endsOn: '2026-09-30' })
    expect(await readItem(successorId)).toEqual({
      ...before,
      id: successorId,
      accountId: seeded.to,
      startsOn: '2026-10-01',
    })
  })

  it('leaves earlier occurrences on the old account and puts the rest on the new one, with no gap or duplicate', async () => {
    const seeded = await seedRent()
    const before = await readOccurrences(seeded.ruleId)
    const { successorId } = await moveAndRegenerate(seeded, '2026-10-01')
    const closed = await readOccurrences(seeded.ruleId)
    const successor = await readOccurrences(successorId)

    expect(closed.map((row) => row.projected_date)).toEqual(['2026-08-01', '2026-09-01'])
    expect(closed.every((row) => row.account_id === seeded.from)).toBe(true)
    expect(successor[0]?.projected_date).toBe('2026-10-01')
    expect(successor.every((row) => row.account_id === seeded.to)).toBe(true)
    expect([...closed, ...successor].map((row) => row.projected_date)).toEqual(
      before.map((row) => row.projected_date),
    )
  })

  it('keeps every day of the combined forecast the same, hand edits included, and moves the money between accounts', async () => {
    const seeded = await seedRent()
    await overrideOccurrence(seeded.ruleId, '2026-09-01', toMinorUnits(1_600))
    await overrideOccurrence(seeded.ruleId, '2026-11-01', toMinorUnits(1_900))
    const before = await forecast(seeded, [seeded.ruleId])

    // Mid-month, so the move date is not itself an occurrence.
    const { ids } = await moveAndRegenerate(seeded, '2026-10-15')
    const after = await forecast(seeded, ids)

    expect(after.combined).toEqual(before.combined)
    expect(after.occurrences).toHaveLength(before.occurrences.length)
    const accountsAfter = after.occurrences.map(({ date, accountId }) => ({ date, accountId }))
    expect(accountsAfter).toEqual(
      before.occurrences.map(({ date }) => ({
        date,
        accountId: date < '2026-10-15' ? seeded.from : seeded.to,
      })),
    )
  })

  it("leaves the closed rule's overridden and confirmed occurrences exactly as they were", async () => {
    const seeded = await seedRent()
    await overrideOccurrence(seeded.ruleId, '2026-09-01', toMinorUnits(1_600))
    await overrideOccurrence(seeded.ruleId, '2026-11-01', toMinorUnits(1_900))
    await settle(seeded.ruleId, '2026-08-01')
    const isProtected = (row: OccurrenceRow) => row.is_overridden || row.status !== 'projected'
    const before = (await readOccurrences(seeded.ruleId)).filter(isProtected)
    expect(before).toHaveLength(3)

    const { successorId } = await moveAndRegenerate(seeded, '2026-10-01')

    expect((await readOccurrences(seeded.ruleId)).filter(isProtected)).toEqual(before)
    // Only the edit still to come crosses over; the settled row does not.
    const carried = (await readOccurrences(successorId)).filter(isProtected)
    expect(carried).toEqual([
      {
        projected_date: '2026-11-01',
        account_id: seeded.to,
        actual_amount_cents: -toMinorUnits(1_900),
        is_overridden: true,
        status: 'projected',
      },
    ])
  })

  it('moves the whole rule when nothing precedes the date, keeping its edits and leaving no closed rule', async () => {
    const seeded = await seedRent({ nextOccurrence: '2026-10-01' })
    await overrideOccurrence(seeded.ruleId, '2026-11-01', toMinorUnits(1_900))
    const before = await readItem(seeded.ruleId)
    const forecastBefore = await forecast(seeded, [seeded.ruleId])

    const { closedId, successorId, ids } = await moveAndRegenerate(seeded, '2026-10-01')

    expect(closedId).toBeNull()
    expect(await readItems([seeded.ruleId])).toEqual([])
    // No `startsOn` was added: the rule is the same rule, on another account.
    expect(await readItem(successorId)).toEqual({
      ...before,
      id: successorId,
      accountId: seeded.to,
    })
    expect((await forecast(seeded, ids)).combined).toEqual(forecastBefore.combined)
  })

  it('refuses to move a whole rule that has a settled occurrence, and changes nothing', async () => {
    const seeded = await seedRent({ nextOccurrence: '2026-10-01' })
    await settle(seeded.ruleId, '2026-10-01')
    const { error } = await move(seeded, '2026-10-01')
    expect(error?.code).toBe('PT409')
    expect((await readItem(seeded.ruleId)).accountId).toBe(seeded.from)
  })

  it('refuses a move to the account the rule is already on', async () => {
    const seeded = await seedRent()
    expect((await move(seeded, '2026-10-01', seeded.from)).error?.code).toBe('PT400')
  })

  it('refuses an archived account', async () => {
    const seeded = await seedRent()
    await context.client.from('accounts').update({ archived_on: TODAY }).eq('id', seeded.to)
    expect((await move(seeded, '2026-10-01')).error?.code).toBe('PT404')
    expect((await readItem(seeded.ruleId)).endsOn).toBeUndefined()
  })

  it('refuses a move with no date, rather than leaving two open-ended halves', async () => {
    const seeded = await seedRent()
    expect((await move(seeded, null as unknown as IsoDate)).error?.code).toBe('PT400')
    expect((await readItem(seeded.ruleId)).endsOn).toBeUndefined()
  })

  it("refuses a date past the rule's own end", async () => {
    const seeded = await seedRent({ endsOn: '2026-09-30' })
    expect((await move(seeded, '2026-10-01')).error?.code).toBe('PT409')
  })
})
