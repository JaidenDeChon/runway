/**
 * The advice on which bills to move, from the database to the dashboard.
 *
 * `domain/bill-move.test.ts` proves the choice of bills and
 * `app/lib/bill-move.test.ts` the wording. This is the two joined up, on the
 * three seeded households that are short only until payday. The plain alert for a
 * household that no move would help is in `dashboard-states.spec.ts`.
 *
 * Read-only: nothing here writes.
 */

import { USER_E, USER_F, USER_G } from '../support/database'
import {
  assertBaseUrlIsLocal,
  expect,
  gotoHydrated,
  installSession,
  mintBrowserSession,
  requireStackOrSkip,
  test,
} from './fixtures'

const HOUSEHOLDS = [
  {
    user: USER_E,
    heading: 'Rent is going to put you below your minimum threshold',
    advice: 'We recommend moving Rent to after your next payday',
  },
  {
    user: USER_F,
    heading: 'Rent and 1 other are going to put you below your minimum threshold',
    advice: 'We recommend moving Rent and Internet to after your next payday',
  },
  {
    user: USER_G,
    heading: 'Rent and 2 others are going to put you below your minimum threshold',
    advice: 'We recommend moving Rent, Internet, and Electric to after your next payday',
  },
] as const

test.beforeEach(({ baseURL }) => {
  assertBaseUrlIsLocal(baseURL)
})

for (const { user, heading, advice } of HOUSEHOLDS) {
  test(`says: ${heading}`, async ({ page, context, baseURL }) => {
    requireStackOrSkip()
    await installSession(context, baseURL, await mintBrowserSession(user))
    await gotoHydrated(page, '/')

    const alert = page.getByRole('alert').filter({ hasText: heading })
    await expect(alert.getByText(heading, { exact: true })).toBeVisible()
    await expect(alert.getByText(advice, { exact: true })).toBeVisible()
    await expect(page.getByText(/Projected to dip/)).toHaveCount(0)
  })
}
