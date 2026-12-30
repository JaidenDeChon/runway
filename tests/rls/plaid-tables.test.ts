/**
 * Issue #105: the Plaid tables and the second caller of
 * `save_account_balances` (`supabase/migrations/20261230010000_plaid_phase_1.sql`).
 *
 * Four claims, each proved at the data layer:
 *
 *   1. `plaid_items`, `plaid_accounts` and `account_events` are read-only to
 *      a session: the owner reads their own rows, another user reads none,
 *      and nobody writes any, the owner included. Only the server writes
 *      them, so a browser cannot undo the Trial-plan guards.
 *   2. `plaid_item_secrets` is the documented exception: no session role
 *      reaches it at all, not even the row's owner. Only `service_role` does.
 *   3. Composite foreign keys refuse a cross-user reference even over a
 *      connection that bypasses RLS.
 *   4. `save_account_balances` keeps its two callers apart: a session writes
 *      manual readings for itself only, and `service_role` writes Plaid
 *      readings only for linked accounts, never backwards and never over a
 *      manual reading of the same day.
 *
 * Every probe runs inside `asUserInRolledBackTx`, so nothing here survives
 * the test and the seeded users stay exactly as `domain/seed.ts` describes
 * them. Errors are taken inside savepoints so one refusal does not abort the
 * rest of the transaction.
 */

import type postgres from 'postgres'
import { describe, expect, it } from 'vitest'
import { asUserInRolledBackTx, LOCAL_STACK, USER_A, USER_B } from './helpers'

const PROBE = 'probe:plaid:'

interface PlaidProbe {
  readonly accountId: string
  readonly itemId: string
  readonly plaidAccountId: string
  readonly eventId: string
}

/** Builds one linked Plaid account for `userId`. Call as the superuser. */
async function buildPlaidChain(
  tx: postgres.TransactionSql,
  userId: string,
  label: string,
): Promise<PlaidProbe> {
  const [account] = await tx<{ id: string }[]>`
    insert into public.accounts (user_id, name, color, balance_cents, balance_as_of)
    values (${userId}, ${`${PROBE}${label}`}, 'chart-2', 10000, '2026-08-15')
    returning id
  `
  const [item] = await tx<{ id: string }[]>`
    insert into public.plaid_items (user_id, plaid_item_id, institution_id, institution_name)
    values (${userId}, ${`${PROBE}${label}-item`}, ${`${PROBE}${label}-ins`}, 'Probe Bank')
    returning id
  `
  if (!account || !item) throw new Error(`could not build the plaid probe for ${label}`)
  await tx`
    insert into public.plaid_item_secrets (item_id, user_id, access_token_ciphertext)
    values (${item.id}, ${userId}, 'not-a-real-token')
  `
  const [plaidAccount] = await tx<{ id: string }[]>`
    insert into public.plaid_accounts (user_id, item_id, plaid_account_id, account_id, state, name, mask, type)
    values (${userId}, ${item.id}, ${`${PROBE}${label}-acct`}, ${account.id}, 'linked', 'Checking', '0000', 'depository')
    returning id
  `
  const [event] = await tx<{ id: string }[]>`
    insert into public.account_events (user_id, account_id, kind, institution_name, mask, occurred_on)
    values (${userId}, ${account.id}, 'linked', 'Probe Bank', '0000', '2026-08-15')
    returning id
  `
  if (!plaidAccount || !event) throw new Error(`could not build the plaid probe for ${label}`)
  return {
    accountId: account.id,
    itemId: item.id,
    plaidAccountId: plaidAccount.id,
    eventId: event.id,
  }
}

/** True when `statement` is refused. Runs in a savepoint so the tx survives. */
async function refused(
  tx: postgres.TransactionSql,
  statement: (sp: postgres.TransactionSql) => Promise<unknown>,
): Promise<boolean> {
  try {
    await tx.savepoint((sp) => statement(sp as postgres.TransactionSql))
    return false
  } catch {
    return true
  }
}

async function asServiceRole(tx: postgres.TransactionSql): Promise<void> {
  await tx`select set_config('request.jwt.claims', ${JSON.stringify({ role: 'service_role' })}, true)`
  await tx`select set_config('role', 'service_role', true)`
}

describe.skipIf(LOCAL_STACK === null)('plaid tables: cross-user isolation', () => {
  const tables = [
    { table: 'plaid_items', id: (p: PlaidProbe) => p.itemId, column: 'institution_name' },
    { table: 'plaid_accounts', id: (p: PlaidProbe) => p.plaidAccountId, column: 'name' },
    { table: 'account_events', id: (p: PlaidProbe) => p.eventId, column: 'institution_name' },
  ] as const

  for (const { table, id, column } of tables) {
    it(`user A cannot read, change or delete user B's ${table} row`, async () => {
      await asUserInRolledBackTx(USER_A.id, async (tx, asAdmin, asAuthenticated) => {
        await asAdmin()
        const probeB = await buildPlaidChain(tx, USER_B.id, `${table}-b`)
        await asAuthenticated()

        const seen = await tx.unsafe(`select id from public.${table} where id = $1`, [id(probeB)])
        expect(seen).toHaveLength(0)

        expect(
          await refused(tx, (sp) =>
            sp.unsafe(`update public.${table} set ${column} = 'clobbered' where id = $1`, [
              id(probeB),
            ]),
          ),
        ).toBe(true)
        expect(
          await refused(tx, (sp) =>
            sp.unsafe(`delete from public.${table} where id = $1`, [id(probeB)]),
          ),
        ).toBe(true)

        await asAdmin()
        const [still] = await tx.unsafe(
          `select ${column} as value from public.${table} where id = $1`,
          [id(probeB)],
        )
        expect(still?.value).not.toBe('clobbered')
      })
    })
  }

  it("user A cannot plant a plaid_items row in user B's name", async () => {
    await asUserInRolledBackTx(USER_A.id, async (tx) => {
      expect(
        await refused(
          tx,
          (sp) => sp`
            insert into public.plaid_items (user_id, plaid_item_id, institution_id, institution_name)
            values (${USER_B.id}, ${`${PROBE}planted`}, 'ins_planted', 'Planted Bank')
          `,
        ),
      ).toBe(true)
    })
  })

  for (const { table, id, column } of tables) {
    it(`the owner cannot change or delete their own ${table} row from a session`, async () => {
      await asUserInRolledBackTx(USER_A.id, async (tx, asAdmin, asAuthenticated) => {
        await asAdmin()
        const probeA = await buildPlaidChain(tx, USER_A.id, `${table}-own-write`)
        await asAuthenticated()
        expect(
          await refused(tx, (sp) =>
            sp.unsafe(`update public.${table} set ${column} = 'changed' where id = $1`, [
              id(probeA),
            ]),
          ),
        ).toBe(true)
        expect(
          await refused(tx, (sp) =>
            sp.unsafe(`delete from public.${table} where id = $1`, [id(probeA)]),
          ),
        ).toBe(true)
      })
    })
  }

  it('the owner cannot mark their own Item removed to link the same bank again', async () => {
    await asUserInRolledBackTx(USER_A.id, async (tx, asAdmin, asAuthenticated) => {
      await asAdmin()
      const probeA = await buildPlaidChain(tx, USER_A.id, 'own-removed')
      await asAuthenticated()
      expect(
        await refused(
          tx,
          (sp) => sp`update public.plaid_items set status = 'removed' where id = ${probeA.itemId}`,
        ),
      ).toBe(true)
    })
  })

  it('user A still reaches their own rows, so the policies are not simply closed', async () => {
    await asUserInRolledBackTx(USER_A.id, async (tx, asAdmin, asAuthenticated) => {
      await asAdmin()
      const probeA = await buildPlaidChain(tx, USER_A.id, 'own-a')
      await asAuthenticated()
      const items = await tx`select id from public.plaid_items where id = ${probeA.itemId}`
      const accounts =
        await tx`select id from public.plaid_accounts where id = ${probeA.plaidAccountId}`
      const events = await tx`select id from public.account_events where id = ${probeA.eventId}`
      expect(items).toHaveLength(1)
      expect(accounts).toHaveLength(1)
      expect(events).toHaveLength(1)
    })
  })
})

describe.skipIf(LOCAL_STACK === null)('plaid_item_secrets: only the server reaches it', () => {
  it("the row's own owner cannot read, write or delete it from a session", async () => {
    await asUserInRolledBackTx(USER_A.id, async (tx, asAdmin, asAuthenticated) => {
      await asAdmin()
      const probeA = await buildPlaidChain(tx, USER_A.id, 'secret-own')
      await asAuthenticated()

      expect(await refused(tx, (sp) => sp`select * from public.plaid_item_secrets`)).toBe(true)
      expect(
        await refused(
          tx,
          (sp) => sp`
            update public.plaid_item_secrets set access_token_ciphertext = 'x'
             where item_id = ${probeA.itemId}
          `,
        ),
      ).toBe(true)
      expect(
        await refused(
          tx,
          (sp) => sp`delete from public.plaid_item_secrets where item_id = ${probeA.itemId}`,
        ),
      ).toBe(true)
    })
  })

  it('anon cannot reach it either', async () => {
    await asUserInRolledBackTx(USER_A.id, async (tx) => {
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ role: 'anon' })}, true)`
      await tx`select set_config('role', 'anon', true)`
      expect(await refused(tx, (sp) => sp`select * from public.plaid_item_secrets`)).toBe(true)
    })
  })

  it('service_role can read it', async () => {
    await asUserInRolledBackTx(USER_A.id, async (tx, asAdmin) => {
      await asAdmin()
      const probeA = await buildPlaidChain(tx, USER_A.id, 'secret-server')
      await asServiceRole(tx)
      const rows = await tx`
        select item_id from public.plaid_item_secrets where item_id = ${probeA.itemId}
      `
      expect(rows).toHaveLength(1)
    })
  })
})

describe.skipIf(LOCAL_STACK === null)('plaid tables: composite foreign keys', () => {
  it("refuses a plaid_accounts row that joins user A's item to user B's account", async () => {
    await asUserInRolledBackTx(USER_A.id, async (tx, asAdmin) => {
      await asAdmin()
      const probeA = await buildPlaidChain(tx, USER_A.id, 'fk-a')
      const probeB = await buildPlaidChain(tx, USER_B.id, 'fk-b')
      expect(
        await refused(
          tx,
          (sp) => sp`
            insert into public.plaid_accounts (user_id, item_id, plaid_account_id, account_id, state, name, type)
            values (${USER_A.id}, ${probeA.itemId}, ${`${PROBE}cross`}, ${probeB.accountId}, 'linked', 'Cross', 'depository')
          `,
        ),
      ).toBe(true)
      expect(
        await refused(
          tx,
          (sp) => sp`
            insert into public.plaid_item_secrets (item_id, user_id, access_token_ciphertext)
            values (${probeB.itemId}, ${USER_A.id}, 'x')
          `,
        ),
      ).toBe(true)
      expect(
        await refused(
          tx,
          (sp) => sp`
            insert into public.account_events (user_id, account_id, kind, occurred_on)
            values (${USER_A.id}, ${probeB.accountId}, 'linked', '2026-08-15')
          `,
        ),
      ).toBe(true)
    })
  })

  it('refuses a second live item for the same institution, and allows one after removal', async () => {
    await asUserInRolledBackTx(USER_A.id, async (tx, asAdmin) => {
      await asAdmin()
      await tx`
        insert into public.plaid_items (user_id, plaid_item_id, institution_id, institution_name)
        values (${USER_A.id}, ${`${PROBE}dup-1`}, 'ins_dup', 'Dup Bank')
      `
      const insertSecond = (sp: postgres.TransactionSql) => sp`
        insert into public.plaid_items (user_id, plaid_item_id, institution_id, institution_name)
        values (${USER_A.id}, ${`${PROBE}dup-2`}, 'ins_dup', 'Dup Bank')
      `
      expect(await refused(tx, insertSecond)).toBe(true)
      await tx`update public.plaid_items set status = 'removed' where plaid_item_id = ${`${PROBE}dup-1`}`
      expect(await refused(tx, insertSecond)).toBe(false)
    })
  })
})

describe.skipIf(LOCAL_STACK === null)('save_account_balances: two callers, kept apart', () => {
  const balanceOf = async (tx: postgres.TransactionSql, accountId: string) => {
    const [row] = await tx<{ cents: string; as_of: string; source: string }[]>`
      select balance_cents::text as cents, balance_as_of::text as as_of, balance_source as source
        from public.accounts where id = ${accountId}
    `
    return row
  }

  it('a session records manual readings only, and only for itself', async () => {
    await asUserInRolledBackTx(USER_A.id, async (tx, asAdmin, asAuthenticated) => {
      await asAdmin()
      const probeA = await buildPlaidChain(tx, USER_A.id, 'session-a')
      await asAuthenticated()

      expect(
        await refused(
          tx,
          (sp) => sp`
            select * from public.save_account_balances(
              array[${probeA.accountId}]::uuid[], array[1]::bigint[], '2026-08-16', 'plaid', null)
          `,
        ),
      ).toBe(true)
      expect(
        await refused(
          tx,
          (sp) => sp`
            select * from public.save_account_balances(
              array[${probeA.accountId}]::uuid[], array[1]::bigint[], '2026-08-16', 'manual', ${USER_B.id})
          `,
        ),
      ).toBe(true)

      await tx`
        select * from public.save_account_balances(
          array[${probeA.accountId}]::uuid[], array[12345]::bigint[], '2026-08-16')
      `
      await asAdmin()
      expect(await balanceOf(tx, probeA.accountId)).toEqual({
        cents: '12345',
        as_of: '2026-08-16',
        source: 'manual',
      })
    })
  })

  it('service_role must name the user and records plaid readings only', async () => {
    await asUserInRolledBackTx(USER_A.id, async (tx, asAdmin) => {
      await asAdmin()
      const probeA = await buildPlaidChain(tx, USER_A.id, 'server-rules')
      await asServiceRole(tx)
      expect(
        await refused(
          tx,
          (sp) => sp`
            select * from public.save_account_balances(
              array[${probeA.accountId}]::uuid[], array[1]::bigint[], '2026-08-16', 'plaid', null)
          `,
        ),
      ).toBe(true)
      expect(
        await refused(
          tx,
          (sp) => sp`
            select * from public.save_account_balances(
              array[${probeA.accountId}]::uuid[], array[1]::bigint[], '2026-08-16', 'manual', ${USER_A.id})
          `,
        ),
      ).toBe(true)
    })
  })

  it('a plaid reading lands on a linked account and preserves the outgoing reading', async () => {
    await asUserInRolledBackTx(USER_A.id, async (tx, asAdmin) => {
      await asAdmin()
      const probeA = await buildPlaidChain(tx, USER_A.id, 'server-write')
      await asServiceRole(tx)
      const written = await tx`
        select id from public.save_account_balances(
          array[${probeA.accountId}]::uuid[], array[55500]::bigint[], '2026-08-16', 'plaid', ${USER_A.id})
      `
      expect(written).toHaveLength(1)

      await asAdmin()
      expect(await balanceOf(tx, probeA.accountId)).toEqual({
        cents: '55500',
        as_of: '2026-08-16',
        source: 'plaid',
      })
      const preserved = await tx<{ source: string }[]>`
        select source from public.balance_readings
         where account_id = ${probeA.accountId} and as_of = '2026-08-15'
      `
      expect(preserved.map((row) => row.source)).toEqual(['manual'])
    })
  })

  it('a plaid reading skips accounts that are not linked, older dates and a same-day manual reading', async () => {
    await asUserInRolledBackTx(USER_A.id, async (tx, asAdmin) => {
      await asAdmin()
      const linked = await buildPlaidChain(tx, USER_A.id, 'server-skip')
      const [unlinked] = await tx<{ id: string }[]>`
        insert into public.accounts (user_id, name, color, balance_cents, balance_as_of)
        values (${USER_A.id}, ${`${PROBE}unlinked`}, 'chart-3', 100, '2026-08-15')
        returning id
      `
      if (!unlinked) throw new Error('could not create the unlinked probe account')
      await asServiceRole(tx)

      const notLinked = await tx`
        select id from public.save_account_balances(
          array[${unlinked.id}]::uuid[], array[1]::bigint[], '2026-08-16', 'plaid', ${USER_A.id})
      `
      expect(notLinked).toHaveLength(0)

      const backwards = await tx`
        select id from public.save_account_balances(
          array[${linked.accountId}]::uuid[], array[1]::bigint[], '2026-08-14', 'plaid', ${USER_A.id})
      `
      expect(backwards).toHaveLength(0)

      // The probe account's own reading is a manual one on 2026-08-15.
      const overManual = await tx`
        select id from public.save_account_balances(
          array[${linked.accountId}]::uuid[], array[1]::bigint[], '2026-08-15', 'plaid', ${USER_A.id})
      `
      expect(overManual).toHaveLength(0)

      await asAdmin()
      expect(await balanceOf(tx, linked.accountId)).toEqual({
        cents: '10000',
        as_of: '2026-08-15',
        source: 'manual',
      })
    })
  })

  it("service_role cannot write a reading onto another user's account by naming the wrong user", async () => {
    await asUserInRolledBackTx(USER_A.id, async (tx, asAdmin) => {
      await asAdmin()
      const probeB = await buildPlaidChain(tx, USER_B.id, 'server-cross')
      await asServiceRole(tx)
      const written = await tx`
        select id from public.save_account_balances(
          array[${probeB.accountId}]::uuid[], array[1]::bigint[], '2026-08-16', 'plaid', ${USER_A.id})
      `
      expect(written).toHaveLength(0)
    })
  })
})
