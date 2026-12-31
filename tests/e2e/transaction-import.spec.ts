/**
 * Importing a bank file, end to end (issue #22): choose it, match a CSV's
 * columns, check the preview, import, and see the forecast start from it.
 *
 * Every file is synthetic and built here, dated around the real today because
 * that is what the app measures against.
 */

import type { Page } from '@playwright/test'
import { addDays, type IsoDate } from '../../domain/dates'
import { assertBaseUrlIsLocal, clickUntil, expect, gotoHydrated, test } from './fixtures'

test.beforeEach(({ baseURL }) => {
  assertBaseUrlIsLocal(baseURL)
})

/** The browser's own day, which is what the app calls today. */
const todayIn = (page: Page): Promise<IsoDate> =>
  page.evaluate(() => new Intl.DateTimeFormat('en-CA').format(new Date()))

const dialog = (page: Page) => page.getByRole('dialog')

async function addAccount(page: Page): Promise<void> {
  await gotoHydrated(page, '/accounts')
  await clickUntil(page.getByRole('button', { name: 'Add account' }), dialog(page))
  await page.locator('#account-name').fill('E2E Checking')
  await page.locator('#account-balance').fill('1000')
  await page.locator('#account-as-of').fill(addDays(await todayIn(page), -10))
  await dialog(page).getByRole('button', { name: 'Add account' }).click()
  await expect(page.getByRole('button', { name: 'Edit E2E Checking' })).toContainText('$1,000')
}

async function chooseFile(page: Page, name: string, text: string): Promise<void> {
  await clickUntil(page.getByRole('button', { name: 'Import transactions' }), dialog(page))
  await page
    .locator('#import-file')
    .setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(text) })
}

const next = (page: Page) => dialog(page).getByRole('button', { name: 'Continue' }).click()

/** Waits for the dialog to go, or reopening it would find the one still leaving. */
async function finish(page: Page): Promise<void> {
  await dialog(page).getByRole('button', { name: 'Done' }).click()
  await expect(dialog(page)).toBeHidden()
}

test.describe('importing a bank file', () => {
  test('imports a CSV once, however many times it is chosen', async ({
    emptyHouseholdPage: page,
  }) => {
    await addAccount(page)
    const today = await todayIn(page)
    const csv = [
      'Posting Date,Description,Amount,Balance',
      `${addDays(today, -3)},Coffee,-4.50,995.50`,
      `${addDays(today, -2)},Paycheck,1500.00,2495.50`,
      `${addDays(today, -1)},Rent,-1200.00,1295.50`,
    ].join('\n')

    await chooseFile(page, 'activity.csv', csv)
    await next(page)
    await expect(dialog(page)).toContainText('Match the columns')
    await expect(dialog(page).getByRole('listitem').first()).toContainText('Coffee')
    await next(page)
    await expect(dialog(page)).toContainText('3 new transactions for E2E Checking')
    await dialog(page).getByRole('button', { name: 'Import', exact: true }).click()
    await expect(dialog(page)).toContainText('Added 3 transactions to E2E Checking')
    await finish(page)
    await expect(page.getByRole('button', { name: 'Edit E2E Checking' })).toContainText('$1,296')

    await chooseFile(page, 'activity (1).csv', csv)
    await next(page)
    await next(page)
    await expect(dialog(page)).toContainText('3 transactions already here, skipped')
    await expect(dialog(page)).toContainText('0 new transactions')
  })

  test('asks before adding a transaction that may already be here', async ({
    emptyHouseholdPage: page,
  }) => {
    await addAccount(page)
    const day = addDays(await todayIn(page), -2)
    await chooseFile(page, 'activity.csv', `Date,Description,Amount\n${day},Coffee shop,-4.50`)
    await next(page)
    await next(page)
    await dialog(page).getByRole('button', { name: 'Import', exact: true }).click()
    await finish(page)

    // The same purchase as the bank's OFX file words it, and one more.
    const compact = day.replaceAll('-', '')
    const entry = (id: string, name: string, amount: string) =>
      `<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>${compact}<TRNAMT>${amount}<FITID>${id}<NAME>${name}</STMTTRN>`
    await chooseFile(
      page,
      'activity.ofx',
      `OFXHEADER:100\n\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD
       <BANKACCTFROM><ACCTID>0000001234</BANKACCTFROM>
       <BANKTRANLIST><DTSTART>${compact}<DTEND>${compact}
       ${entry('1', 'COFFEE SHOP 0042', '-4.50')}${entry('2', 'BOOKS', '-20.00')}
       </BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`,
    )
    await next(page)
    await expect(dialog(page)).toContainText('1 new transaction for E2E Checking')
    await expect(dialog(page)).toContainText('1 possible duplicate')
    await dialog(page)
      .getByRole('checkbox', { name: /COFFEE SHOP 0042/ })
      .check()
    await dialog(page).getByRole('button', { name: 'Import', exact: true }).click()
    await expect(dialog(page)).toContainText('Added 2 transactions')
  })

  test('says what is wrong with a file it cannot use, and goes no further', async ({
    emptyHouseholdPage: page,
  }) => {
    await addAccount(page)
    await chooseFile(page, 'statement.pdf', '%PDF-1.7')
    await expect(dialog(page)).toContainText('This is a PDF')
    await expect(dialog(page).getByRole('button', { name: 'Continue' })).toBeDisabled()

    // Rows that can't be read stop the import until the person says otherwise.
    const day = addDays(await todayIn(page), -2)
    await page.locator('#import-file').setInputFiles({
      name: 'activity.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(`Date,Description,Amount\n${day},Coffee,-4.50\nPending,Gas,-30.00`),
    })
    await next(page)
    await expect(dialog(page)).toContainText("1 row can't be read")
    await expect(dialog(page)).toContainText('Line 3')
    const proceed = dialog(page).getByRole('button', { name: 'Continue' })
    await expect(proceed).toBeDisabled()
    await dialog(page)
      .getByRole('checkbox', { name: /Import the other rows/ })
      .check()
    await expect(proceed).toBeEnabled()
  })
})
