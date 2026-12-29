/**
 * The automated half of issue #20.
 *
 * Runs axe over every screen, dialog and verdict, in both themes and at both
 * sizes, and checks the things axe has no rule for: how big a touch target is,
 * whether the keyboard can pass the menu, whether the chart can be read without
 * seeing it, and whether motion stops when asked to.
 *
 * What no tool can judge, such as whether the words make sense read aloud, is
 * in docs/accessibility.md with the devices it still has to be tried on.
 */

import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { COLOR_MODE_STORAGE_KEY } from '../../app/lib/color-mode'
import { assertBaseUrlIsLocal, clickUntil, expect, gotoHydrated, test } from './fixtures'

const THEMES = ['light', 'dark'] as const
type Theme = (typeof THEMES)[number]

/** WCAG 2.2 A and AA, plus axe's own advice on landmarks and headings. */
const RULES = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']

/** The touch minimum `app/lib/field.ts` explains. */
const MIN_TOUCH_PX = 44

test.beforeEach(({ baseURL }) => {
  assertBaseUrlIsLocal(baseURL)
})

async function useTheme(page: Page, theme: Theme): Promise<void> {
  // Reduced motion as well, so nothing is measured halfway through a fade.
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
  await page.addInitScript(([key, mode]) => localStorage.setItem(key, mode), [
    COLOR_MODE_STORAGE_KEY,
    theme,
  ] as const)
}

/** Fails with each rule broken and where, not with axe's whole report. */
async function expectAccessible(page: Page, where: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).withTags(RULES).analyze()
  const found = violations.flatMap(({ id, nodes }) =>
    nodes.map(({ target, failureSummary }) => `${id} at ${target.join(' ')}: ${failureSummary}`),
  )
  expect.soft(found, where).toEqual([])
}

const dialog = (page: Page) => page.getByRole('dialog')
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name }).first()

for (const theme of THEMES) {
  test.describe(`axe, ${theme}`, () => {
    test.beforeEach(({ page }) => useTheme(page, theme))

    test('the screens before sign-in', async ({ page }) => {
      for (const path of ['/sign-in', '/sign-up', '/forgot-password', '/auth/error']) {
        await gotoHydrated(page, path)
        await expectAccessible(page, path)
      }
    })

    test('every screen, with a household', async ({ authenticatedPage: page }) => {
      for (const path of ['/', '/accounts', '/recurring-items', '/will-i-make-it']) {
        await gotoHydrated(page, path)
        await expect(page.getByRole('heading').first()).toBeVisible()
        await expectAccessible(page, path)
      }
    })

    test('the dashboard with its table, a preview and an open day', async ({
      authenticatedPage: page,
    }) => {
      await gotoHydrated(page, '/')
      await clickUntil(button(page, 'View as table'), page.getByRole('table'))
      await expectAccessible(page, 'forecast table')

      await page.getByRole('switch', { name: 'What-if mode' }).click()
      await expect(page.getByText('Previewing what-if')).toBeVisible()
      await expectAccessible(page, 'what-if preview')

      await clickUntil(button(page, 'Chart display settings'), dialog(page))
      await expectAccessible(page, 'chart display')
    })

    test('every editor', async ({ authenticatedPage: page }) => {
      const editors = [
        ['/accounts', /^Edit Checking/],
        ['/accounts', 'Add account'],
        ['/accounts', 'Import transactions'],
        ['/recurring-items', /^Edit Paycheck/],
        ['/recurring-items', 'Add recurring item'],
      ] as const
      for (const [path, name] of editors) {
        await gotoHydrated(page, path)
        // The page's desktop and phone buttons share a name; one is hidden.
        const opener = page.getByRole('button', { name }).filter({ visible: true }).first()
        await clickUntil(opener, dialog(page))
        await expectAccessible(page, `${path}: ${name}`)
      }
      await gotoHydrated(page, '/recurring-items')
      await clickUntil(button(page, /^Edit Paycheck/), dialog(page))
      await dialog(page).getByRole('button', { name: 'Move to another account' }).click()
      await expectAccessible(page, 'moving a recurring item')
    })

    test('a household that comes up short', async ({ shortHouseholdPage: page }) => {
      for (const path of ['/', '/will-i-make-it']) {
        await gotoHydrated(page, path)
        await expect(page.locator('[data-slot=badge]').first()).toBeVisible()
        await expectAccessible(page, `${path}, short`)
      }
    })

    test('a household with nothing in it yet', async ({ emptyHouseholdPage: page }) => {
      for (const path of ['/', '/accounts', '/recurring-items', '/will-i-make-it', '/first-run']) {
        await gotoHydrated(page, path)
        await expectAccessible(page, `${path}, empty`)
      }
    })
  })
}

interface SmallTarget {
  readonly name: string
  readonly width: number
  readonly height: number
}

/**
 * Controls whose touch area is under the minimum. A `::after` stretched past a
 * small control's edges counts, and a control inside a bigger label or field
 * takes that one's size, since a tap anywhere on either reaches it. A link in
 * the middle of a sentence is exempt, as WCAG has it.
 */
function smallTargets(page: Page): Promise<SmallTarget[]> {
  return page.evaluate((minimum) => {
    const CONTROLS =
      'button, a[href], input, select, textarea, [role=checkbox], [role=radio], [role=switch], [role=slider]'
    const stretched = (style: CSSStyleDeclaration, side: 'top' | 'right' | 'bottom' | 'left') =>
      style.content !== 'none' && style.position === 'absolute'
        ? Math.max(0, -Number.parseFloat(style[side]) || 0)
        : 0
    const isInSentence = (control: Element) =>
      control.matches('p a') && control.parentElement?.textContent !== control.textContent
    return [...document.querySelectorAll(CONTROLS)]
      .filter((control) => control.checkVisibility({ visibilityProperty: true }))
      .filter((control) => !control.closest('[inert], [aria-hidden=true], .sr-only'))
      .filter((control) => !isInSentence(control))
      .map((control) => {
        const surface = control.closest('label, [data-slot=money-field]') ?? control
        const box = surface.getBoundingClientRect()
        const after = getComputedStyle(control, '::after')
        return {
          name: control.getAttribute('aria-label') || control.id || control.textContent || '',
          width: Math.round(box.width + stretched(after, 'left') + stretched(after, 'right')),
          height: Math.round(box.height + stretched(after, 'top') + stretched(after, 'bottom')),
        }
      })
      .filter(({ width, height }) => width < minimum || height < minimum)
  }, MIN_TOUCH_PX)
}

test.describe('touch targets', () => {
  test.beforeEach(({ isMobile }) => {
    test.skip(!isMobile, 'a pointer needs no 44px target')
  })

  test('are at least 44px on every screen and in every editor', async ({
    authenticatedPage: page,
  }) => {
    for (const path of ['/', '/accounts', '/recurring-items', '/will-i-make-it', '/first-run']) {
      await gotoHydrated(page, path)
      expect.soft(await smallTargets(page), path).toEqual([])
    }
    for (const [path, name] of [
      ['/', 'Chart display settings'],
      ['/accounts', /^Edit Checking/],
      ['/accounts', 'Import transactions'],
      ['/recurring-items', /^Edit Paycheck/],
    ] as const) {
      await gotoHydrated(page, path)
      const opener = page.getByRole('button', { name }).filter({ visible: true }).first()
      await clickUntil(opener, dialog(page))
      expect.soft(await smallTargets(page), `${path}: ${name}`).toEqual([])
    }
  })

  test('are at least 44px before sign-in', async ({ page }) => {
    for (const path of ['/sign-in', '/sign-up', '/forgot-password']) {
      await gotoHydrated(page, path)
      expect.soft(await smallTargets(page), path).toEqual([])
    }
  })
})

test('the keyboard can go straight to the content', async ({ authenticatedPage: page }) => {
  await gotoHydrated(page, '/accounts')
  await page.keyboard.press('Tab')
  const skip = page.getByRole('link', { name: 'Skip to content' })
  await expect(skip).toBeFocused()
  await expect(skip).toBeInViewport()
  await page.keyboard.press('Enter')
  await expect(page.locator('#content')).toBeFocused()
})

test("a row reads out its figures, not only the item's name", async ({
  authenticatedPage: page,
}) => {
  await gotoHydrated(page, '/accounts')
  await expect(button(page, /^Edit Checking.*Balance as of.*\$[\d,]+/)).toBeVisible()
})

test('the forecast can be read as a table that agrees with the chart', async ({
  authenticatedPage: page,
}) => {
  await gotoHydrated(page, '/')
  const chart = page.getByRole('img', { name: /^Balance forecast/ })
  const days = await chart.locator('[data-day]').count()
  // What the arrow keys read out for today is what the table has to say too.
  await chart.focus()
  const spoken = await page.locator('[aria-live=polite]').filter({ hasText: 'Today' }).innerText()

  await clickUntil(button(page, 'View as table'), page.getByRole('table'))
  await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(days)
  const today = page.getByRole('row').filter({ hasText: 'Today' })
  await expect(today).toBeInViewport()
  const balances = spoken.match(/−?\$[\d,]+(?=[,.] )/g) ?? []
  expect(balances.length).toBeGreaterThan(0)
  // As a boolean, so a failure can't print a balance into the log.
  const row = await today.innerText()
  expect(balances.every((balance) => row.includes(balance))).toBe(true)

  await button(page, 'View as chart').click()
  await expect(chart).toBeVisible()
})

test('nothing moves when the device asks for less motion', async ({ authenticatedPage: page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await gotoHydrated(page, '/accounts')
  await clickUntil(button(page, /^Edit Checking/), dialog(page))
  const longest = await dialog(page).evaluate((element) => {
    const { animationDuration, transitionDuration } = getComputedStyle(element)
    return Math.max(...[animationDuration, transitionDuration].map(Number.parseFloat))
  })
  expect(longest).toBeLessThanOrEqual(0.001)
})
