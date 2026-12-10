import { holdLazyPart } from './helpers/lazyParts'
import { PRESS_HOLD_MS } from '../system/pressGuard'
import { expect, test, type Locator, type Page } from '@playwright/test'
import {
  auditControlContrast,
  auditHitAreas,
  auditTextContrast,
  horizontalOverflow,
} from './helpers/systemAudit'

// The design system gallery (e2e/fixtures/system), in every project of its
// config: 390 with touch, 768 with touch, 1440, in Chromium and WebKit.
// Input is real: taps where the context has touch, pointer clicks
// elsewhere, keys from the keyboard. No synthetic events, no `force`.

test.skip(
  !process.env.SYSTEM_FIXTURES,
  'Needs the design system fixture server (bun run test:e2e:fixtures --suite system)'
)

const hasTouch = () => Boolean(test.info().project.use.hasTouch)

/** A finger on touch projects, the pointer elsewhere. */
async function press(_page: Page, target: Locator) {
  if (hasTouch()) await target.tap()
  else await target.click()
}

/** Tab, with WebKit's option that includes links (as Safari's setting does). */
function tabKey(page: Page) {
  return page.context().browser()?.browserType().name() === 'webkit'
    ? 'Alt+Tab'
    : 'Tab'
}

async function open(page: Page, path = '/') {
  await page.goto(path)
  await expect(page.locator('.qt-shell')).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}

const liveTip = (page: Page) =>
  page.getByRole('group', { name: 'Tip Tomás Reyes' }).first()

for (const scheme of ['light', 'dark'] as const)
  test(`under a dollar a figure is one size, from a dollar the cents are small (${scheme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme })
    await open(page)
    const figures = await page
      .locator('[data-around-dollar] .qt-money')
      .evaluateAll((all) =>
        all.map((el) => {
          const whole =
            el.querySelector('.qt-money__whole') ??
            el.querySelector('.qt-money__digits')!
          const fraction = el.querySelector('.qt-money__fraction')
          const style = (node: Element) => getComputedStyle(node)
          return {
            drawn: el.querySelector('[aria-hidden="true"]')!.textContent!,
            spoken: el.querySelector('.qt-visually-hidden')!.textContent!,
            whole: parseFloat(style(whole).fontSize),
            fraction: fraction ? parseFloat(style(fraction).fontSize) : null,
            sameInk: fraction
              ? style(fraction).color === style(whole).color
              : true,
          }
        })
      )
    const by = Object.fromEntries(figures.map((f) => [f.drawn, f]))
    for (const under of [
      '$0.00',
      '$0.05',
      '$0.10',
      '$0.6825',
      '$0.975',
      '$0.99',
      '≈$0.40',
    ]) {
      const f = by[under]!
      expect(f, under).toBeDefined()
      expect(f.fraction, `${under}: one size`).toBe(f.whole)
      expect(f.sameInk, `${under}: one ink`).toBe(true)
    }
    for (const over of ['$1.00', '$1.05']) {
      const f = by[over]!
      expect(f.fraction!, `${over}: the cents smaller`).toBeLessThan(f.whole)
      expect(f.sameInk, `${over}: the cents quieter`).toBe(false)
    }
    // Spoken in cents under a dollar.
    expect(by['$0.975']!.spoken).toBe('97.5 cents')
    expect(by['$0.10']!.spoken).toBe('10 cents')
  })

for (const scheme of ['light', 'dark'] as const) {
  test(`every text and control pair meets contrast (${scheme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme })
    await open(page)
    expect(await auditTextContrast(page)).toEqual([])
    expect(await auditControlContrast(page)).toEqual([])
    await open(page, '/reading')
    expect(await auditTextContrast(page)).toEqual([])
  })
}

test('every control offers at least 44 by 44 px', async ({ page }) => {
  await open(page)
  expect(await auditHitAreas(page)).toEqual([])
  await open(page, '/reading')
  expect(await auditHitAreas(page)).toEqual([])
})

test('no horizontal page scroll at 360, 375 and 390', async ({
  page,
}, info) => {
  test.skip(!info.project.name.endsWith('-390'), 'Phone widths only')
  for (const width of [360, 375, 390]) {
    await page.setViewportSize({ width, height: 800 })
    for (const path of ['/', '/reading']) {
      await open(page, path)
      const overflow = await horizontalOverflow(page)
      expect(overflow, `${path} at ${width}`).toMatchObject({
        scrollWidth: width,
        offenders: [],
      })
    }
  }
})

test('focus follows the page order and is always visible', async ({ page }) => {
  await open(page)
  await page.keyboard.press(tabKey(page))
  const skip = page.getByRole('link', { name: 'Skip to content' })
  await expect(skip).toBeFocused()
  await expect(skip).toBeInViewport()
  let last = -1
  for (let step = 0; step < 45; step++) {
    await page.keyboard.press(tabKey(page))
    const info = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null
      if (!el || el === document.body) return null
      const all = [...document.querySelectorAll('*')]
      const ring = (node: Element) => {
        const s = getComputedStyle(node)
        return s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2
      }
      const box = el.closest('.qt-tray__other, .qt-field__control')
      return {
        index: all.indexOf(el),
        name:
          el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 30),
        visible:
          el.matches(':focus-visible') &&
          (ring(el) || (box ? ring(box) : false)),
        positive: el.tabIndex > 0,
      }
    })
    if (!info) continue
    expect(info.visible, `focus ring on ${info.name}`).toBe(true)
    expect(info.positive, `positive tabindex on ${info.name}`).toBe(false)
    expect(info.index, `order at ${info.name}`).toBeGreaterThan(last)
    last = info.index
  }
})

/** Where focus is now: the element's class and text. */
const focused = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    return {
      className: el?.className ?? '',
      text: el?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
      ring: el ? getComputedStyle(el).outlineStyle !== 'none' : false,
    }
  })

test('the tip control works from the keyboard, and focus follows the tip', async ({
  page,
}) => {
  await open(page)
  const group = liveTip(page)
  const amount = group.getByRole('button', { name: 'Change amount' })
  const tip = group.getByRole('button', { name: /^Tip Tomás \$/ })
  await amount.focus()
  await page.keyboard.press('Enter')
  const tray = group.getByRole('radiogroup', { name: 'Tip amount' })
  await expect(tray).toBeVisible()
  await expect(
    tray.getByRole('radio', { name: '$1', exact: true })
  ).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(
    tray.getByRole('radio', { name: '$2', exact: true })
  ).toBeChecked()
  await expect(tip).toHaveText('Tip Tomás $2')
  await page.keyboard.press('Escape')
  await expect(tray).toBeHidden()
  await expect(amount).toBeFocused()
  await page.keyboard.press(tabKey(page))
  await expect(tip).toBeFocused()
  await page.keyboard.press('Enter')
  const pill = group.locator('.qt-tip__button')
  await expect(pill).toHaveText('Sending $2')
  await expect.poll(async () => (await focused(page)).text).toBe('Sending $2')
  await expect(pill).toHaveText(/^Sent \$2 to Tomás Reyes$/)
  await expect
    .poll(async () => (await focused(page)).text)
    .toBe('Sent $2 to Tomás Reyes')
  // Read once, by focus: the control's one live region (for a cancelled
  // hold) stays empty, and there is no alert.
  await expect(group.getByRole('status')).toHaveText('')
  await expect(group.locator('[role="alert"]')).toHaveCount(0)
  await expect(tip).toHaveText('Tip Tomás $2')
  await expect(tip).toBeFocused()
})

test('the tip control and a menu return focus without moving the page', async ({
  page,
}) => {
  await open(page)
  const at = () => page.evaluate(() => Math.round(window.scrollY))
  // The tip control in the middle of the screen.
  const group = liveTip(page)
  await group.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  let start = await at()
  const amount = group.getByRole('button', { name: 'Change amount' })
  await press(page, amount)
  await expect(group.getByRole('radiogroup')).toBeVisible()
  expect(await at(), 'opening the amounts').toBe(start)
  await page.keyboard.press('Escape')
  await expect(group.getByRole('radiogroup')).toBeHidden()
  await expect(amount).toBeFocused()
  expect(await at(), 'closing the amounts').toBe(start)
  // A menu, opened and closed.
  const specimen = page.locator(
    '[data-specimen="Menu whose first action is not available"]'
  )
  const trigger = specimen.getByRole('button', { name: 'Article actions' })
  await trigger.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  start = await at()
  await press(page, trigger)
  const menu = specimen.getByRole('menu', { name: 'Article actions' })
  await expect(menu).toBeVisible()
  expect(await at(), 'opening the menu').toBe(start)
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(trigger).toBeFocused()
  expect(await at(), 'closing the menu').toBe(start)
})

test('the check on a tipped line sits at the end of its own last line', async ({
  page,
}) => {
  await open(page)
  const marks = page.locator('.qt-mark[data-state~="mine"]')
  expect(await marks.count()).toBeGreaterThan(1)
  const placed = await marks.evaluateAll((all) =>
    all.map((mark) => {
      const lines = [...mark.getClientRects()]
      const last = lines.at(-1)!
      const check = mark.nextElementSibling?.matches('.qt-mark__check')
        ? mark.nextElementSibling.firstElementChild!.getBoundingClientRect()
        : null
      return {
        text: mark.textContent!.trim().slice(0, 24),
        lines: lines.length,
        check: check && {
          top: check.top,
          bottom: check.bottom,
          left: check.left,
          width: check.width,
          height: check.height,
        },
        line: { top: last.top, bottom: last.bottom, right: last.right },
      }
    })
  )
  // The gallery has one that wraps.
  expect(placed.some((p) => p.lines > 1)).toBe(true)
  for (const p of placed) {
    expect(p.check, p.text).not.toBeNull()
    const { check, line } = p
    // Painted at all: a check capped at its zero-width parent drew nothing.
    expect(check!.width, `${p.text}: width`).toBeGreaterThan(6)
    expect(check!.height, `${p.text}: height`).toBeGreaterThan(6)
    // Inside its own line's height (the mark's fill bleeds 0.14 em) ...
    expect(check!.top, `${p.text}: top`).toBeGreaterThanOrEqual(line.top - 4)
    expect(check!.bottom, `${p.text}: bottom`).toBeLessThanOrEqual(
      line.bottom + 4
    )
    // ... and after its last word.
    expect(check!.left, `${p.text}: left`).toBeGreaterThanOrEqual(
      line.right - 2
    )
  }
})

test('focus follows the tip by touch or pointer too, with no ring', async ({
  page,
}) => {
  await open(page)
  const group = liveTip(page)
  const button = group.locator('.qt-tip__button')
  await press(page, group.getByRole('button', { name: 'Change amount' }))
  await press(page, group.getByRole('radio', { name: '$5', exact: true }))
  await expect(group.getByRole('radiogroup')).toBeHidden()
  await expect(button).toHaveText('Tip Tomás $5')
  await press(page, button)
  await expect.poll(async () => (await focused(page)).text).toBe('Sending $5')
  expect((await focused(page)).ring).toBe(false)
  await expect
    .poll(async () => (await focused(page)).text)
    .toBe('Sent $5 to Tomás Reyes')
  expect((await focused(page)).ring).toBe(false)
  // Pressing while sent sends nothing more.
  await press(page, button)
  await expect(button).toHaveText('Tip Tomás $5')
})

test('focus moves never scroll, and a press elsewhere is never undone', async ({
  page,
}) => {
  await open(page)
  const group = liveTip(page)
  const button = group.locator('.qt-tip__button')
  await button.scrollIntoViewIfNeeded()
  const y = await page.evaluate(() => window.scrollY)
  await press(page, button)
  await expect.poll(async () => (await focused(page)).text).toBe('Sending $1')
  await expect(button).toHaveText(/^Sent \$1/)
  expect(await page.evaluate(() => window.scrollY)).toBe(y)
  // While it says Sent, the person presses plain text elsewhere: focus is
  // theirs now (on the body in Safari and here), and stays there.
  const text = page.getByText('Amounts are the money layer’s display strings', {
    exact: false,
  })
  await press(page, text)
  await expect(
    group.getByRole('button', { name: 'Tip Tomás $1' })
  ).toBeVisible()
  await page.waitForTimeout(300)
  expect(
    await page.evaluate(() =>
      document.activeElement?.closest('.qt-tip')
        ? 'in the control'
        : 'elsewhere'
    )
  ).toBe('elsewhere')
})

test('a refused tip moves focus to the reason, and Try again is there', async ({
  page,
}) => {
  await open(page)
  const group = liveTip(page)
  const button = group.locator('.qt-tip__button')
  await press(page, page.getByText('Refuse the next tip'))
  await press(page, button)
  await expect(button).toHaveText('Try again: tip $1')
  await expect(group.getByRole('button', { name: 'Not now' })).toBeVisible()
  await expect
    .poll(async () => (await focused(page)).text)
    .toBe('That tip did not go through. You were not charged.')
  await expect(
    group.getByRole('button', { name: 'Try again: tip $1' })
  ).toHaveAttribute('aria-describedby', /.+/)
})

const heldTip = (page: Page) =>
  page.getByRole('group', { name: 'Tip Ama Mensah' }).first()

test('the hold: focus on its status, +$1 restarts it, then it sends', async ({
  page,
}) => {
  await open(page)
  const group = heldTip(page)
  await press(page, group.getByRole('button', { name: 'Tip Ama $1' }))
  const status = group.locator('.qt-tip__button')
  await expect(status).toContainText('Sending $1')
  // The projected balance: glyphs drawn, words heard.
  const projected = status.locator('.qt-tip__projected')
  await expect(projected.locator('[aria-hidden="true"]')).toHaveText(
    '≈ $18.40 → ≈ $17.40'
  )
  await expect(projected.locator('.qt-visually-hidden')).toHaveText(
    '. about 18 dollars 40, then about 17 dollars 40'
  )
  await expect
    .poll(async () => (await focused(page)).text)
    .toContain('Sending $1 to Ama Mensah. Cancel stops it.')
  await press(page, group.getByRole('button', { name: 'Add $1' }))
  await expect(status).toContainText('Sending $2')
  await expect(projected.locator('[aria-hidden="true"]')).toHaveText(
    '≈ $18.40 → ≈ $16.40'
  )
  await expect(group.getByRole('button', { name: 'Cancel' })).toBeVisible()
  // About 3 s after the last +$1 it sends; nothing about it before.
  await expect(status).toContainText('Sent $2', { timeout: 6000 })
})

test('the hold ends with Escape or Cancel, nothing sent, said once', async ({
  page,
}) => {
  await open(page)
  const group = heldTip(page)
  const tip = group.getByRole('button', { name: 'Tip Ama $1' })
  await press(page, tip)
  await expect(group.locator('.qt-tip__button')).toContainText('Sending $1')
  await page.keyboard.press('Escape')
  await expect(tip).toBeVisible()
  await expect(group.getByRole('status')).toHaveText(
    'Cancelled. Nothing was sent.'
  )
  await expect(tip).toBeFocused()
  await press(page, tip)
  await press(page, group.getByRole('button', { name: 'Cancel' }))
  await expect(tip).toBeVisible()
  await page.waitForTimeout(3500)
  await expect(group.locator('.qt-tip__button')).toHaveText('Tip Ama $1')
})

/** Holds a key down: the first keydown, then repeats, then the keyup. */
async function holdKey(page: Page, key: string, repeats = 6) {
  for (let i = 0; i <= repeats; i++) await page.keyboard.down(key)
  await page.keyboard.up(key)
}

test('a held key or a double press asks for one tip', async ({ page }) => {
  await open(page)
  const group = page.getByRole('group', { name: 'Tip Lena Park' })
  const count = page.locator('[data-press-count]')
  const tip = group.getByRole('button', { name: 'Tip Lena $1' })
  await tip.focus()
  await holdKey(page, 'Enter')
  await expect(count).toHaveAttribute('data-press-count', '1')
  // A second press before the phase moves is the same press.
  await page.waitForTimeout(1100)
  if (hasTouch()) {
    await tip.tap()
    await tip.tap()
  } else await tip.dblclick()
  await expect(count).toHaveAttribute('data-press-count', '2')
  await page.waitForTimeout(1100)
  await expect(count).toHaveAttribute('data-press-count', '2')
})

test('Enter held on Cancel or Not now never sends', async ({ page }) => {
  await open(page)
  const held = heldTip(page)
  await press(page, held.getByRole('button', { name: 'Tip Ama $1' }))
  await held.getByRole('button', { name: 'Cancel' }).focus()
  await holdKey(page, 'Enter')
  await expect(held).toHaveAttribute('data-phase', 'idle')
  // Cancel went with the hold: focus is on the tip, not the page body.
  await expect(held.getByRole('button', { name: 'Tip Ama $1' })).toBeFocused()
  await page.waitForTimeout(400)
  await expect(held).toHaveAttribute('data-phase', 'idle')

  const live = liveTip(page)
  await press(page, page.getByText('Refuse the next tip'))
  await press(page, live.locator('.qt-tip__button'))
  const notNow = live.getByRole('button', { name: 'Not now' })
  await expect(notNow).toBeVisible()
  await notNow.focus()
  await holdKey(page, 'Enter')
  await expect(live).toHaveAttribute('data-phase', 'idle')
  expect(await bodyHasFocus(page), 'Not now went').toBe(false)
  await page.waitForTimeout(400)
  await expect(live).toHaveAttribute('data-phase', 'idle')
})

/** Whether focus fell to the page body (or nowhere). */
const bodyHasFocus = (page: Page) =>
  page.evaluate(
    () => !document.activeElement || document.activeElement === document.body
  )

test('a toast that leaves with focus gives it back where it came from', async ({
  page,
}) => {
  await open(page)
  const sent = page.getByRole('button', { name: 'Sent', exact: true })
  await sent.focus()
  await page.keyboard.press('Enter')
  const toast = page.locator('.qt-toast', { hasText: 'You tipped Tomás $3' })
  // Its own action: the toast leaves, focus goes back to what made it.
  await toast.getByRole('button', { name: 'Share' }).focus()
  await page.keyboard.press('Enter')
  await expect(toast).toHaveCount(0)
  await expect(sent).toBeFocused()
  // Pushed out by newer toasts while its action has focus. The newer ones
  // say the same, so this one is followed by its element.
  await page.keyboard.press('Enter')
  const first = await toast.first().elementHandle()
  await toast.getByRole('button', { name: 'Share' }).focus()
  for (let i = 0; i < 3; i += 1)
    await sent.evaluate((el) => (el as HTMLElement).click())
  await expect.poll(() => first!.evaluate((el) => el.isConnected)).toBe(false)
  await expect(sent).toBeFocused()
})

test('a sheet that closes after its action gives focus back to its opener', async ({
  page,
}) => {
  await open(page)
  const opener = page.getByRole('button', { name: 'Open the sheet' })
  await opener.focus()
  await page.keyboard.press('Enter')
  const sheet = page.getByRole('dialog', { name: 'Add money to tip $3' })
  await expect(sheet).toBeVisible()
  await sheet.getByRole('button', { name: 'Add $10 and tip $3' }).focus()
  await page.keyboard.press('Enter')
  await expect(sheet).toBeHidden()
  await expect(opener).toBeFocused()
})

test('a link in a menu closes the menu onto its button', async ({ page }) => {
  await open(page)
  const trigger = page.getByRole('button', { name: 'Share options' })
  await trigger.focus()
  await page.keyboard.press('ArrowDown')
  const menu = page.getByRole('menu', { name: 'Share options' })
  const link = menu.getByRole('menuitem', { name: 'Back to the top' })
  await link.focus()
  await page.keyboard.press('Enter')
  await expect(menu).toBeHidden()
  // The link goes to a place on this page (#content), which may take focus
  // itself; else focus is on the button. Never on the page body.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const active = document.activeElement
        return active?.id === 'content' ||
          active?.getAttribute('aria-label') === 'Share options'
          ? 'kept'
          : (active?.tagName ?? 'none')
      })
    )
    .toBe('kept')
})

test('a second press right after a menu choice does not reach what was under the list', async ({
  page,
}) => {
  await open(page)
  const specimen = page.locator('[data-specimen="Menu"]')
  await specimen.getByRole('button', { name: 'Share options' }).click()
  const menu = page.getByRole('menu', { name: 'Share options' })
  await expect(menu).toBeVisible()
  const box = (await menu
    .getByRole('menuitem', { name: 'Save image' })
    .boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  // A control under the list, as a draft's own link is under its menu.
  await page.evaluate(
    ({ left, top }) => {
      const under = document.createElement('button')
      under.id = 'under-the-menu'
      under.textContent = 'Under'
      under.style.cssText = `position: fixed; left: ${left - 20}px; top: ${top - 20}px; width: 40px; height: 40px`
      under.addEventListener('click', () => {
        under.dataset.pressed = ''
      })
      document.body.append(under)
    },
    { left: x, top: y }
  )
  // The choice, and the rest of a doubled press at once.
  const press = () =>
    hasTouch() ? page.touchscreen.tap(x, y) : page.mouse.click(x, y)
  await press()
  await expect(menu).toBeHidden()
  await press()
  await page.waitForTimeout(100)
  await expect(page.locator('#under-the-menu')).not.toHaveAttribute(
    'data-pressed',
    ''
  )
  // A press elsewhere at once is the reader's own next step (an Undo, the
  // next tool): it passes.
  await page.evaluate(() => {
    document.getElementById('under-the-menu')?.remove()
    const elsewhere = document.createElement('button')
    elsewhere.id = 'elsewhere'
    elsewhere.textContent = 'Elsewhere'
    elsewhere.style.cssText =
      'position: fixed; right: 0; bottom: 0; z-index: 2147483647; width: 44px; height: 44px'
    elsewhere.addEventListener('click', () => {
      elsewhere.dataset.pressed = ''
    })
    document.body.append(elsewhere)
  })
  // A choice made before the hold under the list has arrived (the first one
  // on the page can be) holds every pointer press for its moment instead:
  // wait that out. From here on the hold is the list's area only.
  await page.waitForTimeout(PRESS_HOLD_MS)
  await specimen.getByRole('button', { name: 'Share options' }).click()
  await expect(menu).toBeVisible()
  await press()
  await expect(menu).toBeHidden()
  // The menu again at once, and a choice in it where the old list was:
  // a new choice, which passes.
  await specimen.getByRole('button', { name: 'Share options' }).click()
  await expect(menu).toBeVisible()
  await press()
  await expect(menu).toBeHidden()
  const other = (await page.locator('#elsewhere').boundingBox())!
  const at = [other.x + other.width / 2, other.y + other.height / 2] as const
  if (hasTouch()) await page.touchscreen.tap(...at)
  else await page.mouse.click(...at)
  await expect(page.locator('#elsewhere')).toHaveAttribute('data-pressed', '')
})

test("the hold's countdown band shows on the button in both themes", async ({
  page,
}) => {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    await open(page)
    const group = heldTip(page)
    await press(page, group.getByRole('button', { name: 'Tip Ama $1' }))
    const ratio = await group.locator('.qt-tip__countdown').evaluate((band) => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!
      const rgb = (color: string) => {
        ctx.clearRect(0, 0, 1, 1)
        ctx.fillStyle = color
        ctx.fillRect(0, 0, 1, 1)
        return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)]
      }
      const lum = (c: number[]) => {
        const [r, g, b] = c.map((v) => {
          const x = v / 255
          return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
        })
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
      }
      const a = lum(rgb(getComputedStyle(band).backgroundColor))
      const b = lum(rgb(getComputedStyle(band.parentElement!).backgroundColor))
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
    })
    expect(ratio, scheme).toBeGreaterThanOrEqual(3)
  }
})

test('+$1 is disabled with its reason when a limit is reached', async ({
  page,
}) => {
  await open(page)
  const holding = page.locator('[data-specimen="Holding"]')
  const addOne = holding.getByRole('button', { name: /^Add \$1\. Not now:/ })
  await expect(addOne).toHaveAttribute('aria-disabled', 'true')
  await expect(addOne).toHaveAccessibleName(
    'Add $1. Not now: your daily limit is $5'
  )
})

test('reduced motion keeps the hold at its full length', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open(page)
  const group = heldTip(page)
  await press(page, group.getByRole('button', { name: 'Tip Ama $1' }))
  const duration = await group
    .locator('.qt-tip__countdown')
    .evaluate((el) => getComputedStyle(el).animationDuration)
  expect(duration).toBe('3s')
})

test('a long name never cuts the amount on the tip button', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 })
  await open(page)
  const button = page
    .locator('[data-specimen="A long name never cuts the amount"]')
    .locator('.qt-tip__button')
  const fits = await button.evaluate((el) => {
    const amount = el.querySelector('.qt-tip__amount') as HTMLElement
    const a = amount.getBoundingClientRect()
    const b = el.getBoundingClientRect()
    return {
      text: amount.textContent,
      inside: a.right <= b.right + 0.5 && a.left >= b.left - 0.5,
      whole: amount.scrollWidth <= amount.clientWidth + 0.5,
    }
  })
  expect(fits).toEqual({ text: '$3', inside: true, whole: true })
})

test('another amount: typed, checked, chosen without sending', async ({
  page,
}) => {
  await open(page)
  const group = liveTip(page)
  await press(page, group.getByRole('button', { name: 'Change amount' }))
  const other = group.getByRole('textbox', { name: 'Other amount in dollars' })
  await press(page, other)
  await page.keyboard.type('abc')
  await page.keyboard.press('Enter')
  await expect(group.locator('.qt-tray__error')).toHaveText(
    'Enter an amount like 2.50'
  )
  await expect(group.locator('.qt-tray__error')).toHaveRole('alert')
  await other.fill('')
  await page.keyboard.type('2,50')
  await page.keyboard.press('Enter')
  await expect(group.locator('.qt-tip__button')).toHaveText('Tip Tomás $2.50')
  // A typed amount checks no quick amount; the first one takes focus.
  await press(page, group.getByRole('button', { name: 'Change amount' }))
  const tray = group.getByRole('radiogroup', { name: 'Tip amount' })
  await expect(tray.locator('[aria-checked="true"]')).toHaveCount(0)
  await expect(
    tray.getByRole('radio', { name: '$1', exact: true })
  ).toBeFocused()
  // Set by a press: Safari moves focus off a pressed button before its
  // click, and the tray still takes the amount.
  await group
    .getByRole('textbox', { name: 'Other amount in dollars' })
    .fill('3')
  await press(page, group.getByRole('button', { name: 'Set' }))
  await expect(group.locator('.qt-tip__button')).toHaveText('Tip Tomás $3')
})

test('a line changing state keeps every line break', async ({ page }) => {
  await open(page)
  const layout = await page.evaluate(() =>
    ['chosen', 'holding', 'mine', 'others-top', 'others-top-chosen'].map(
      (state) => {
        const p = document.querySelector<HTMLElement>(
          `[data-steady="${state}"]`
        )!
        // Lines of text, not the ornaments drawn beside it.
        const bottoms = new Set<number>()
        const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (node.parentElement?.closest('[aria-hidden="true"]')) continue
          const range = document.createRange()
          range.selectNodeContents(node)
          for (const r of range.getClientRects())
            if (r.width > 0) bottoms.add(Math.round(r.bottom))
        }
        const lines = bottoms.size
        const base = p.getBoundingClientRect()
        const words = [...p.querySelector('.qt-mark')!.getClientRects()].map(
          (r) =>
            [r.left - base.left, r.top - base.top, r.width].map((v) =>
              Math.round(v)
            )
        )
        // Where the text after the line starts: anything drawn in the flow
        // after the mark (a count, a check) would push it along.
        const tail = p.lastChild as Text
        const after = document.createRange()
        after.setStart(tail, tail.data.search(/\S/))
        after.setEnd(tail, tail.data.search(/\S/) + 1)
        const first = after.getClientRects()[0]!
        const next = [first.left - base.left, first.top - base.top].map((v) =>
          Math.round(v)
        )
        return { height: Math.round(base.height), lines, words, next }
      }
    )
  )
  expect(layout[0]!.lines).toBeGreaterThan(1)
  for (const other of layout.slice(1)) expect(other).toEqual(layout[0])
})

test('forced colors keep their mapping under a stored dark theme', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Forced colors emulate in Chromium')
  await page.emulateMedia({ forcedColors: 'active', colorScheme: 'dark' })
  await open(page)
  for (const theme of ['dark', 'light', null]) {
    const paper = await page.evaluate((value) => {
      const root = document.documentElement
      if (value) root.dataset.theme = value
      else delete root.dataset.theme
      return getComputedStyle(root).getPropertyValue('--qt-paper').trim()
    }, theme)
    expect(paper, String(theme)).toBe('Canvas')
  }
})

for (const kind of [
  { opener: 'Open the sheet', name: 'Add money to tip $3', close: 'Close' },
  { opener: 'Open the dialog', name: 'Sign out?', close: 'Stay' },
]) {
  test(`${kind.opener.slice(9)}: opens on its title, wraps Tab, returns focus`, async ({
    page,
    browserName,
  }) => {
    await open(page)
    const opener = page.getByRole('button', { name: kind.opener })
    const modal = page.getByRole('dialog', { name: kind.name })

    // By keyboard: focus lands on the title, never on Close.
    await opener.focus()
    await page.keyboard.press('Enter')
    await expect(modal).toBeVisible()
    await expect(modal.getByRole('heading', { name: kind.name })).toBeFocused()

    // Tab and Shift+Tab move through every control and wrap; the last
    // control is the way out (Close, or the safe choice).
    const names = await modal.evaluate((el) =>
      [...el.querySelectorAll<HTMLElement>('button, a[href], input')]
        .filter((b) => b.getClientRects().length > 0)
        .map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim())
    )
    expect(names.at(-1)).toBe(kind.close)
    const keys = browserName === 'webkit' ? ['Tab', 'Alt+Tab'] : ['Tab']
    for (const key of keys) {
      for (let i = 0; i < names.length; i++) await page.keyboard.press(key)
      // From the title, one lap lands on the last control...
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (document.activeElement as HTMLElement | null)?.getAttribute(
                'aria-label'
              ) ?? document.activeElement?.textContent?.trim()
          )
        )
        .toBe(kind.close)
      // ...and one more wraps to the first.
      await page.keyboard.press(key)
      expect(
        await modal.evaluate((el) => el.contains(document.activeElement))
      ).toBe(true)
      await page.keyboard.press(`Shift+${key}`)
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (document.activeElement as HTMLElement | null)?.getAttribute(
                'aria-label'
              ) ?? document.activeElement?.textContent?.trim()
          )
        )
        .toBe(kind.close)
      // Back to the title for the next key.
      await modal.getByRole('heading', { name: kind.name }).focus()
    }

    await page.keyboard.press('Escape')
    await expect(modal).toBeHidden()
    await expect(opener).toBeFocused()
    expect(
      await page.evaluate(
        () => 'scrollLocked' in document.documentElement.dataset
      )
    ).toBe(false)

    // By touch or pointer: the title again, and no focus ring anywhere.
    // After the hold that every close starts (system/pressGuard.ts).
    await page.waitForTimeout(450)
    await press(page, opener)
    await expect(modal).toBeVisible()
    await expect(modal.getByRole('heading', { name: kind.name })).toBeFocused()
    expect(
      await page.evaluate(
        () => getComputedStyle(document.activeElement as Element).outlineStyle
      )
    ).toBe('none')
    expect(
      await page.evaluate(
        () => 'scrollLocked' in document.documentElement.dataset
      )
    ).toBe(true)
    await press(page, modal.getByRole('button', { name: kind.close }))
    await expect(modal).toBeHidden()
    // Opened by a press, closed by a press: focus is back on the opener,
    // in WebKit too (Safari focuses no pressed button).
    await expect(opener).toBeFocused()

    // Opened by a press, closed by Escape: the same.
    await page.waitForTimeout(450) // the press hold after a modal closes
    await press(page, opener)
    await expect(modal).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(modal).toBeHidden()
    await expect(opener).toBeFocused()
  })
}

test('a sheet drags down to dismiss with a finger', async ({ page }, info) => {
  test.skip(
    info.project.name !== 'chromium-390',
    'Touch drags are sent through the Chromium touch protocol'
  )
  await open(page)
  await press(page, page.getByRole('button', { name: 'Open the sheet' }))
  const sheet = page.getByRole('dialog', { name: 'Add money to tip $3' })
  await expect(sheet).toBeVisible()
  await page.waitForTimeout(300)
  const head = await sheet.locator('.qt-modal__grip').boundingBox()
  const cdp = await page.context().newCDPSession(page)
  const x = head!.x + head!.width / 2
  let y = head!.y + 10
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd') =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ x, y }],
    })
  await touch('touchStart')
  for (let i = 0; i < 12; i++) {
    y += 30
    await touch('touchMove')
  }
  await touch('touchEnd')
  await expect(sheet).toBeHidden()
})

test('a menu opens from the keyboard and returns focus', async ({ page }) => {
  await open(page)
  const trigger = page.getByRole('button', { name: 'Share options' })
  await trigger.focus()
  await page.keyboard.press('ArrowDown')
  const menu = page.getByRole('menu', { name: 'Share options' })
  await expect(menu.getByRole('menuitem', { name: 'Copy link' })).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(
    menu.getByRole('menuitem', { name: 'Report this article' })
  ).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(trigger).toBeFocused()

  await press(page, trigger)
  await press(page, menu.getByRole('menuitem', { name: 'Copy link' }))
  await expect(
    page.getByRole('status').filter({ hasText: 'Link copied' })
  ).toBeVisible()
})

test('a switch toggles by key and by touch, and a failed save goes back', async ({
  page,
}) => {
  await open(page)
  const name = page
    .getByRole('switch', { name: 'Show my name on tips' })
    .first()
  await expect(name).toHaveAttribute('aria-checked', 'false')
  await expect(name).toContainText('Off')
  await name.focus()
  await page.keyboard.press('Space')
  await expect(name).toHaveAttribute('aria-checked', 'true')
  await expect(name).toHaveAttribute('aria-busy', 'true')
  await expect(name).not.toHaveAttribute('aria-busy', 'true')
  await expect(name).toHaveAttribute('aria-checked', 'true')
  await expect(name).toContainText('On')

  await press(page, page.getByRole('switch', { name: 'Fail the next save' }))
  await press(page, name)
  await expect(name).toHaveAttribute('aria-checked', 'false')
  await expect(name).toHaveAttribute('aria-checked', 'true')
  await expect(
    page
      .getByRole('alert')
      .filter({ hasText: 'That did not save. Try again.' })
      .first()
  ).toBeVisible()
  await expect(name).toHaveAccessibleDescription(/That did not save/)
})

test('an activity row is a link or a button, never both', async ({ page }) => {
  await open(page)
  const rows = page.locator('.qt-activity')
  const kinds = await rows.evaluateAll((list) =>
    list.map((row) => ({
      links: row.querySelectorAll('a.qt-activity__link').length,
      buttons: row.querySelectorAll('button.qt-activity__link').length,
    }))
  )
  for (const kind of kinds)
    expect(kind.links + kind.buttons).toBeLessThanOrEqual(1)
  expect(kinds.some((k) => k.links === 1)).toBe(true)
  expect(kinds.some((k) => k.buttons === 1)).toBe(true)
  // A row's control is named by `name`, or by `label` when it has one.
  await expect(
    page.getByRole('button', {
      name: 'A reader, plus 98 cents, open receipt',
      exact: true,
    })
  ).toHaveText('A reader')
  const receipt = page.getByRole('button', { name: 'Tomás Reyes', exact: true })
  await receipt.focus()
  await page.keyboard.press('Enter')
  await expect(
    page.locator('.qt-toasts').getByText('Receipt opens here')
  ).toBeVisible()
})

test('Keep toggles by key and by touch, and says its state', async ({
  page,
}) => {
  await open(page)
  const keep = page.getByRole('button', { name: 'Keep this line' }).first()
  await expect(keep).toHaveAttribute('aria-pressed', 'false')
  await press(page, keep)
  await expect(keep).toHaveAttribute('aria-pressed', 'true')
  await keep.focus()
  await page.keyboard.press('Space')
  await expect(keep).toHaveAttribute('aria-pressed', 'false')
  const labelled = page.getByRole('button', { name: 'Kept' })
  await expect(labelled).toHaveAttribute('aria-pressed', 'true')
  await press(page, labelled)
  await expect(
    page.getByRole('button', { name: 'Keep', exact: true }).first()
  ).toHaveAttribute('aria-pressed', 'false')
})

test('tabs move with arrow keys', async ({ page }) => {
  await open(page)
  const feed = page.getByRole('tablist', { name: 'Feed' })
  await feed.getByRole('tab', { name: 'Top lines' }).focus()
  await page.keyboard.press('ArrowRight')
  await expect(feed.getByRole('tab', { name: 'Articles' })).toBeFocused()
  await expect(feed.getByRole('tab', { name: 'Articles' })).toHaveAttribute(
    'aria-selected',
    'true'
  )
  await page.keyboard.press('End')
  await expect(feed.getByRole('tab', { name: 'Following' })).toBeFocused()
  await expect(page.getByRole('tabpanel')).toHaveText('Showing Following.')
})

test('a toast stays the same toast while a modal opens and closes', async ({
  page,
}) => {
  await open(page)
  await press(page, page.getByRole('button', { name: 'Sent', exact: true }))
  const toast = page.locator('.qt-toast', { hasText: 'You tipped Tomás $3' })
  await expect(toast).toBeVisible()
  await toast.evaluate((el) => ((el as HTMLElement).dataset.seen = 'yes'))
  // Its entry plays once.
  await toast.evaluate((el) =>
    Promise.all(el.getAnimations().map((a) => a.finished))
  )
  await page.getByRole('button', { name: 'Open the sheet' }).focus()
  await page.keyboard.press('Enter')
  const sheet = page.getByRole('dialog', { name: 'Add money to tip $3' })
  await expect(sheet).toBeVisible()
  // Moved into the modal, not drawn again, and not animated in again.
  const moved = sheet.locator('.qt-toast[data-seen="yes"]')
  await expect(moved).toHaveCount(1)
  expect(await moved.evaluate((el) => el.getAnimations().length)).toBe(0)
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect(page.locator('.qt-toast[data-seen="yes"]')).toHaveCount(1)
})

/**
 * What each click was and whether it got past the press hold, and when each
 * modal closed: printed with a failure, so a run tells a press that came
 * after the hold (a slow runner) from one the hold let through.
 */
async function recordPresses(page: Page) {
  await page.addInitScript(() => {
    type Press = {
      at: number
      detail: number
      pointerType: string
      target: string
      passed: boolean
    }
    const w = window as unknown as { __presses: Press[]; __closes: number[] }
    w.__presses = []
    w.__closes = []
    // Before the guard's own listener (it installs later), and after it.
    window.addEventListener(
      'click',
      (event) => {
        const target = event.target as Element | null
        w.__presses.push({
          at: Math.round(performance.now()),
          detail: event.detail,
          pointerType: String((event as PointerEvent).pointerType ?? 'none'),
          target:
            target?.closest?.('button')?.textContent?.trim().slice(0, 20) ??
            target?.tagName ??
            '?',
          passed: false,
        })
      },
      true
    )
    window.addEventListener('click', () => {
      const last = w.__presses.at(-1)
      if (last) last.passed = true
    })
    new MutationObserver((records) => {
      // Set when a modal closes (and removed when its exit ends, at once
      // with reduced motion): the first change of a batch is the close.
      if (records.some((record) => record.oldValue === null))
        w.__closes.push(Math.round(performance.now()))
    }).observe(document, {
      subtree: true,
      attributes: true,
      attributeFilter: ['data-closing'],
      attributeOldValue: true,
    })
  })
}

const pressLog = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __presses: unknown[]; __closes: number[] }
    return JSON.stringify({ closes: w.__closes, presses: w.__presses })
  })

/** The last press: how long after the last close it came, what it hit,
 * and whether it got past the hold. */
async function lastPress(page: Page) {
  const log = await pressLog(page)
  const { closes, presses } = JSON.parse(log) as {
    closes: number[]
    presses: { at: number; target: string; passed: boolean }[]
  }
  const press = presses.at(-1)
  return {
    gap: (press?.at ?? 0) - (closes.at(-1) ?? 0),
    target: press?.target ?? '',
    passed: press?.passed ?? true,
    log,
  }
}

/**
 * A press on the tip button right after `close`, checked to have been held.
 * The proof does not hang on the runner's speed: the press goes in at once
 * (no scroll, no wait for the button to take it), and an attempt whose
 * press came after the 400 ms hold (a slow runner) proves nothing either
 * way, so it is tried again, up to three times.
 */
async function expectPressHeld(
  page: Page,
  tip: Locator,
  count: Locator,
  openSheet: () => Promise<void>,
  close: () => Promise<void>
) {
  for (let attempt = 1; ; attempt++) {
    await openSheet()
    const before = await count.getAttribute('data-press-count')
    const at = await centre(tip)
    await close()
    await pressAt(page, at)
    // A press that got through would show in the count by now.
    await page.waitForTimeout(150)
    const press = await lastPress(page)
    const record = `attempt ${attempt}: ${press.gap} ms after the close, ${JSON.stringify((JSON.parse(press.log) as { presses: unknown[] }).presses.at(-1))}`
    test.info().annotations.push({ type: 'held press', description: record })
    // In the run's output too, so a CI log shows each engine's click.
    console.log(`held press [${test.info().project.name}] ${record}`)
    // Not a press that missed (no click, or a click beside the button).
    expect(
      press.target,
      `the press did not reach the tip button: ${press.log}`
    ).toMatch(/^Tip Lena/)
    if (press.gap < 400) {
      expect(
        await count.getAttribute('data-press-count'),
        `the tip button took a press ${press.gap} ms after the close, inside the hold: ${press.log}`
      ).toBe(before)
      expect(press.passed).toBe(false)
      return
    }
    expect(
      attempt,
      `every press came after the 400 ms hold, the last ${press.gap} ms after the close: the runner was too slow for this check (${press.log})`
    ).toBeLessThan(3)
    await page.waitForTimeout(1100) // the tip control's own latch
  }
}

/** A press at a point, with no wait for the target to take it: a finger
 * on touch projects, the pointer elsewhere. */
async function pressAt(page: Page, at: { x: number; y: number }) {
  if (hasTouch()) await page.touchscreen.tap(at.x, at.y)
  else await page.mouse.click(at.x, at.y)
}

/** The centre of a control. */
async function centre(target: Locator) {
  const box = (await target.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/** The gallery's sheet over the tip button, opened by script so the page
 * does not scroll away from the button. */
function gallerySheet(page: Page) {
  const tip = page
    .getByRole('group', { name: 'Tip Lena Park' })
    .getByRole('button', { name: 'Tip Lena $1' })
  const sheet = page.getByRole('dialog', { name: 'Add money to tip $3' })
  const openSheet = async () => {
    await tip.scrollIntoViewIfNeeded()
    await page
      .getByRole('button', { name: 'Open the sheet' })
      .evaluate((el) => (el as HTMLButtonElement).click())
    await expect(sheet).toBeVisible()
    // Past the hold an earlier close started.
    await page.waitForTimeout(500)
  }
  return { tip, sheet, openSheet }
}

test('a press just after a sheet closes reaches nothing under it', async ({
  page,
}) => {
  await recordPresses(page)
  // The sheet goes at once, so the press lands well inside the hold.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open(page)
  const count = page.locator('[data-press-count]')
  const { tip, sheet, openSheet } = gallerySheet(page)

  // A pointer press as the sheet closes is swallowed.
  await expectPressHeld(page, tip, count, openSheet, () =>
    press(page, sheet.getByRole('button', { name: 'Close' }))
  )
  await expect(sheet).toBeHidden()
  // A moment later, presses count again.
  const before = Number(await count.getAttribute('data-press-count'))
  await page.waitForTimeout(500)
  await press(page, tip)
  await expect(count).toHaveAttribute('data-press-count', String(before + 1))

  // A key press in the same moment is never swallowed.
  await page.waitForTimeout(1100) // the tip control's own latch
  await openSheet()
  await press(page, sheet.getByRole('button', { name: 'Close' }))
  await expect(sheet).toBeHidden()
  await tip.focus()
  await page.keyboard.press('Enter')
  await expect(count).toHaveAttribute('data-press-count', String(before + 2))
})

test('after any close, a pointer press is held for a moment, then lands', async ({
  page,
}) => {
  await recordPresses(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open(page)
  const count = page.locator('[data-press-count]')
  const { tip, sheet, openSheet } = gallerySheet(page)
  // Closed by script, long after the press that opened it, as a path change
  // or a finished result closes it: every close holds.
  await expectPressHeld(page, tip, count, openSheet, () =>
    sheet.evaluate((el) => {
      el.dispatchEvent(new Event('cancel', { cancelable: true }))
    })
  )
  const before = Number(await count.getAttribute('data-press-count'))
  await page.waitForTimeout(500)
  await press(page, tip)
  await expect(count).toHaveAttribute('data-press-count', String(before + 1))
})

test('a failure toast is announced as an alert, others politely', async ({
  page,
}) => {
  await open(page)
  await press(page, page.getByRole('button', { name: 'Failed', exact: true }))
  await expect(
    page
      .locator('.qt-toasts [role="alert"]')
      .getByText('That tip did not go through')
  ).toBeVisible()
  await press(page, page.getByRole('button', { name: 'Sent', exact: true }))
  await expect(
    page.locator('.qt-toasts [role="status"]').getByText('You tipped Tomás $3')
  ).toBeVisible()
})

test('reduced motion: overlays and the tip control change without travel', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open(page)
  await press(page, page.getByRole('button', { name: 'Open the sheet' }))
  const panel = page.locator('.qt-modal[open] .qt-modal__panel')
  await expect(panel).toBeVisible()
  const longest = await page.evaluate(() =>
    Math.max(
      0,
      ...document
        .getAnimations()
        // The hold's countdown and band keep their length.
        .filter(
          (a) =>
            !['qt-hold-fill', 'qt-band'].includes(
              (a as CSSAnimation).animationName
            )
        )
        .map((a) => Number(a.effect?.getComputedTiming().duration) || 0)
    )
  )
  expect(longest).toBeLessThan(1)
  const transition = await panel.evaluate(
    (el) => getComputedStyle(el).transitionDuration
  )
  expect(parseFloat(transition)).toBeLessThan(0.001)
})

test('a figure never shows a placeholder zero while loading or unavailable', async ({
  page,
}) => {
  await open(page)
  for (const name of ['Loading', 'Unavailable']) {
    const figure = page
      .locator('[data-specimen="' + name + '"]')
      .first()
      .locator('.qt-money')
    await expect(figure).not.toContainText(/\$|0/)
  }
  await expect(
    page.locator('[data-specimen="Loading"] .qt-money').first()
  ).toHaveAttribute('aria-busy', 'true')
})

test('a line keeps both of its states, each with its cue', async ({ page }) => {
  await open(page)
  const specimen = page.locator('[data-specimen="Lines in two states at once"]')
  const look = (text: string) =>
    specimen.locator('.qt-mark', { hasText: text }).evaluate((el) => {
      const style = getComputedStyle(el)
      return {
        state: el.getAttribute('data-state'),
        fill: style.getPropertyValue('--qt-mark-fill').trim(),
        underline: style.textDecorationLine,
        described: el.getAttribute('aria-description'),
      }
    })
  const chosen = await look('A chosen line')
  expect(chosen.state).toBe('others-top chosen')
  expect(chosen.fill).not.toBe('transparent')
  expect(chosen.underline).toContain('underline')
  await expect(specimen.locator('.qt-line-overlay__tick')).toHaveCount(1)
  const kept = await look('A line you kept')
  expect(kept.state).toBe('mine kept')
  expect(kept.underline).toContain('underline')
  expect(kept.described).toBe('You tipped this line. Kept')
  await expect(specimen.locator('.qt-mark__check')).toHaveCount(1)
})

test('the tray says what is ready to tip, from the money value', async ({
  page,
}) => {
  await open(page)
  const group = liveTip(page)
  await press(page, group.getByRole('button', { name: 'Change amount' }))
  const caption = group.getByRole('button', {
    name: 'about 18 dollars 40 ready to tip. Open balance',
  })
  await expect(caption.locator('.qt-money__digits')).toHaveText('≈$18.40')
  await expect(caption).toContainText(/ ready to tip$/)
  // It opens the balance: the way to it on a pushed screen at phone width.
  await press(page, caption)
  await expect(group.getByRole('radiogroup')).toBeHidden()
  await expect(
    page.locator('.qt-toasts').getByText('The balance opens here')
  ).toBeVisible()
})

test('the amount control is a chip that says the amount', async ({ page }) => {
  await open(page)
  const group = liveTip(page)
  const chip = group.getByRole('button', { name: /^Change amount, / })
  await expect(chip).toHaveAccessibleName('Change amount, 1 dollar')
  await expect(chip).toContainText('$1')
  await press(page, chip)
  await press(page, group.getByRole('radio', { name: '$5', exact: true }))
  await expect(chip).toContainText('$5')
  await expect(chip).toHaveAccessibleName('Change amount, 5 dollars')
})

test('at 360 px the longest label stays on one line beside the chip', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 })
  await open(page)
  const specimen = page.locator(
    '[data-specimen="Needs money, the longest label"]'
  )
  const button = specimen.getByRole('button', { name: /Add money to tip \$10/ })
  const chip = specimen.getByRole('button', { name: /^Change amount, / })
  await button.scrollIntoViewIfNeeded()
  const b = (await button.boundingBox())!
  const c = (await chip.boundingBox())!
  // One line: every piece of the label's text on the same row.
  const rows = await button.evaluate((el) => {
    const tops: number[] = []
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.trim()) continue
      range.selectNodeContents(node)
      for (const r of range.getClientRects()) tops.push(r.top + r.height / 2)
    }
    // Rows: middles more than 4 px apart.
    return tops
      .sort((a, b) => a - b)
      .filter((t, i, all) => i === 0 || t - all[i - 1]! > 4).length
  })
  expect(rows).toBe(1)
  expect(Math.abs(b.y + b.height / 2 - (c.y + c.height / 2))).toBeLessThan(4)
})

test('after a refusal the button states the amount chosen since', async ({
  page,
}) => {
  await open(page)
  const specimen = page.locator(
    '[data-specimen="Refused, then another amount chosen"]'
  )
  await expect(
    specimen.getByRole('button', { name: 'Try again: tip $1', exact: true })
  ).toBeVisible()
})

test('a refusal no retry can change offers only Keep reading, and says why once', async ({
  page,
}) => {
  await open(page)
  const specimen = page.locator(
    '[data-specimen="Refused for good: no retry can change it"]'
  )
  await expect(specimen.getByRole('button')).toHaveText(['Keep reading'])
  await expect(specimen.locator('.qt-tip__note')).toHaveText(
    'Tips on this article are not working right now. This tip did not go through, and you were not charged.'
  )
  await expect(specimen.getByRole('status')).toHaveText(
    'Tips on this article are not working right now. This tip did not go through, and you were not charged.'
  )
})

test('the tip button disabled for the page view keeps its label and takes no press', async ({
  page,
}) => {
  await open(page)
  const specimen = page.locator(
    '[data-specimen="Disabled for the page view, after Keep reading"]'
  )
  const button = specimen.locator('.qt-tip__button')
  await expect(button).toHaveText(/Tip Tomás\s*\$1/)
  await expect(button).toHaveAttribute('aria-disabled', 'true')
  await expect(
    specimen.getByRole('button', { name: /^Change amount/ })
  ).toHaveCount(0)
  // It looks off, as an unavailable control does: never like one that
  // takes a press.
  const look = (b: Locator) =>
    b.evaluate((el) => {
      const s = getComputedStyle(el)
      return `${s.backgroundColor} | ${s.borderColor} | ${s.cursor}`
    })
  const off = page
    .locator('[data-specimen="Unavailable"]')
    .last()
    .locator('.qt-tip__button')
  expect(await look(button)).toBe(await look(off))
})

test('an empty place can be a section heading', async ({ page }) => {
  await open(page)
  await expect(
    page
      .locator('[data-specimen="Empty state as a section heading"]')
      .getByRole('heading', { level: 2, name: 'Nothing on your shelf yet.' })
  ).toBeVisible()
})

test('sign-out says what it would strand, once, and a broken check never blocks', async ({
  page,
}) => {
  await open(page)
  const stranded = page.locator(
    '[data-specimen="Sign out, with something it would strand"]'
  )
  await press(page, stranded.getByRole('button', { name: 'Sign out' }))
  const ask = page.getByRole('alertdialog', { name: 'Sign out?' })
  await expect(ask).toBeVisible()
  await expect(ask).toContainText('2 drafts are only on this device.')
  await press(page, ask.getByRole('button', { name: 'Stay' }))
  await expect(ask).toBeHidden()
  await expect(page.getByText('Signed out (gallery)')).toHaveCount(0)
  await page.waitForTimeout(450) // the press hold after a modal closes
  await press(page, stranded.getByRole('button', { name: 'Sign out' }))
  await press(page, ask.getByRole('button', { name: 'Sign out anyway' }))
  await expect(
    page
      .locator('.qt-toasts')
      .getByText('Signed out (gallery)', { exact: true })
  ).toBeVisible()

  const broken = page.locator(
    '[data-specimen="Sign out, when a check fails or runs late"]'
  )
  await page.waitForTimeout(450)
  await press(page, broken.getByRole('button', { name: 'Sign out' }))
  await expect(ask).toBeHidden()
  await expect(
    page
      .locator('.qt-toasts')
      .getByText('Signed out (gallery), no checks answered')
  ).toBeVisible({ timeout: 3000 })
})

test('a field error is read once: by focus, or by a live region', async ({
  page,
}) => {
  await open(page)
  const email = page
    .locator('[data-specimen="Error"]')
    .getByRole('textbox', { name: 'Email' })
  await expect(email).toHaveAttribute('aria-invalid', 'true')
  await expect(email).toHaveAccessibleDescription(
    'Enter an email like name@example.com.'
  )
  // Focus moves to the field, so nothing else repeats the error.
  await expect(
    page.locator(
      '[data-specimen="Error"] [role="alert"], [data-specimen="Error"] [aria-live]'
    )
  ).toHaveCount(0)

  const live = page.locator('[data-specimen="Error while focus is elsewhere"]')
  const region = live.locator('[aria-live="polite"]')
  await expect(region).toHaveCount(1)
  await expect(region).toHaveText('')
  // Rendered before the error (display: none would take it out of the
  // accessibility tree, and the error would not be read), with no room.
  const empty = await region.evaluate((el) => ({
    display: getComputedStyle(el).display,
    height: el.getBoundingClientRect().height,
  }))
  expect(empty.display).not.toBe('none')
  expect(empty.height).toBeLessThanOrEqual(1)
  await press(page, live.getByRole('button', { name: 'Check address' }))
  await expect(region).toHaveText('That address is taken. Try another.')
  await expect(
    live.getByRole('textbox', { name: 'Your Quilltip address' })
  ).toHaveAttribute('aria-invalid', 'true')
  await expect(live.locator('[role="alert"]')).toHaveCount(0)
})

test('a list of choices opens on the first one the reader can use', async ({
  page,
}) => {
  await open(page)
  const specimen = page.locator(
    '[data-specimen="Menu whose first action is not available"]'
  )
  await specimen.getByRole('button', { name: 'Article actions' }).focus()
  await page.keyboard.press('Enter')
  const menu = specimen.getByRole('menu', { name: 'Article actions' })
  await expect(menu.getByRole('menuitem', { name: 'Copy link' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(menu.getByRole('menuitem', { name: 'Report' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  // Past the end: back to the first usable one, never the unavailable one.
  await expect(menu.getByRole('menuitem', { name: 'Copy link' })).toBeFocused()
  await expect(
    menu.getByRole('menuitem', { name: 'Download (not available yet)' })
  ).toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('Escape')
})

test("a task screen's Close stores first, and never waits long", async ({
  page,
}) => {
  await open(page)
  const close = page.getByRole('link', { name: 'Close the editor' })
  await expect(close).toHaveAttribute('href', '/shelf')
  await press(page, close)
  await expect(page).toHaveURL(/\/shelf$/)
  expect(
    await page.evaluate(() => sessionStorage.getItem('gallery-close'))
  ).toBe('stored')

  await open(page)
  const started = Date.now()
  await press(page, page.getByRole('link', { name: 'Close (slow to store)' }))
  await expect(page).toHaveURL(/\/shelf$/, { timeout: 3000 })
  // The bound (800 ms), not the five seconds the store asked for.
  expect(Date.now() - started).toBeLessThan(3000)
})

test('a toast lets every tap through but its action', async ({ page }) => {
  await open(page)
  await press(page, page.getByRole('button', { name: 'Sent', exact: true }))
  const toast = page.locator('.qt-toast', { hasText: 'You tipped Tomás $3' })
  await expect(toast).toBeVisible()
  // A point on the card, away from its action: what is under it gets it.
  const under = await toast.evaluate((card) => {
    const r = card.getBoundingClientRect()
    const x = r.left + 12
    const y = r.top + r.height / 2
    const hit = document.elementFromPoint(x, y)
    return { x, y, onCard: Boolean(hit?.closest('.qt-toast')) }
  })
  expect(under.onCard).toBe(false)
  await page.evaluate(({ x, y }) => {
    const hit = document.elementFromPoint(x, y)!
    hit.addEventListener(
      'click',
      () => ((window as unknown as { __under: boolean }).__under = true),
      { once: true }
    )
  }, under)
  if (hasTouch()) await page.touchscreen.tap(under.x, under.y)
  else await page.mouse.click(under.x, under.y)
  expect(
    await page.evaluate(
      () => (window as unknown as { __under?: boolean }).__under
    )
  ).toBe(true)
  await expect(toast).toBeVisible()

  // The action by tap, and by keyboard.
  await press(page, toast.getByRole('button', { name: 'Share' }))
  await expect(
    page.locator('.qt-toast', { hasText: 'Share opens here' })
  ).toBeVisible()
  await press(page, page.getByRole('button', { name: 'Sent', exact: true }))
  const again = page.locator('.qt-toast', { hasText: 'You tipped Tomás $3' })
  await again.getByRole('button', { name: 'Share' }).focus()
  await page.keyboard.press('Enter')
  await expect(again).toHaveCount(0)
})

test('links to articles never prefetch: not on sight, pointer, touch or focus; a click goes there', async ({
  page,
}) => {
  await open(page)
  const links = page.locator('[data-article-links] a')
  await links.first().scrollIntoViewIfNeeded()
  await page.waitForTimeout(400)
  const prefetched = async () =>
    (
      await page.evaluate(
        () =>
          (window as unknown as { __prefetched?: string[] }).__prefetched ?? []
      )
    ).filter((h) => h.startsWith('/tomas/'))
  // Four article links in view: no read for any of them.
  expect(await prefetched()).toEqual([])
  // Pointer over one, a touch on another, keyboard focus on a third:
  // still none (each would run the route check and read the article).
  await links.nth(0).hover()
  await links.nth(1).dispatchEvent('touchstart')
  await links.nth(2).focus()
  await page.waitForTimeout(400)
  expect(await prefetched()).toEqual([])
  // The click goes to the article. (Here next/link is a plain link; the
  // production check e2e/page-journey.spec.ts shows it is one document.)
  await links.nth(1).click()
  await expect(page).toHaveURL(/\/tomas\/lamp$/)
})

test('Enter held on an amount chooses once and leaves the tray closed', async ({
  page,
}) => {
  await open(page)
  const group = liveTip(page)
  const amount = group.getByRole('button', { name: 'Change amount' })
  await amount.focus()
  await page.keyboard.press('Enter')
  const tray = group.getByRole('radiogroup', { name: 'Tip amount' })
  await expect(tray).toBeVisible()
  await page.keyboard.press('ArrowRight')
  // An even number of key-downs: a tray that toggled at repeat rate would
  // end open.
  for (let i = 0; i < 8; i++) await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await expect(tray).toBeHidden()
  await page.waitForTimeout(200)
  await expect(tray).toBeHidden()
  await expect(amount).toHaveAttribute('aria-expanded', 'false')
  await expect(amount).toBeFocused()
  await expect(group.locator('.qt-tip__button')).toHaveText('Tip Tomás $2')
})

test('a control can be unavailable and still focusable, with its reason', async ({
  page,
}) => {
  await open(page)
  const specimen = page.locator(
    '[data-specimen="Not available now, still focusable"]'
  )
  const image = specimen.getByRole('button', {
    name: 'Add an image. Not available yet',
  })
  const withdraw = specimen.getByRole('button', { name: 'Withdraw' })
  const share = specimen.getByRole('button', { name: 'Share' })
  await expect(withdraw).toHaveAccessibleDescription(
    'Your balance is below $1.'
  )
  for (const control of [image, withdraw, share]) {
    await expect(control).toHaveAttribute('aria-disabled', 'true')
    await control.focus()
    await expect(control).toBeFocused()
    await page.keyboard.press('Enter')
    // A press where it is drawn: Playwright waits for an aria-disabled
    // control to become usable, so press its place as a finger would.
    const box = (await control.boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    if (hasTouch()) await page.touchscreen.tap(x, y)
    else await page.mouse.click(x, y)
  }
  await page.waitForTimeout(300)
  await expect(page.getByText('Pressed (should not be)')).toHaveCount(0)
})

test("a person's image comes only from allowed sources, and sends no referrer", async ({
  page,
}) => {
  await open(page)
  const row = page.locator('[data-avatar-sources]')
  const same = row.getByRole('img', { name: 'Same Site' })
  const image = same.locator('img')
  await expect(image).toHaveAttribute('src', '/images/quilltip-logo.png')
  await expect(image).toHaveAttribute('referrerpolicy', 'no-referrer')
  await expect(image).toHaveAttribute('loading', 'lazy')
  await expect(image).toHaveAttribute('decoding', 'async')
  // Another host: initials, and no request to it.
  const other = row.getByRole('img', { name: 'Other Host' })
  await expect(other.locator('img')).toHaveCount(0)
  await expect(other).toHaveText('OH')
  await expect(row.getByRole('img', { name: 'No Image' })).toHaveText('NI')
})

test("a person's initials show while their image loads, and the image lies over them", async ({
  page,
}) => {
  // A slow image: it comes when the test lets it.
  let release = () => {}
  const held = new Promise<void>((done) => (release = done))
  await page.route('**/images/quilltip-logo.png', async (route) => {
    await held
    await route.fulfill({ path: 'public/images/quilltip-logo.png' })
  })
  await open(page)
  const same = page
    .locator('[data-avatar-sources]')
    .getByRole('img', { name: 'Same Site' })
  await same.scrollIntoViewIfNeeded()
  const initials = same.locator('span[aria-hidden="true"]')
  await expect(initials).toHaveText('SS')
  await expect(initials).toBeVisible()
  release()
  const image = same.locator('img')
  await expect
    .poll(() =>
      image.evaluate(
        (img: HTMLImageElement) => img.complete && img.naturalWidth > 0
      )
    )
    .toBe(true)
  // The image fills the disc above the initials: at its centre a press
  // finds the image.
  const box = (await same.boundingBox())!
  const top = await page.evaluate(
    ([x, y]) => document.elementFromPoint(x!, y!)?.tagName ?? null,
    [box.x + box.width / 2, box.y + box.height / 2]
  )
  expect(top).toBe('IMG')
})

test("a person's initials stay when their image does not load", async ({
  page,
}) => {
  await page.route('**/images/quilltip-logo.png', (route) => route.abort())
  await open(page)
  const same = page
    .locator('[data-avatar-sources]')
    .getByRole('img', { name: 'Same Site' })
  await same.scrollIntoViewIfNeeded()
  const image = same.locator('img')
  await expect
    .poll(() => image.evaluate((img: HTMLImageElement) => img.complete))
    .toBe(true)
  expect(
    await image.evaluate((img: HTMLImageElement) => img.naturalWidth)
  ).toBe(0)
  const initials = same.locator('span[aria-hidden="true"]')
  await expect(initials).toHaveText('SS')
  await expect(initials).toBeVisible()
})

test('icons draw from one sprite, and nothing moves while it arrives', async ({
  page,
}) => {
  // A slow first load: the sprite comes a second after the page.
  let release = () => {}
  const held = new Promise<void>((done) => (release = done))
  const sprites: string[] = []
  await page.route('**/icons.svg*', async (route) => {
    sprites.push(route.request().url())
    await held
    await route.continue()
  })
  await page.goto('/')
  await expect(page.locator('.qt-shell')).toBeVisible()
  // The icons on screen (a closed menu's, or the session switch's other
  // link, are not drawn at all).
  const icons = page.locator('svg:has(> use):visible')
  await expect(icons.first()).toBeVisible()
  const boxes = () =>
    icons.evaluateAll((svgs) =>
      svgs
        .slice(0, 40)
        .map((svg) => {
          const r = svg.getBoundingClientRect()
          return `${Math.round(r.x)},${Math.round(r.y)},${r.width}x${r.height}`
        })
        .join(' ')
    )
  const drawn = () =>
    icons.evaluateAll(
      (svgs) =>
        svgs.filter(
          (svg) =>
            (svg.querySelector('use') as SVGUseElement).getBBox().width > 0
        ).length
    )
  const before = await boxes()
  expect(before).not.toContain('0x0')
  release()
  await expect.poll(drawn).toBe(await icons.count())
  expect(await boxes(), 'nothing moved when the sprite arrived').toBe(before)
  // One address for every icon, carrying the sprite's version.
  expect(new Set(sprites.map((u) => new URL(u).search)).size).toBe(1)
  expect(new URL(sprites[0]!).search).toMatch(/^\?v=[0-9a-f]{10}$/)
})

// The choices sheet (Choices, Choice, CopyLinkChoice). The clipboard is a
// stand-in, so no test reads or writes the machine's real clipboard.
async function stubClipboard(page: Page, copies: boolean) {
  await page.addInitScript((works) => {
    const copied: string[] = []
    ;(window as unknown as { __copied: string[] }).__copied = copied
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: (text: string) =>
          works
            ? (copied.push(text), Promise.resolve())
            : Promise.reject(new DOMException('denied', 'NotAllowedError')),
      },
    })
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: () => false,
    })
  }, copies)
}

async function openChoices(page: Page) {
  const opener = page.getByRole('button', { name: 'Open the choices' })
  await press(page, opener)
  const sheet = page.getByRole('dialog', { name: 'Tip this line $1' })
  await expect(sheet).toBeVisible()
  await sheet.evaluate((el) =>
    Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished))
  )
  return { opener, sheet }
}

test('choices: the note, the choices in order, then Keep reading', async ({
  page,
}) => {
  await stubClipboard(page, true)
  await open(page)
  const { sheet } = await openChoices(page)
  await expect(sheet.locator('.qt-choices button')).toHaveText([
    'Copy link to this line',
    'Tip $1 from your wallet',
    'Keep reading',
  ])
  const wallet = sheet.getByRole('button', { name: 'Tip $1 from your wallet' })
  await expect(wallet).toHaveAccessibleDescription(
    'This spends $1 from your Stellar wallet, not from your Quilltip balance.'
  )
  // The cost is said before its button.
  const cost = await sheet.locator('.qt-choice__cost').boundingBox()
  const button = await wallet.boundingBox()
  expect(cost!.y + cost!.height).toBeLessThanOrEqual(button!.y)
  expect(await auditTextContrast(page)).toEqual([])
  expect(await auditHitAreas(page)).toEqual([])
})

test('choices: Copy link copies the address and says so', async ({ page }) => {
  await stubClipboard(page, true)
  await open(page)
  const { sheet } = await openChoices(page)
  await press(
    page,
    sheet.getByRole('button', { name: 'Copy link to this line' })
  )
  await expect(page.getByText('Link copied')).toBeVisible()
  await expect(page.getByText('It opens on this line.')).toBeVisible()
  const copied = await page.evaluate(
    () => (window as unknown as { __copied: string[] }).__copied
  )
  expect(copied).toEqual([new URL('/system/reading#s-p-1', page.url()).href])
  await expect(sheet.getByRole('textbox')).toHaveCount(0)
})

test('choices: a refused copy shows the link, selected, for a copy by hand', async ({
  page,
}, info) => {
  await stubClipboard(page, false)
  await open(page)
  const { sheet } = await openChoices(page)
  await press(
    page,
    sheet.getByRole('button', { name: 'Copy link to this line' })
  )
  const field = sheet.getByRole('textbox', { name: 'Copy this link' })
  await expect(field).toBeFocused()
  await expect(field).toHaveValue(/\/system\/reading#s-p-1$/)
  await expect(field).not.toBeEditable()
  const selected = await field.evaluate((el: HTMLInputElement) => [
    el.selectionStart,
    el.selectionEnd,
    el.value.length,
  ])
  expect(selected).toEqual([0, selected[2], selected[2]])
  await expect(page.getByText('Link copied')).toHaveCount(0)
  // The field stays inside the sheet at phone widths.
  if (info.project.name.endsWith('-390')) {
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: 800 })
      const box = await field.boundingBox()
      const sheetBox = await sheet.boundingBox()
      expect(box!.x).toBeGreaterThanOrEqual(sheetBox!.x)
      expect(box!.x + box!.width).toBeLessThanOrEqual(
        sheetBox!.x + sheetBox!.width + 0.5
      )
      expect(box!.x + box!.width).toBeLessThanOrEqual(width)
    }
  }
})

test('choices: Keep reading closes the sheet onto its opener', async ({
  page,
}) => {
  await stubClipboard(page, true)
  await open(page)
  const { opener, sheet } = await openChoices(page)
  await sheet.getByRole('button', { name: 'Keep reading' }).focus()
  await page.keyboard.press('Enter')
  await expect(sheet).toBeHidden()
  await expect(opener).toBeFocused()
  const copied = await page.evaluate(
    () => (window as unknown as { __copied: string[] }).__copied
  )
  expect(copied).toEqual([])
})

// Parts drawn only after a press load after the page (system/lazyPart.ts).
// Here the part's own file is held back, so it is still loading at the
// press: it must still open, take focus and be announced as before.

test('the amount tray opens and takes focus when its code comes late', async ({
  page,
}) => {
  await holdLazyPart(page, 'AmountTray')
  await open(page)
  const group = liveTip(page)
  const amount = group.getByRole('button', { name: 'Change amount' })
  await amount.focus()
  await page.keyboard.press('Enter')
  // Waiting: never "open" with nothing drawn.
  await expect(amount).toHaveAttribute('aria-expanded', 'false')
  const tray = group.getByRole('radiogroup', { name: 'Tip amount' })
  await expect(tray).toBeVisible({ timeout: 5000 })
  await expect(amount).toHaveAttribute('aria-expanded', 'true')
  await expect(
    tray.getByRole('radio', { name: '$1', exact: true })
  ).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(tray).toBeHidden()
  await expect(amount).toBeFocused()
})

test('a toast whose code comes late is shown and announced once', async ({
  page,
}) => {
  await holdLazyPart(page, 'Toast')
  await open(page)
  // Count every time the words enter a live region (an announcement).
  await page.evaluate(() => {
    const w = window as unknown as { __announced: number }
    w.__announced = 0
    new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes)
          if (
            node.textContent?.includes('You tipped Tomás $3') &&
            (node.parentElement?.closest('[aria-live]') ?? null)
          )
            w.__announced++
    }).observe(document.body, { childList: true, subtree: true })
  })
  await page.getByRole('button', { name: 'Sent', exact: true }).first().click()
  // The words show within 300 ms of the press, as plain text, before the
  // toast's own code arrives (held back 1.2 s).
  await expect(
    page.locator('[role="status"] [data-plain]', {
      hasText: 'You tipped Tomás $3',
    })
  ).toBeVisible({ timeout: 1000 })
  // When the code lands, the toast is drawn in full, once, outside the live
  // regions: the words were announced once.
  await expect(
    page.locator('[data-settled]').getByText('You tipped Tomás $3')
  ).toBeVisible({ timeout: 5000 })
  await expect(page.getByText('You tipped Tomás $3')).toHaveCount(1)
  expect(
    await page.evaluate(
      () => (window as unknown as { __announced: number }).__announced
    )
  ).toBe(1)
})
