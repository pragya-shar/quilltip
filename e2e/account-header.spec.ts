import { expect, type Locator, type Page } from '@playwright/test'
import { test } from './auth/test'
import { holdPageScripts, reactAttached } from './helpers/held-page-scripts'

// The account menu still ships on the dashboard. Sign in to the local test
// account before reloading the server-rendered header for each interaction.
const MENU_PAGE = '/dashboard/stats'
test.skip(!process.env.AUTH_E2E_EMAIL, 'Requires the local auth runner')
test.use({ trace: 'off' })

test.beforeEach(async ({ page }) => {
  await page.goto('/signin?returnTo=%2Fdashboard%2Fstats')
  await page
    .getByLabel('Email', { exact: true })
    .fill(process.env.AUTH_E2E_EMAIL!)
  await page
    .getByLabel('Password', { exact: true })
    .fill(process.env.AUTH_E2E_PASSWORD!)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(
    page.locator('.account-stats:not([role="status"]) h1')
  ).toBeVisible({ timeout: 15_000 })
})

/** Resolves when the element's transitions and animations have finished. */
const settled = (page: Page, selector: string) =>
  page
    .locator(selector)
    .evaluate((element) =>
      Promise.all(
        element.getAnimations().map((animation) => animation.finished)
      )
    )

test.describe('mobile menu before the page scripts run', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true })

  test('a tap opens the menu, and the scripts take it over without a second toggle', async ({
    page,
  }) => {
    const release = await holdPageScripts(page)
    await page.goto(MENU_PAGE, { waitUntil: 'domcontentloaded' })
    const trigger = page.getByRole('button', { name: 'Open navigation menu' })
    const dialog = page.getByRole('dialog', { name: 'Find your way' })
    await expect(trigger).toBeVisible()
    expect(await reactAttached(page, '.app-menu-trigger')).toBe(false)

    await trigger.tap()
    await expect(dialog).toBeVisible({ timeout: 1000 })
    await expect(
      dialog.getByRole('link', { name: 'Articles', exact: true })
    ).toBeVisible()
    // A repeated activation of the button (a second press, or one the
    // scripts replay) leaves it open: the button only opens the menu.
    await trigger.evaluate((button: HTMLButtonElement) => button.click())
    await expect(dialog).toBeVisible()
    await settled(page, 'dialog.app-mobile-menu')
    const before = await dialog.boundingBox()

    release()
    // The scripts take over the open menu as a modal dialog.
    await expect(page.locator('.app-menu-trigger')).toHaveAttribute(
      'aria-expanded',
      'true'
    )
    await expect(dialog).toBeVisible()
    expect(await dialog.evaluate((element) => element.matches(':modal'))).toBe(
      true
    )
    await settled(page, 'dialog.app-mobile-menu')
    expect(await dialog.boundingBox()).toEqual(before)
    await expect(
      dialog.getByRole('button', { name: 'Close', exact: true })
    ).toBeFocused()

    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(trigger).toBeFocused()
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')

    // After the takeover, a tap opens the modal dialog directly.
    await trigger.tap()
    await expect(dialog).toBeVisible()
    expect(await dialog.evaluate((element) => element.matches(':modal'))).toBe(
      true
    )
    await dialog.getByRole('button', { name: 'Close', exact: true }).tap()
    await expect(dialog).toBeHidden()
  })

  test('a menu opened before the scripts stays open when React renders the page again', async ({
    page,
  }) => {
    const release = await holdPageScripts(page)
    await page.goto(MENU_PAGE, { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: 'Open navigation menu' }).tap()
    const dialog = page.getByRole('dialog', { name: 'Find your way' })
    await expect(dialog).toBeVisible({ timeout: 1000 })
    // Taking the open sheet out of the server HTML makes React render the
    // page again, as it sometimes does under load.
    await page
      .locator('dialog.app-mobile-menu')
      .evaluate((menu) => menu.remove())

    release()
    await expect(page.locator('.app-menu-trigger')).toHaveAttribute(
      'aria-expanded',
      'true'
    )
    await expect(dialog).toBeVisible()
    expect(await dialog.evaluate((element) => element.matches(':modal'))).toBe(
      true
    )
  })

  test('a menu React renders again in the same moment as the tap stays open', async ({
    page,
  }) => {
    // The open is recorded as the popover opens, not a task later: here the
    // sheet leaves the page in the same task as the tap, before the browser
    // reports the open with a toggle event (#658).
    const release = await holdPageScripts(page)
    await page.goto(MENU_PAGE, { waitUntil: 'domcontentloaded' })
    await page.evaluate(() => {
      document.querySelector<HTMLButtonElement>('.app-menu-trigger')!.click()
      document.querySelector('dialog.app-mobile-menu')!.remove()
    })
    release()
    const dialog = page.getByRole('dialog', { name: 'Find your way' })
    await expect(page.locator('.app-menu-trigger')).toHaveAttribute(
      'aria-expanded',
      'true'
    )
    await expect(dialog).toBeVisible()
    expect(await dialog.evaluate((element) => element.matches(':modal'))).toBe(
      true
    )
  })

  test('a menu closed in the same moment as React renders again stays closed', async ({
    page,
  }) => {
    // The close is recorded as the popover closes, not a task later: a sheet
    // closed and removed in one task must not open again (#658).
    const release = await holdPageScripts(page)
    await page.goto(MENU_PAGE, { waitUntil: 'domcontentloaded' })
    const trigger = page.locator('.app-menu-trigger')
    await page.getByRole('button', { name: 'Open navigation menu' }).tap()
    await expect(
      page.getByRole('dialog', { name: 'Find your way' })
    ).toBeVisible({ timeout: 1000 })
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as { __earlyMenu?: string }).__earlyMenu
        )
      )
      .toBe('open')
    await page.evaluate(() => {
      const menu = document.querySelector<HTMLDialogElement>(
        'dialog.app-mobile-menu'
      )!
      menu.hidePopover()
      menu.remove()
    })
    release()
    // The takeover has read the record once the record says `done`.
    await page.waitForFunction(
      () =>
        (window as unknown as { __earlyMenu?: string }).__earlyMenu === 'done'
    )
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(page.locator('dialog.app-mobile-menu')).toBeHidden()
  })

  test('the close button and the backdrop close the menu before the scripts run', async ({
    page,
  }) => {
    await holdPageScripts(page)
    await page.goto(MENU_PAGE, { waitUntil: 'domcontentloaded' })
    const trigger = page.getByRole('button', { name: 'Open navigation menu' })
    const dialog = page.getByRole('dialog', { name: 'Find your way' })
    await trigger.tap()
    await expect(dialog).toBeVisible({ timeout: 1000 })
    await dialog.getByRole('button', { name: 'Close', exact: true }).tap()
    await expect(dialog).toBeHidden()
    await trigger.tap()
    await expect(dialog).toBeVisible({ timeout: 1000 })
    await page.mouse.click(20, 400)
    await expect(dialog).toBeHidden()
  })

  test('before the scripts run, Tab out of the menu closes it', async ({
    page,
    browserName,
  }) => {
    // WebKit moves Tab between links only with a system setting turned on.
    test.skip(
      browserName === 'webkit',
      'WebKit does not Tab to links by default'
    )
    await holdPageScripts(page)
    await page.goto(MENU_PAGE, { waitUntil: 'domcontentloaded' })
    const trigger = page.getByRole('button', { name: 'Open navigation menu' })
    const dialog = page.getByRole('dialog', { name: 'Find your way' })
    await trigger.focus()
    await page.keyboard.press('Enter')
    await expect(dialog).toBeVisible({ timeout: 1000 })
    let inside = true
    for (let step = 0; step < 20 && inside; step++) {
      await page.keyboard.press('Tab')
      inside = await dialog.evaluate((element) =>
        element.contains(document.activeElement)
      )
    }
    expect(inside).toBe(false)
    // Focus never rests on a link the sheet covers.
    await expect(dialog).toBeHidden()
  })

  test('the menu opens without motion when the reader asks for reduced motion', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await holdPageScripts(page)
    await page.goto(MENU_PAGE, { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: 'Open navigation menu' }).tap()
    const dialog = page.getByRole('dialog', { name: 'Find your way' })
    await expect(dialog).toBeVisible({ timeout: 1000 })
    const motion = await dialog.evaluate((element) => ({
      translate: getComputedStyle(element).translate,
      animations: element.getAnimations().length,
    }))
    expect(motion).toEqual({ translate: 'none', animations: 0 })
  })
})

/** WCAG contrast of two `rgb()` colours. */
function contrast(a: string, b: string) {
  const luminance = (rgb: string) => {
    const [r, g, bl] = rgb
      .match(/[\d.]+/g)!
      .slice(0, 3)
      .map((value) => {
        const c = Number(value) / 255
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
      })
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!
  }
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

/** The icon colour, the surface behind it, and the focus ring's colour. */
async function themeButtonColours(button: Locator) {
  return button.evaluate((element) => {
    let surface = element as Element | null
    let background = 'rgba(0, 0, 0, 0)'
    while (surface) {
      background = getComputedStyle(surface).backgroundColor
      if (!/rgba\(.*,\s*0\)$/.test(background) && background !== 'transparent')
        break
      surface = surface.parentElement
    }
    const icon = element.querySelector('svg')!
    const style = getComputedStyle(element)
    // An outline, or a box-shadow ring (the button's own focus style).
    const shadowRing = style.boxShadow
      .split(/,(?![^(]*\))/)
      .map((shadow) => shadow.trim())
      .find(
        (shadow) => !/^rgba\([^)]*,\s*0\)/.test(shadow) && shadow !== 'none'
      )
    const ring =
      style.outlineStyle !== 'none'
        ? style.outlineColor
        : (shadowRing?.match(/rgba?\([^)]*\)/)?.[0] ?? null)
    return {
      focusVisible: element.matches(':focus-visible'),
      icon: getComputedStyle(icon).color,
      background,
      ring,
    }
  })
}

for (const width of [375, 1440]) {
  test(`#667 the theme button reads on the chrome in dark appearance at ${width}px`, async ({
    page,
    browserName,
  }) => {
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.setViewportSize({ width, height: 900 })
    await page.goto(MENU_PAGE)
    if (width === 375)
      await page.getByRole('button', { name: 'Open navigation menu' }).click()
    const button = page.getByRole('button', { name: 'Switch to light mode' })
    await expect(button).toBeVisible()
    // Reach it by keyboard, so the focus ring shows (WebKit tabs to links
    // and buttons with Alt+Tab).
    const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab'
    for (let i = 0; i < 40; i++) {
      if (await button.evaluate((b) => b === document.activeElement)) break
      await page.keyboard.press(tab)
    }
    const colours = await themeButtonColours(button)
    expect(
      {
        focusVisible: colours.focusVisible,
        icon: contrast(colours.icon, colours.background) >= 3,
        ring:
          colours.ring !== null &&
          contrast(colours.ring, colours.background) >= 3,
      },
      JSON.stringify(colours)
    ).toEqual({ focusVisible: true, icon: true, ring: true })
  })
}
