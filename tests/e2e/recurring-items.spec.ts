/**
 * Recurring items, end to end — issue #8's real proof.
 *
 * Every test here runs on `emptyHouseholdPage` (user D): each one writes real
 * rows, and running them as user A would add accounts and rules to A's
 * household that `tests/rls/seed-fidelity.test.ts`'s exact-list assertion
 * would then fail on. See `tests/e2e/fixtures.ts` and
 * `tests/e2e/accounts.spec.ts`, whose fixture idiom this follows.
 *
 * AC11 is the headline test: a bill actually moving the dashboard's chart on
 * the day it's due is the acceptance criterion, not merely that a row appears
 * in a list — the old in-memory implementation could pass the latter and
 * never reach a real projection. AC1 (persistence) and AC5 (ending a rule) are
 * the other two assertions the old implementation could not have passed.
 */

import { adminSql, LOCAL_STACK } from '../support/database'
import { assertBaseUrlIsLocal, clickUntil, expect, gotoHydrated, test } from './fixtures'

/** U+2212, the typographic minus the app renders — see negative-balances.spec.ts. */
const MINUS = '−'

/** `2026-09-05` → `Sep 5`, matching `app/lib/format.ts`'s `formatDateShort` exactly. */
function shortDate(iso: string): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${iso}T00:00:00Z`))
}

/**
 * Today, or `daysAhead`/`daysBehind` from it, as `YYYY-MM-DD` — never a
 * literal date, so this never goes stale.
 *
 * Whole-day arithmetic in one consistent frame throughout, deliberately not
 * `new Date(); date.setDate(date.getDate() + days)` — that mutates in the
 * test runner's *local* time and only converts to UTC afterward on the way
 * out through `toISOString()`, so the add can walk the result across a
 * midnight the local step never saw: at 20:00 America/Los_Angeles, `days:
 * -1` computed that way still lands on *today* in UTC. Invisible in CI,
 * which runs UTC, and real on a developer's machine in the evening — the
 * same hazard `accounts.spec.ts`'s `staleDate` helper names, mitigated
 * there with a wide margin because a `days_behind` threshold tolerates
 * being off by one; `ends_on`'s day boundary does not, so here the fix is
 * in the arithmetic itself. `Date.now()` is already a UTC instant, so
 * flooring it to a whole day and adding whole days in milliseconds never
 * touches a local-time method at all — the same technique
 * `domain/dates.ts`'s `addDays` uses internally, reproduced here rather
 * than imported: Playwright's runtime does not resolve this repo's `~~/`
 * alias (see `MINUS` above, redefined for the same reason).
 */
function isoDaysFromToday(days: number): string {
  const MS_PER_DAY = 86_400_000
  const todayUtcMidnight = Math.floor(Date.now() / MS_PER_DAY) * MS_PER_DAY
  return new Date(todayUtcMidnight + days * MS_PER_DAY).toISOString().slice(0, 10)
}

/**
 * A day-of-month ≤ 28 at least three days out, so moving it forward one whole
 * month never has to clamp (no run-in with a short February) and the date is
 * unambiguously "upcoming" rather than sitting right at today's boundary.
 */
function safeBaseDate(): string {
  for (let days = 3; days < 3 + 60; days++) {
    const candidate = isoDaysFromToday(days)
    if (Number(candidate.slice(8, 10)) <= 28) return candidate
  }
  throw new Error('could not find a safe base date within 60 days')
}

/** The same day one month later. Only valid for a `safeBaseDate()` result (day ≤ 28). */
function isoNextMonthSameDay(iso: string): string {
  const [year, month, day] = iso.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10)
}

test.beforeEach(({ baseURL }) => {
  assertBaseUrlIsLocal(baseURL)
})

/** Creates an account through the UI — every test here needs one to hang a rule off. */
async function createAccount(
  page: import('@playwright/test').Page,
  name: string,
  balance: string,
): Promise<void> {
  await gotoHydrated(page, '/accounts')
  const dialog = page.getByRole('dialog')
  await clickUntil(page.getByRole('button', { name: 'Add account' }), dialog)
  await page.locator('#account-name').fill(name)
  await page.locator('#account-balance').fill(balance)
  const row = page.getByRole('button', { name: `Edit ${name}` })
  await clickUntil(dialog.getByRole('button', { name: 'Add account' }), row)
  await expect(row).toBeVisible()
}

test.describe('creating a bill', () => {
  test('AC11: a bill on a known date drops the projected balance on that date', async ({
    emptyHouseholdPage: page,
  }) => {
    await createAccount(page, 'E2E Runway Checking', '500')

    // $700 due in 6 days against a $500 balance: a deterministic, negative
    // low point, which is also the strongest version of "the chart reflects
    // the rule" — not just a dip, but the specific figure and date.
    const dueDate = isoDaysFromToday(6)
    await gotoHydrated(page, '/recurring-items')
    const dialog = page.getByRole('dialog')
    await clickUntil(page.getByRole('button', { name: 'Add recurring item' }), dialog)
    await page.locator('#recurring-name').fill('E2E Rent')
    await page.locator('#recurring-amount').fill('700')
    await page.locator('#recurring-next-occurrence').fill(dueDate)
    const row = page.getByRole('button', { name: 'Edit E2E Rent' })
    await clickUntil(dialog.getByRole('button', { name: 'Add recurring item' }), row)
    await expect(row).toBeVisible()

    await gotoHydrated(page, '/')

    // The chart's own accessible summary states the lowest projected balance
    // and the date it falls on — see BurndownChart.vue's `summary`. This is
    // the actual acceptance criterion: the rule reaching a real projection,
    // not merely a row existing in a list.
    //
    // Compared as a boolean computed here, exactly as dashboard.spec.ts's
    // horizon test does, rather than asserted with `toHaveAttribute` against a
    // pattern: this label carries the lowest projected balance, and a failed
    // string-comparison assertion prints both the expected pattern and the
    // actual attribute into the CI log — which would put a balance in output
    // this suite is never allowed to put one in, CLAUDE.md says so without
    // exception. `expect.poll` also covers the label needing a beat to settle
    // after the navigation above.
    const chart = page.getByRole('img', { name: /Balance forecast/ })
    const expected = new RegExp(
      `Lowest projected balance ${MINUS}\\$200 on ${shortDate(dueDate)}.*balance goes negative`,
    )
    await expect
      .poll(async () => expected.test((await chart.getAttribute('aria-label')) ?? ''), {
        message: 'the chart did not report the expected low point on the expected date',
      })
      .toBe(true)
  })
})

test.describe('materialization', () => {
  test('AC10: creating a recurring item through the UI materializes occurrence rows', async ({
    emptyHouseholdPage: page,
  }) => {
    // Skipped rather than asserting against a stack this process cannot
    // reach — the surrounding UI assertions all still run without it, but
    // the database check below genuinely cannot.
    test.skip(LOCAL_STACK === null, 'needs the local Supabase stack to read occurrences')

    await createAccount(page, 'E2E Materialize Checking', '1000')

    const dueDate = isoDaysFromToday(6)
    await gotoHydrated(page, '/recurring-items')
    const dialog = page.getByRole('dialog')
    await clickUntil(page.getByRole('button', { name: 'Add recurring item' }), dialog)
    await page.locator('#recurring-name').fill('E2E Materialize Rent')
    await page.locator('#recurring-amount').fill('700')
    await page.locator('#recurring-next-occurrence').fill(dueDate)
    const row = page.getByRole('button', { name: 'Edit E2E Materialize Rent' })
    await clickUntil(dialog.getByRole('button', { name: 'Add recurring item' }), row)
    await expect(row).toBeVisible()

    // `saveRecurringItem` regenerates occurrences for the saved rule right
    // after the save that created it — see useRunwayData.ts. Polled rather
    // than asserted once: the RPC call happens after the row the UI already
    // waited on, not before it.
    const sql = adminSql()
    try {
      // Captured by the poll callback below, so the final assertion can
      // check *which* dates appeared, not merely that some row did.
      let dates: string[] = []
      await expect
        .poll(
          async () => {
            const rows = await sql<{ projected_date: string }[]>`
              select o.projected_date::text as projected_date
                from public.occurrences o
                join public.recurring_rules r on r.id = o.rule_id
               where r.name = 'E2E Materialize Rent'
               order by o.projected_date
            `
            dates = rows.map((r) => r.projected_date)
            return dates.length
          },
          { message: 'expected occurrence rows to appear for the newly created rule' },
        )
        .toBeGreaterThan(0)

      // The specific due date typed into the form is one of them — not just
      // that *some* row exists.
      expect(dates).toContain(dueDate)
    } finally {
      await sql.end()
    }
  })
})

test.describe('persistence', () => {
  test('AC1: a recurring item survives a full reload', async ({ emptyHouseholdPage: page }) => {
    await createAccount(page, 'E2E Reload Checking', '1000')

    await gotoHydrated(page, '/recurring-items')
    const dialog = page.getByRole('dialog')
    await clickUntil(page.getByRole('button', { name: 'Add recurring item' }), dialog)
    await page.locator('#recurring-name').fill('E2E Reload Rent')
    await page.locator('#recurring-amount').fill('50')
    const row = page.getByRole('button', { name: 'Edit E2E Reload Rent' })
    await clickUntil(dialog.getByRole('button', { name: 'Add recurring item' }), row)

    // The one assertion an in-memory store could not pass — the create above
    // proves the write; this proves it survived leaving the page entirely.
    await gotoHydrated(page, '/recurring-items')
    await expect(page.getByRole('button', { name: 'Edit E2E Reload Rent' })).toBeVisible()
  })
})

test.describe('ending a rule', () => {
  test('AC5: an ended rule renders "Ended" and the marker survives a reload', async ({
    emptyHouseholdPage: page,
  }) => {
    await createAccount(page, 'E2E Ending Checking', '1000')

    await gotoHydrated(page, '/recurring-items')
    const dialog = page.getByRole('dialog')
    await clickUntil(page.getByRole('button', { name: 'Add recurring item' }), dialog)
    await page.locator('#recurring-name').fill('E2E Ending Rent')
    await page.locator('#recurring-amount').fill('50')
    const row = page.getByRole('button', { name: 'Edit E2E Ending Rent' })
    await clickUntil(dialog.getByRole('button', { name: 'Add recurring item' }), row)
    // Scoped to a narrow text locator, not the whole row: the row also
    // renders the item's amount, and a failed `toContainText` on the whole
    // row would print that amount into the CI log on the way to explaining
    // the failure — CLAUDE.md's "never a balance in an assertion message"
    // rule allows no exception for a figure the test itself doesn't name.
    await expect(row.getByText('next', { exact: false })).toBeVisible()
    await expect(row.getByText('Ended', { exact: false })).toHaveCount(0)

    // Ending it: a last occurrence strictly before today means
    // nextOccurrenceOnOrAfter finds nothing from today forward.
    await clickUntil(row, dialog)
    await dialog.locator('#recurring-has-end').click()
    await dialog.locator('#recurring-ends-on').fill(isoDaysFromToday(-1))
    await dialog.getByRole('button', { name: 'Save changes' }).click()
    await expect(dialog).toHaveCount(0)

    await expect(row.getByText('Ended', { exact: false })).toBeVisible()
    // Not signalled by colour alone — the accessible name says so too.
    await expect(page.getByRole('button', { name: /^Edit E2E Ending Rent .*Ended/ })).toBeVisible()

    // AC5 is explicitly non-destructive: the row stays, editable, after reload.
    await gotoHydrated(page, '/recurring-items')
    await expect(row.getByText('Ended', { exact: false })).toBeVisible()
  })
})

test.describe("editing a rule's date", () => {
  test('moving a monthly item to the next month moves the date the app shows (issue #57 regression)', async ({
    emptyHouseholdPage: page,
  }) => {
    await createAccount(page, 'E2E Move Date Checking', '1000')

    const initialDate = safeBaseDate()
    const movedDate = isoNextMonthSameDay(initialDate)

    await gotoHydrated(page, '/recurring-items')
    const dialog = page.getByRole('dialog')
    await clickUntil(page.getByRole('button', { name: 'Add recurring item' }), dialog)
    await page.locator('#recurring-name').fill('E2E Move Date Rent')
    await page.locator('#recurring-amount').fill('50')
    await page.locator('#recurring-next-occurrence').fill(initialDate)
    const row = page.getByRole('button', { name: 'Edit E2E Move Date Rent' })
    await clickUntil(dialog.getByRole('button', { name: 'Add recurring item' }), row)
    // Text locator only, matching AC5's own idiom — never assert on the whole
    // row, which also renders the item's amount.
    await expect(row.getByText(`next ${shortDate(initialDate)}`, { exact: false })).toBeVisible()

    await clickUntil(row, dialog)
    await dialog.locator('#recurring-next-occurrence').fill(movedDate)
    await dialog.getByRole('button', { name: 'Save changes' }).click()
    await expect(dialog).toHaveCount(0)

    // The reported bug: this used to keep showing the old date everywhere.
    await expect(row.getByText(`next ${shortDate(movedDate)}`, { exact: false })).toBeVisible()
    await expect(row.getByText(`next ${shortDate(initialDate)}`, { exact: false })).toHaveCount(0)

    // Persists — not just a client-side optimistic update.
    await gotoHydrated(page, '/recurring-items')
    await expect(row.getByText(`next ${shortDate(movedDate)}`, { exact: false })).toBeVisible()
  })
})

/**
 * The first date on or after `iso` that falls on the 1st or the 15th — where a
 * `daysOfMonth: [1, 15]` rule anchored on `iso` first lands. Same whole-day UTC
 * arithmetic as `isoDaysFromToday`, for the same reason.
 */
function nextFirstOrFifteenth(iso: string): string {
  const MS_PER_DAY = 86_400_000
  const start = Date.parse(`${iso}T00:00:00Z`)
  for (let days = 0; days < 32; days++) {
    const candidate = new Date(start + days * MS_PER_DAY).toISOString().slice(0, 10)
    const day = Number(candidate.slice(8, 10))
    if (day === 1 || day === 15) return candidate
  }
  throw new Error('no 1st or 15th within 32 days')
}

/** Opens the cadence Select and picks `label`. */
async function pickCadence(
  dialog: import('@playwright/test').Locator,
  page: import('@playwright/test').Page,
  label: string,
): Promise<void> {
  const option = page.getByRole('option', { name: label, exact: true })
  await clickUntil(dialog.locator('#recurring-cadence'), option)
  await option.click()
  await expect(dialog.locator('#recurring-cadence')).toContainText(label)
}

test.describe('day sets and a start date (issue #61)', () => {
  test('a semi-monthly paycheck keeps its days and start date through a reload and an untouched save', async ({
    emptyHouseholdPage: page,
  }) => {
    await createAccount(page, 'E2E Semi Checking', '1000')

    const anchor = safeBaseDate()
    await gotoHydrated(page, '/recurring-items')
    const dialog = page.getByRole('dialog')
    await clickUntil(page.getByRole('button', { name: 'Add recurring item' }), dialog)
    await dialog.getByRole('tab', { name: 'Income' }).click()
    await page.locator('#recurring-name').fill('E2E Semi Pay')
    await page.locator('#recurring-amount').fill('100')
    await page.locator('#recurring-next-occurrence').fill(anchor)
    // Monthly is the default cadence, so the day-of-month picker is already up.
    await dialog.getByRole('button', { name: '1st', exact: true }).click()
    await dialog.getByRole('button', { name: '15th', exact: true }).click()
    await dialog.getByRole('checkbox', { name: 'This rule starts on a date' }).click()
    await dialog.locator('#recurring-starts-on').fill(anchor)

    const row = page.getByRole('button', { name: 'Edit E2E Semi Pay' })
    await clickUntil(dialog.getByRole('button', { name: 'Add recurring item' }), row)

    // The engine read the day set: the row's next date is the first 1st or
    // 15th on or after the anchor, not the anchor's own day. Text locator
    // only, never the whole row, which also renders the amount.
    const expectedNext = `next ${shortDate(nextFirstOrFifteenth(anchor))}`
    await expect(row.getByText(expectedNext, { exact: false })).toBeVisible()

    /** Reloads, reopens the row and checks every field issue #61 added. */
    async function expectStoredShape(): Promise<void> {
      await gotoHydrated(page, '/recurring-items')
      await expect(row.getByText(expectedNext, { exact: false })).toBeVisible()
      await clickUntil(row, dialog)
      await expect(dialog.getByRole('button', { name: '1st', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      await expect(dialog.getByRole('button', { name: '15th', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      await expect(dialog.getByRole('button', { name: '2nd', exact: true })).toHaveAttribute(
        'aria-pressed',
        'false',
      )
      await expect(
        dialog.getByRole('checkbox', { name: 'This rule starts on a date' }),
      ).toBeChecked()
      await expect(dialog.locator('#recurring-starts-on')).toHaveValue(anchor)
    }

    // A full reload refetches from the database: this is the round trip.
    await expectStoredShape()

    // Saved again with nothing touched — the e5767a6 failure shape, where an
    // unrelated save nulled these fields.
    await dialog.getByRole('button', { name: 'Save changes' }).click()
    await expect(dialog).toHaveCount(0)
    await expectStoredShape()
  })

  test('weekdays round-trip, and changing cadence drops the day set instead of failing the save', async ({
    emptyHouseholdPage: page,
  }) => {
    await createAccount(page, 'E2E Weekly Checking', '1000')

    await gotoHydrated(page, '/recurring-items')
    const dialog = page.getByRole('dialog')
    await clickUntil(page.getByRole('button', { name: 'Add recurring item' }), dialog)
    await page.locator('#recurring-name').fill('E2E Twice Weekly')
    await page.locator('#recurring-amount').fill('20')
    await pickCadence(dialog, page, 'Weekly')
    await dialog.getByRole('button', { name: 'Monday', exact: true }).click()
    await dialog.getByRole('button', { name: 'Thursday', exact: true }).click()

    const row = page.getByRole('button', { name: 'Edit E2E Twice Weekly' })
    await clickUntil(dialog.getByRole('button', { name: 'Add recurring item' }), row)

    await gotoHydrated(page, '/recurring-items')
    await clickUntil(row, dialog)
    for (const [weekday, pressed] of [
      ['Monday', 'true'],
      ['Tuesday', 'false'],
      ['Thursday', 'true'],
    ] as const) {
      await expect(dialog.getByRole('button', { name: weekday, exact: true })).toHaveAttribute(
        'aria-pressed',
        pressed,
      )
    }

    // `days_of_week` on a monthly rule is a check violation. Before issue #61
    // the editor carried a stored day set through a cadence change, so this
    // save failed with a connection error; now only the visible picker's
    // selection is sent.
    await pickCadence(dialog, page, 'Monthly')
    await expect(dialog.getByRole('button', { name: 'Monday', exact: true })).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Save changes' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(row.getByText('Monthly', { exact: false })).toBeVisible()

    // And the weekday set really is gone, not merely hidden.
    await gotoHydrated(page, '/recurring-items')
    await clickUntil(row, dialog)
    await pickCadence(dialog, page, 'Weekly')
    await expect(dialog.getByRole('button', { name: 'Monday', exact: true })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
  })
})

test.describe('moving an item to another account (issue #69)', () => {
  test('future occurrences move to the new account and the past stays where it was', async ({
    emptyHouseholdPage: page,
  }) => {
    await createAccount(page, 'E2E Move From', '1000')
    await createAccount(page, 'E2E Move To', '1000')

    // A week back on a two-week cycle: one occurrence behind today, the next a
    // week ahead, and none left on the old account once the item moves.
    const anchor = isoDaysFromToday(-7)
    const nextDate = isoDaysFromToday(7)
    await gotoHydrated(page, '/recurring-items')
    const dialog = page.getByRole('dialog')
    await clickUntil(page.getByRole('button', { name: 'Add recurring item' }), dialog)
    await page.locator('#recurring-name').fill('E2E Mover')
    await page.locator('#recurring-amount').fill('50')
    await pickCadence(dialog, page, 'Biweekly')
    await page.locator('#recurring-next-occurrence').fill(anchor)
    // The live row, not the ended one: a row's name goes on to say its schedule.
    const live = page.getByRole('button', { name: /^Edit E2E Mover .*next/ })
    await clickUntil(dialog.getByRole('button', { name: 'Add recurring item' }), live)

    await clickUntil(live, dialog)
    const moveButton = dialog.getByRole('button', { name: 'Move to another account' })

    // Unsaved edits block the move, and say so, rather than being dropped by it.
    await dialog.locator('#recurring-name').fill('E2E Mover renamed')
    await expect(moveButton).toBeDisabled()
    await expect(dialog.getByText('Save your changes before moving this item.')).toBeVisible()
    await dialog.locator('#recurring-name').fill('E2E Mover')
    await expect(moveButton).toBeEnabled()

    await moveButton.click()
    await expect(dialog.getByRole('heading', { name: 'Move E2E Mover' })).toBeVisible()
    // Focus follows the step instead of falling back to the page.
    const account = dialog.locator('#recurring-move-account')
    await expect(account).toBeFocused()
    await expect(account).toContainText('E2E Move To')

    // A date before today would rewrite the past.
    const from = dialog.locator('#recurring-move-from')
    const submit = dialog.getByRole('button', { name: 'Move item' })
    await from.fill(isoDaysFromToday(-1))
    await expect(dialog.getByText("The move can't start before today.")).toBeVisible()
    await expect(submit).toBeDisabled()

    // Mid-cycle: not an occurrence, so the biweekly phase has to survive it.
    await from.fill(isoDaysFromToday(3))
    await expect(
      dialog.getByText(`${shortDate(nextDate)} will be the first one on E2E Move To.`, {
        exact: false,
      }),
    ).toBeVisible()
    await submit.click()
    await expect(dialog).toHaveCount(0)

    /** One live row on the new account, one ended row on the old. */
    async function expectMoved(): Promise<void> {
      await expect(live.getByText('E2E Move To', { exact: false })).toBeVisible()
      await expect(live.getByText(`next ${shortDate(nextDate)}`, { exact: false })).toBeVisible()
      await expect(
        page
          .getByRole('button', { name: /^Edit E2E Mover .*Ended/ })
          .getByText('E2E Move From', { exact: false }),
      ).toBeVisible()
    }
    await expectMoved()
    await gotoHydrated(page, '/recurring-items')
    await expectMoved()
  })

  test('an item with nowhere to go says why it cannot be moved', async ({
    emptyHouseholdPage: page,
  }) => {
    await createAccount(page, 'E2E Only Account', '1000')
    await gotoHydrated(page, '/recurring-items')
    const dialog = page.getByRole('dialog')
    await clickUntil(page.getByRole('button', { name: 'Add recurring item' }), dialog)
    await page.locator('#recurring-name').fill('E2E Stays Put')
    await page.locator('#recurring-amount').fill('50')
    const row = page.getByRole('button', { name: 'Edit E2E Stays Put' })
    await clickUntil(dialog.getByRole('button', { name: 'Add recurring item' }), row)

    await clickUntil(row, dialog)
    await expect(dialog.getByRole('button', { name: 'Move to another account' })).toBeDisabled()
    await expect(
      dialog.getByText('Add another account to be able to move this item.'),
    ).toBeVisible()
  })
})
