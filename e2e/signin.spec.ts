import { expect, test, type Locator, type Page } from '@playwright/test'
import {
  auditControlContrast,
  auditTextContrast,
  horizontalOverflow,
  pastTheEdge,
} from './helpers/systemAudit'
import {
  FONTS,
  notWhole,
  setInAWideFont,
  unreadableWords,
} from './helpers/wideFont'
import { PRESS_HOLD_MS } from '../system/pressGuard'

// Sign in on the application shell (e2e/fixtures/signin, Convex Auth
// replaced by a fixture with one account, reader@example.com /
// Correct1horse): the sheet keeps what the reader was doing and gives it
// back with nothing sent; errors are plain and land on their field; the
// /signin page returns only to a path on this site.

test.skip(
  !process.env.SIGNIN_FIXTURES,
  'Needs the sign-in fixture server (bun run test:e2e:fixtures --suite signin)'
)

const EMAIL = 'reader@example.com'
const PASSWORD = 'Correct1horse'
const hasTouch = () => Boolean(test.info().project.use.hasTouch)

async function press(target: Locator) {
  if (hasTouch()) await target.tap()
  else await target.click()
}

const tipButton = (page: Page) => page.locator('[data-fixture="tip-button"]')
const sheet = (page: Page, name: string | RegExp = /./) =>
  page.getByRole('dialog', { name })

const activeId = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    return {
      id: el?.id ?? '',
      name: el?.getAttribute('name') ?? '',
      fixture: el?.getAttribute('data-fixture') ?? '',
      text: el?.textContent?.trim() ?? '',
    }
  })

/** Waits for the sheet's slide-in (and any other motion in it) to end, so
 * positions are measured where they rest. */
const settled = (dialog: Locator) =>
  dialog.evaluate((el) =>
    Promise.all(
      el.getAnimations({ subtree: true }).map((animation) => animation.finished)
    )
  )

/** Opens the sheet from the tip; it starts with creating an account, and
 * `asReturning` switches it to signing in, as a returning reader does. */
async function openFromTip(page: Page, path = '/article', asReturning = true) {
  await page.goto(path)
  await expect(tipButton(page)).toHaveAttribute('data-phase', 'signed-out')
  await tipButton(page).focus()
  await press(tipButton(page))
  const dialog = sheet(page, /^Tip this line/)
  await expect(dialog).toBeVisible()
  await settled(dialog)
  if (asReturning)
    await press(dialog.getByRole('button', { name: 'I have an account' }))
  return dialog
}

async function fill(dialog: Locator, email: string, password: string) {
  await dialog.getByLabel('Email').fill(email)
  await dialog.getByLabel('Password', { exact: true }).fill(password)
}

test.describe('a kept intent comes back, and nothing is sent', () => {
  test('sign in from a tip: back on the line with the tip ready, sent only on a new press', async ({
    page,
  }) => {
    const dialog = await openFromTip(page)
    await expect(dialog).toHaveAccessibleName('Tip this line $1.00')
    await expect(dialog).toContainText(
      'She wrote down every coin she ever gave away.'
    )
    await expect(dialog).toContainText(
      'Nothing is sent until you tap Tip again.'
    )
    await fill(dialog, EMAIL, PASSWORD)
    await press(dialog.getByRole('button', { name: 'Sign in', exact: true }))
    // Signed in, then confirmed by the backend, then the sheet closes.
    await expect(dialog).toBeHidden()
    expect(new URL(page.url()).pathname).toBe('/article')
    await expect(tipButton(page)).toHaveAttribute('data-phase', 'signed-in')
    await expect(page.locator('[data-line-chosen]')).toHaveCount(1)
    await expect(tipButton(page)).toHaveText('Tip this line $1.00')
    await expect(tipButton(page)).toHaveAttribute('data-sends', '0')
    await expect
      .poll(async () => (await activeId(page)).fixture)
      .toBe('tip-button')
    // A tip needs its own press, once the shell's hold after a sheet
    // closes has passed (a press inside it is swallowed by design).
    await page.waitForTimeout(PRESS_HOLD_MS)
    await press(tipButton(page))
    await expect(tipButton(page)).toHaveAttribute('data-sends', '1')
  })

  test('steps after sign-in may speak, but never hold the reader or act', async ({
    page,
  }) => {
    const dialog = await openFromTip(page, '/article?after=notice,slow,fail')
    await fill(dialog, EMAIL, PASSWORD)
    await press(dialog.getByRole('button', { name: 'Sign in', exact: true }))
    // The slow step is left behind at its bound; the failing one is skipped.
    await expect(dialog).toBeHidden({ timeout: 3_000 })
    await expect(
      page.getByText('Two drafts on this device are waiting in Write.')
    ).toBeVisible()
    // A notice never covers the sheet: it showed only once the sheet left.
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(tipButton(page)).toHaveAttribute('data-sends', '0')
  })

  test('the intent’s amount is a ceiling: never raised', async ({ page }) => {
    const dialog = await openFromTip(page, '/article?ceiling=75')
    await expect(dialog).toHaveAccessibleName('Tip this line $0.75')
    await fill(dialog, EMAIL, PASSWORD)
    await press(dialog.getByRole('button', { name: 'Sign in', exact: true }))
    await expect(dialog).toBeHidden()
    await expect(tipButton(page)).toHaveText('Tip this line $0.50')
    await expect(tipButton(page)).toHaveAttribute('data-sends', '0')
  })

  test('creating an account sends nothing and asks for nothing else', async ({
    page,
  }) => {
    const dialog = await openFromTip(page)
    await press(dialog.getByRole('button', { name: 'Create an account' }))
    await expect(
      dialog.getByLabel('Password', { exact: true })
    ).toHaveAttribute('autocomplete', 'new-password')
    await expect(dialog.getByRole('textbox')).toHaveCount(2)
    await fill(dialog, 'new.reader@example.com', 'Fresh1password')
    await press(dialog.getByRole('button', { name: 'Create account' }))
    await expect(dialog).toBeHidden()
    await expect(tipButton(page)).toHaveAttribute('data-phase', 'signed-in')
    await expect(tipButton(page)).toHaveAttribute('data-sends', '0')
  })

  test('while the backend has not answered the new token, it is not signed out', async ({
    page,
  }) => {
    const dialog = await openFromTip(page, '/article?slow-confirm')
    await fill(dialog, EMAIL, PASSWORD)
    await press(dialog.getByRole('button', { name: 'Sign in', exact: true }))
    await expect(dialog.getByText('Checking your sign-in…')).toBeVisible()
    await expect(tipButton(page)).toHaveAttribute('data-phase', 'confirming')
    await expect(dialog).toBeHidden()
    await expect(tipButton(page)).toHaveAttribute('data-phase', 'signed-in')
    await expect(tipButton(page)).toHaveAttribute('data-sends', '0')
  })

  test('signing out clears a kept intent', async ({ page }) => {
    const stored = () =>
      page.evaluate(() => sessionStorage.getItem('quilltip:sign-in-intent'))
    const dialog = await openFromTip(page)
    // Kept as soon as the sheet's form is there.
    await expect(dialog.getByLabel('Email')).toBeVisible()
    await expect.poll(stored).not.toBeNull()
    // Handed to the sign-in pages, then signed in elsewhere: the tip's page
    // never took its intent back.
    await press(dialog.getByRole('link', { name: 'Forgot your password?' }))
    await page.waitForURL(/\/signin\/reset/)
    await page.goto('/signin?returnTo=%2Fsignin')
    await page.getByLabel('Email').fill(EMAIL)
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
    await press(page.getByRole('button', { name: 'Sign in', exact: true }))
    // A way back to the sign-in page itself is refused: Today.
    await page.waitForURL((url) => url.pathname === '/')
    expect(await stored()).not.toBeNull()
    await press(page.locator('[data-fixture="sign-out"]'))
    await expect.poll(stored).toBeNull()
  })
})

// A saved first tip and a sign-out the server never answered: this browser
// asks for the drop itself, with no sign-in (shell/signOut/savedTipDrop.ts),
// and the page the reader lands on says how it stands.
test.describe('signed out with a saved tip, and the server never answered', () => {
  const TIP = '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed'
  const HERE = 'Signed out on this device.'
  const OPEN = `${HERE} Your saved tip is not dropped yet.`
  const notice = (page: Page) =>
    page.getByRole('status').filter({ hasText: HERE })
  const note = (page: Page) =>
    page.evaluate((id) => localStorage.getItem(`quilltip:saved-tip:${id}`), TIP)

  type Server = { answer: 'ended' | 'sent' | 'none' | null; asked: number }

  /** Signs out from the article, and lands on /signin. `server` answers for
   * the tip; with null, no answer reaches the page. */
  async function leave(page: Page, server: Server) {
    await page.context().route('**/fixture/api/mutation', async (route) => {
      const body = route.request().postDataJSON()
      expect(body).toMatchObject({
        path: 'savedTips:signedOut',
        args: [{ requestId: TIP }],
      })
      expect(route.request().headers().authorization).toBeUndefined()
      server.asked++
      if (!server.answer) return route.abort()
      await route.fulfill({
        json: { status: 'success', value: server.answer },
      })
    })
    await page.goto('/article?as-reader&sign-out=unanswered')
    await page.evaluate((id) => {
      const payload = btoa(JSON.stringify({ sub: 'reader|fixture-session' }))
      localStorage.setItem('__convexAuthJWT_fixture', `x.${payload}.y`)
      localStorage.setItem(
        `quilltip:saved-tip:${id}`,
        JSON.stringify({ ends: Date.now() + 6 * 24 * 3600_000 })
      )
    }, TIP)
    await press(page.locator('[data-fixture="sign-out"]'))
    await page.waitForURL((url) => url.pathname === '/signin')
  }
  /** The browser's own word that the network is back. */
  async function backOnline(page: Page) {
    await page.context().setOffline(true)
    await page.context().setOffline(false)
  }

  for (const [answer, then] of [
    ['ended', `${HERE} Your saved tip will not be sent.`],
    ['sent', `${HERE} Your saved tip was already sent.`],
    ['none', HERE],
  ] as const)
    test(`not dropped yet, then "${answer}": the page says so, and the id goes to the server alone`, async ({
      page,
    }) => {
      const elsewhere: string[] = []
      page.on('console', (message) => {
        if (message.text().includes(TIP)) elsewhere.push(message.text())
      })
      page.on('request', (request) => {
        const { pathname } = new URL(request.url())
        const said = `${request.url()} ${JSON.stringify(request.headers())}`
        if (
          said.includes(TIP) ||
          (pathname !== '/fixture/api/mutation' &&
            request.postData()?.includes(TIP))
        )
          elsewhere.push(request.url())
      })
      const server: Server = { answer: null, asked: 0 }
      await leave(page, server)
      await expect(notice(page)).toHaveText(OPEN)
      expect(JSON.parse((await note(page))!).out).toBe(true)
      server.answer = answer
      await backOnline(page)
      await expect(notice(page)).toHaveText(then)
      expect(await note(page)).toBeNull()
      // Answered: nothing more is asked.
      const { asked } = server
      await backOnline(page)
      await page.waitForTimeout(500)
      expect(server.asked).toBe(asked)
      expect(await page.content()).not.toContain(TIP)
      expect(page.url()).not.toContain(TIP)
      expect(elsewhere).toEqual([])
    })

  test('a new tab asks for the drop too, and says nothing of it', async ({
    page,
    context,
  }) => {
    const server: Server = { answer: null, asked: 0 }
    await leave(page, server)
    await expect(notice(page)).toHaveText(OPEN)
    await page.close()
    server.asked = 0
    const next = await context.newPage()
    await next.goto('/signin')
    await expect.poll(() => server.asked).toBeGreaterThan(0)
    await expect(next.getByLabel('Email')).toBeVisible()
    await expect(next.getByText(/saved tip/)).toHaveCount(0)
    await expect(notice(next)).toHaveCount(0)
    // Said once: a reload of the first page would say nothing either.
    server.answer = 'ended'
    await next.reload()
    await expect.poll(() => note(next)).toBeNull()
    await expect(next.getByText(/saved tip/)).toHaveCount(0)
  })

  test('it goes with the next sign-in, and that reader is told nothing of it', async ({
    page,
  }) => {
    const server: Server = { answer: null, asked: 0 }
    await leave(page, server)
    await expect(notice(page)).toHaveText(OPEN)
    // When this page stopped speaking of the tip, kept for the next one:
    // before the backend had confirmed who signed in.
    await page.evaluate(() => {
      const look = () => {
        if (document.body.innerText.includes('saved tip')) return
        observer.disconnect()
        const auth = JSON.parse(sessionStorage.getItem('signin-fixture:auth')!)
        sessionStorage.setItem(
          'silent',
          auth.authenticated ? 'late' : 'in time'
        )
      }
      const observer = new MutationObserver(look)
      observer.observe(document.body, {
        childList: true,
        characterData: true,
        subtree: true,
      })
    })
    await page.getByLabel('Email').fill(EMAIL)
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
    await press(page.getByRole('button', { name: 'Sign in', exact: true }))
    await page.waitForURL((url) => url.pathname === '/')
    expect(await page.evaluate(() => sessionStorage.getItem('silent'))).toBe(
      'in time'
    )
    await expect(tipButton(page)).toBeVisible()
    await expect(page.getByText(/saved tip/)).toHaveCount(0)
    // Nor by this page when that reader signs out in turn.
    await press(page.locator('[data-fixture="sign-out"]'))
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            JSON.parse(sessionStorage.getItem('signin-fixture:auth')!)
              .authenticated
        )
      )
      .toBe(false)
    await page.goto('/signin')
    await expect(page.getByLabel('Email')).toBeVisible()
    await expect(page.getByText(/saved tip/)).toHaveCount(0)
  })

  test('nothing is said of the tip while the page does not know who is here', async ({
    page,
  }) => {
    await leave(page, { answer: null, asked: 0 })
    await expect(notice(page)).toHaveText(OPEN)
    // The same arrival, with the session check still going.
    await page.evaluate((id) => {
      sessionStorage.setItem(
        'quilltip:signed-out-this-device',
        String(Date.now())
      )
      sessionStorage.setItem('quilltip:signed-out-saved-tips', id)
    }, TIP)
    await page.goto('/signin?auth-loading')
    await expect(notice(page)).toHaveText(HERE)
    await page.waitForTimeout(500)
    await expect(notice(page)).toHaveText(HERE)
    await page.evaluate(() =>
      (
        window as unknown as { signinFixtureAuth: { settle: () => void } }
      ).signinFixtureAuth.settle()
    )
    await expect(notice(page)).toHaveText(OPEN)
  })

  for (const [font, wide] of FONTS)
    test(`at 320 px and 200% text in ${font} the words read whole`, async ({
      page,
    }, info) => {
      test.skip(!/-390$/.test(info.project.name), 'view set here')
      await page.setViewportSize({ width: 320, height: 640 })
      await leave(page, { answer: null, asked: 0 })
      await expect(notice(page)).toHaveText(OPEN)
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%'
      })
      if (wide) await setInAWideFont(page)
      await page.screenshot({ path: info.outputPath('signed-out.png') })
      expect(await unreadableWords(notice(page))).toEqual([])
      expect(await horizontalOverflow(page)).toMatchObject({ offenders: [] })
    })
})

test('the first open draws the sheet with its form in the same frame', async ({
  page,
}) => {
  // Recorded by order, as the page changes, not by animation frames:
  // Chromium holds animation frames back for a page it treats as in the
  // background, which it does when test workers run in parallel. when the dialog
  // opens, is the form already in it; was a loading placeholder ever put
  // in an open dialog; and when was the pressed mark on the tip set and removed?
  await page.addInitScript(() => {
    const w = window as unknown as { __events: string[] }
    w.__events = []
    document.addEventListener('DOMContentLoaded', () => {
      new MutationObserver((records) => {
        for (const record of records) {
          const el = record.target as Element
          if (record.type === 'attributes' && record.attributeName === 'open') {
            if (el.matches('dialog[open]') && !w.__events.includes('open'))
              w.__events.push(
                el.querySelector('input[name="email"]')
                  ? 'open with form'
                  : 'open without form'
              )
          } else if (
            record.type === 'attributes' &&
            record.attributeName === 'data-opening'
          )
            w.__events.push(
              el.hasAttribute('data-opening') ? 'pressed' : 'released'
            )
          for (const node of record.addedNodes)
            if (
              node instanceof Element &&
              (node.matches('[aria-busy="true"]') ||
                node.querySelector('[aria-busy="true"]')) &&
              node.closest('dialog[open]')
            )
              w.__events.push('placeholder')
        }
      }).observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['open', 'data-opening'],
      })
    })
  })
  await page.goto('/article')
  await expect(tipButton(page)).toHaveAttribute('data-phase', 'signed-out')
  await press(tipButton(page))
  await expect(sheet(page, /^Tip this line/)).toBeVisible()
  const events = await page.evaluate(
    () => (window as unknown as { __events: string[] }).__events
  )
  expect(events).toContain('open with form')
  expect(events).not.toContain('open without form')
  expect(events).not.toContain('placeholder')
  // The pressed mark, when the code was not already there, holds from the
  // press until the sheet opens, and is gone after.
  const opened = events.indexOf('open with form')
  if (events.includes('pressed')) {
    expect(events.indexOf('pressed')).toBeLessThan(opened)
    expect(events.indexOf('released')).toBeGreaterThan(
      events.indexOf('pressed')
    )
  }
  await expect(tipButton(page)).not.toHaveAttribute('data-opening')
})

test.describe('above a keyboard', () => {
  // The visible height left by a phone keyboard: 390 x 844 and 360 x 640
  // less the keyboard. The real keyboard (iOS Safari) is not run here.
  // Where the whole block fits the body (390 x 508), the second way in is
  // in view too; where it does not (360 x 380), it may need a scroll.
  for (const size of [
    { width: 390, height: 508, secondInView: true },
    { width: 360, height: 380, secondInView: false },
  ])
    test(`the password with its label and its button fit at ${size.width} x ${size.height}`, async ({
      page,
    }) => {
      test.skip(!hasTouch(), 'phone widths')
      await page.setViewportSize(size)
      // The longest line a reader may choose, clamped in the sheet.
      const dialog = await openFromTip(page, '/article?long-line', false)
      await dialog.getByLabel('Email').fill('new.reader@example.com')
      await dialog.getByLabel('Email').press('Enter')
      const password = dialog.getByLabel('Password', { exact: true })
      await expect(password).toBeFocused()
      await expect(password).toHaveAttribute('enterkeyhint', 'go')
      await expect(dialog.getByLabel('Email')).toHaveAttribute(
        'enterkeyhint',
        'next'
      )
      // One block the shell keeps in view: the password and both buttons.
      const keep = dialog.locator('[data-sheet-keep]')
      await expect(keep).toHaveCount(1)
      await expect(keep.getByLabel('Password', { exact: true })).toHaveCount(1)
      for (const name of [
        'Show password',
        'Create account',
        'I have an account',
      ])
        await expect(keep.getByRole('button', { name })).toHaveCount(1)
      // Enter on the email moved on; it sent nothing and said nothing.
      await expect(dialog.getByText('Enter your password.')).toHaveCount(0)
      await page.waitForTimeout(300)
      // The room the sheet's body leaves and what the block needs, so a
      // miss on another platform says by how much.
      console.log(
        `keep block ${test.info().project.name} ${size.width}x${size.height}: ` +
          JSON.stringify(
            await keep.evaluate((el) => {
              const body = el.closest('.qt-modal__body')!
              const b = body.getBoundingClientRect()
              const k = el.getBoundingClientRect()
              return {
                body: [Math.round(b.top), Math.round(b.height)],
                block: [Math.round(k.top), Math.round(k.height)],
                scrollTop: Math.round(body.scrollTop),
                scrollHeight: body.scrollHeight,
              }
            })
          )
      )
      // The focused field with its label, and the button that acts on it.
      // When the block is taller than the body (360 x 380), the second way
      // in may need a scroll: a field never loses its label for it.
      const field = password.locator(
        'xpath=ancestor::*[contains(@class, "qt-field")][1]'
      )
      for (const target of [
        field,
        password,
        dialog.getByRole('button', { name: 'Create account' }),
        ...(size.secondInView
          ? [dialog.getByRole('button', { name: 'I have an account' })]
          : []),
      ]) {
        const box = (await target.boundingBox())!
        expect(
          box.y,
          (await target.textContent()) ?? ''
        ).toBeGreaterThanOrEqual(0)
        expect(box.y + box.height).toBeLessThanOrEqual(size.height)
      }
      // The label is inside the sheet's body, not under its header.
      const body = (await dialog.locator('.qt-modal__body').boundingBox())!
      const label = (await field.boundingBox())!
      expect(label.y, 'the Password label').toBeGreaterThanOrEqual(body.y)
    })
})

// At 100% and with the reader's text 10% larger (every size and space is in
// rem): a phone with a larger text setting, or a platform whose fonts set
// taller, must still show the form and both buttons without a scroll.
for (const text of ['100%', '110%'])
  test(`a long line takes three rows, and the form and both buttons stay in view at 360 x 640, text ${text}`, async ({
    page,
  }) => {
    test.skip(!hasTouch(), 'phone widths')
    await page.addInitScript((size) => {
      document.documentElement.style.fontSize = size
    }, text)
    await page.setViewportSize({ width: 360, height: 640 })
    const dialog = await openFromTip(page, '/article?long-line', false)
    const line = dialog.locator('.qt-signin-sheet__line')
    // The whole line is there for a screen reader; three rows are shown.
    expect((await line.textContent())!.length).toBe(300)
    const rows = await line.evaluate(
      (el) => el.clientHeight / parseFloat(getComputedStyle(el).lineHeight)
    )
    expect(Math.round(rows)).toBe(3)
    console.log(
      `sheet at 360x640 ${test.info().project.name} text ${text}: ` +
        JSON.stringify(
          await dialog.evaluate((el) => {
            const body = el.querySelector('.qt-modal__body')!
            const last = [...el.querySelectorAll('button')].find(
              (b) => b.textContent?.trim() === 'I have an account'
            )
            return {
              dialog: Math.round(el.getBoundingClientRect().height),
              body: [body.clientHeight, body.scrollHeight],
              lastBottom:
                last && Math.round(last.getBoundingClientRect().bottom),
            }
          })
        )
    )
    for (const target of [
      dialog.getByLabel('Email'),
      dialog.getByLabel('Password', { exact: true }),
      dialog.getByRole('button', { name: 'Show password' }),
      dialog.getByRole('button', { name: 'Create account' }),
      dialog.getByRole('button', { name: 'I have an account' }),
    ]) {
      const box = (await target.boundingBox())!
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(box.y + box.height).toBeLessThanOrEqual(640)
    }
  })

test('while the sheet slides in, nothing the reader can press lies outside it', async ({
  page,
}) => {
  test.skip(!hasTouch(), 'phone widths')
  await page.setViewportSize({ width: 360, height: 640 })
  // Every frame from the open until the sheet's motion ends: a control
  // whose centre is outside the sheet's panel must not be what a press
  // there would reach.
  await page.addInitScript(() => {
    const w = window as unknown as { __outside: string[]; __frames: number }
    w.__outside = []
    w.__frames = 0
    const tick = () => {
      const dialog = document.querySelector('dialog[open]')
      const panel = dialog?.querySelector('.qt-modal__panel')
      if (dialog && panel) {
        w.__frames += 1
        const box = panel.getBoundingClientRect()
        for (const control of dialog.querySelectorAll(
          'button, a[href], input'
        )) {
          const r = control.getBoundingClientRect()
          const x = r.x + r.width / 2
          const y = r.y + r.height / 2
          const inside =
            x >= box.left && x <= box.right && y >= box.top && y <= box.bottom
          const hit = document.elementFromPoint(x, y)
          if (!inside && hit && control.contains(hit))
            w.__outside.push(control.textContent || control.outerHTML)
        }
        const moving = dialog.getAnimations({ subtree: true }).length > 0
        if (!moving && w.__frames > 2) return
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  await page.goto('/article?long-line')
  await press(tipButton(page))
  await settled(sheet(page, /^Tip this line/))
  const seen = await page.evaluate(
    () =>
      (window as unknown as { __outside: string[]; __frames: number }).__frames
  )
  expect(seen).toBeGreaterThan(0)
  expect(
    await page.evaluate(
      () => (window as unknown as { __outside: string[] }).__outside
    )
  ).toEqual([])
})

test('show password sits on the password field, and shows it', async ({
  page,
}) => {
  const dialog = await openFromTip(page)
  const password = dialog.getByLabel('Password', { exact: true })
  const show = dialog.getByRole('button', { name: 'Show password' })
  // The field's frame (the input sits inset inside it).
  const frame = (await dialog
    .locator('.qt-signin__password .qt-field__control')
    .boundingBox())!
  const toggle = (await show.boundingBox())!
  // In the label's row, just above the field, at its trailing edge (its
  // hit area runs a few pixels past the edge; its text ends at the edge).
  expect(toggle.y + toggle.height).toBeLessThanOrEqual(frame.y + 4)
  expect(toggle.y + toggle.height).toBeGreaterThan(frame.y - 30)
  expect(
    Math.abs(toggle.x + toggle.width - (frame.x + frame.width))
  ).toBeLessThanOrEqual(12)
  await password.fill('Correct1horse')
  await press(show)
  await expect(password).toHaveAttribute('type', 'text')
  await expect(
    dialog.getByRole('button', { name: 'Hide password' })
  ).toHaveAttribute('aria-pressed', 'true')
})

test.describe('a newcomer from a tip creates an account first', () => {
  test('the sheet starts with creating an account; signing in is one full-size press away', async ({
    page,
  }) => {
    const dialog = await openFromTip(page, '/article', false)
    await expect(
      dialog.getByRole('button', { name: 'Create account' })
    ).toBeVisible()
    await expect(
      dialog.getByLabel('Password', { exact: true })
    ).toHaveAttribute('autocomplete', 'new-password')
    const other = dialog.getByRole('button', { name: 'I have an account' })
    const box = (await other.boundingBox())!
    expect(box.height).toBeGreaterThanOrEqual(44)
    const submit = (await dialog
      .getByRole('button', { name: 'Create account' })
      .boundingBox())!
    expect(box.width).toBeCloseTo(submit.width, 0)
  })

  test('opened for a returning reader, it starts with signing in and keeps the tip', async ({
    page,
  }) => {
    const dialog = await openFromTip(page, '/article?returning', false)
    await expect(dialog).toHaveAccessibleName(/^Tip this line/)
    await expect(
      dialog.getByRole('button', { name: 'Sign in', exact: true })
    ).toBeVisible()
    await fill(dialog, EMAIL, PASSWORD)
    await press(dialog.getByRole('button', { name: 'Sign in', exact: true }))
    await expect(dialog).toBeHidden()
    await expect(page.locator('[data-line-chosen]')).toHaveCount(1)
    await expect(tipButton(page)).toHaveAttribute('data-sends', '0')
  })

  test('a returning reader who types their password into it is signed in', async ({
    page,
  }) => {
    const dialog = await openFromTip(page, '/article', false)
    await fill(dialog, EMAIL, PASSWORD)
    await press(dialog.getByRole('button', { name: 'Create account' }))
    await expect(dialog).toBeHidden()
    await expect(tipButton(page)).toHaveAttribute('data-phase', 'signed-in')
    await expect(tipButton(page)).toHaveAttribute('data-sends', '0')
  })

  test('an email that has an account, with another password, turns the form into sign-in', async ({
    page,
  }) => {
    const dialog = await openFromTip(page, '/article', false)
    await fill(dialog, EMAIL, 'Another1password')
    await press(dialog.getByRole('button', { name: 'Create account' }))
    await expect(dialog).toContainText(
      'You already have an account with this email. Enter its password to sign in.'
    )
    await expect(
      dialog.getByRole('button', { name: 'Sign in', exact: true })
    ).toBeVisible()
    await expect(dialog.getByLabel('Email')).toHaveValue(EMAIL)
    const password = dialog.getByLabel('Password', { exact: true })
    await expect(password).toHaveValue('')
    await expect(password).toBeFocused()
    await expect(password).toHaveAttribute('autocomplete', 'current-password')
    await password.fill(PASSWORD)
    await press(dialog.getByRole('button', { name: 'Sign in', exact: true }))
    await expect(dialog).toBeHidden()
    await expect(tipButton(page)).toHaveAttribute('data-sends', '0')
  })
})

// The kept intent says whether this call made the account: only the create
// form's own success marks it. Signing in, the create form falling back to
// signing in (the email already has an account), and a passkey sign-in
// never do, so what a newcomer typed is never applied to an account that
// was already there.
test.describe('the kept intent marks only an account this call made', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(browserWithWebAuthn)
    // Every write of the kept intent, in order.
    await page.addInitScript(() => {
      const w = window as unknown as { __intentWrites: string[] }
      w.__intentWrites = []
      const set = Storage.prototype.setItem
      Storage.prototype.setItem = function (key: string, value: string) {
        if (key === 'quilltip:sign-in-intent') w.__intentWrites.push(value)
        return set.call(this, key, value)
      }
    })
  })
  /** The mark the sign-in left: created or not, from its own write. */
  const mark = (page: Page) =>
    page.evaluate(() => {
      const writes = (window as unknown as { __intentWrites: string[] })
        .__intentWrites
      const marked = writes
        .map((text) => JSON.parse(text) as Record<string, unknown>)
        .filter((record) => record.signedIn === true)
      return marked.length === 0
        ? 'unmarked'
        : typeof marked.at(-1)!.createdBy === 'string'
          ? 'created'
          : 'signed in'
    })

  test('creating an account marks it created', async ({ page }) => {
    const dialog = await openFromTip(page, '/article', false)
    await fill(dialog, 'new.reader@example.com', 'Fresh1password')
    await press(dialog.getByRole('button', { name: 'Create account' }))
    await expect(dialog).toBeHidden()
    expect(await mark(page)).toBe('created')
  })

  test('signing in does not', async ({ page }) => {
    const dialog = await openFromTip(page)
    await fill(dialog, EMAIL, PASSWORD)
    await press(dialog.getByRole('button', { name: 'Sign in', exact: true }))
    await expect(dialog).toBeHidden()
    expect(await mark(page)).toBe('signed in')
  })

  test('the create form signing in to an account the email already has does not', async ({
    page,
  }) => {
    const dialog = await openFromTip(page, '/article', false)
    await fill(dialog, EMAIL, PASSWORD)
    await press(dialog.getByRole('button', { name: 'Create account' }))
    await expect(dialog).toBeHidden()
    expect(await mark(page)).toBe('signed in')
  })

  const release = (page: Page) =>
    page.evaluate(() => {
      const w = window as unknown as { releaseAuth?: () => void }
      const held = w.releaseAuth!
      w.releaseAuth = undefined
      held()
    })
  // A press on a control shown as unavailable: Playwright waits for an
  // enabled one, so the press is forced, to see that it does nothing.
  const pressAnyway = (target: Locator) =>
    hasTouch() ? target.tap({ force: true }) : target.click({ force: true })
  const gateHeld = (page: Page) =>
    page.waitForFunction(
      () =>
        typeof (window as unknown as { releaseAuth?: unknown }).releaseAuth ===
        'function'
    )

  test('while a create is on its way, the form cannot switch to signing in', async ({
    page,
  }) => {
    const dialog = await openFromTip(page, '/article?auth-gate', false)
    await fill(dialog, 'new.reader@example.com', 'Fresh1password')
    await press(dialog.getByRole('button', { name: 'Create account' }))
    await gateHeld(page)
    const other = dialog.getByRole('button', { name: 'I have an account' })
    await expect(other).toHaveAttribute('aria-disabled', 'true')
    await pressAnyway(other)
    await expect(
      dialog.getByRole('button', { name: 'Create account' })
    ).toBeVisible()
    await release(page)
    await expect(dialog).toBeHidden()
    expect(await mark(page)).toBe('created')
  })

  test('while the create form signs in to the email’s account, no passkey sign-in starts', async ({
    page,
  }) => {
    const dialog = await openFromTip(
      page,
      '/article?auth-gate&passkey-run=ok',
      false
    )
    await fill(dialog, EMAIL, PASSWORD)
    await press(dialog.getByRole('button', { name: 'Create account' }))
    await gateHeld(page)
    // The create is refused (the email has an account), and the form signs
    // in with what was typed, held at the gate again.
    await release(page)
    await gateHeld(page)
    const passkey = dialog.getByRole('button', {
      name: 'Sign in with a passkey',
    })
    await expect(passkey).toBeVisible()
    await expect(passkey).toHaveAttribute('aria-disabled', 'true')
    await pressAnyway(passkey)
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { passkeyFixture: { ceremonies: number } })
            .passkeyFixture.ceremonies
      )
    ).toBe(0)
    await release(page)
    await expect(dialog).toBeHidden()
    expect(await mark(page)).toBe('signed in')
  })

  test('a passkey sign-in does not', async ({ page }) => {
    const dialog = await openFromTip(page, '/article?passkey-run=ok')
    const passkey = dialog.getByRole('button', {
      name: 'Sign in with a passkey',
    })
    await expect(passkey).not.toHaveAttribute('data-loading')
    await press(passkey)
    await expect(dialog).toBeHidden()
    expect(await mark(page)).toBe('signed in')
  })
})

for (const width of [390, 320])
  test(`a passkey prompt nobody answers says where to look, and Cancel gives the form back at ${width}`, async ({
    page,
  }) => {
    await page.addInitScript(browserWithWebAuthn)
    await page.setViewportSize({ width, height: 700 })
    await page.goto('/signin?passkey-run=wait')
    const passkey = page.getByRole('button', { name: 'Sign in with a passkey' })
    await passkey.click()
    const look = page.getByText(
      'Still waiting. Look for a passkey prompt from your device or browser.'
    )
    await expect(look).toBeVisible({ timeout: 10_000 })
    // It fits in the usual font, and in a wide one.
    for (const wide of [false, true]) {
      if (wide) await setInAWideFont(page)
      const overflow = await horizontalOverflow(page)
      expect(
        overflow.scrollWidth,
        String(overflow.offenders)
      ).toBeLessThanOrEqual(overflow.width)
      for (const part of [look, page.getByRole('button', { name: 'Cancel' })])
        expect(await notWhole(part)).toEqual([])
    }
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(look).toHaveCount(0)
    await expect(passkey).not.toHaveAttribute('aria-busy', 'true')
  })

test('an intent built by hand still signs in, on the same page', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/article?hand-made&ceiling=50')
  await press(page.locator('[data-fixture="hand-made"]'))
  const dialog = sheet(page, 'Sign in to Quilltip')
  await expect(dialog).toBeVisible()
  await fill(dialog, EMAIL, PASSWORD)
  await press(dialog.getByRole('button', { name: 'Sign in', exact: true }))
  await expect(dialog).toBeHidden()
  await expect(page).toHaveURL(/\/article\?hand-made&ceiling=50$/)
  await expect(tipButton(page)).toHaveAttribute('data-phase', 'signed-in')
  await expect(tipButton(page)).toHaveAttribute('data-sends', '0')
  expect(errors).toEqual([])
})

test('a sheet opened without an intent drops one kept earlier in this tab', async ({
  page,
}) => {
  const stored = () =>
    page.evaluate(() => sessionStorage.getItem('quilltip:sign-in-intent'))
  const dialog = await openFromTip(page, '/article?hand-made')
  await expect(dialog.getByLabel('Email')).toBeVisible()
  await expect.poll(stored).not.toBeNull()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  // Past the press hold that follows a close.
  await page.waitForTimeout(500)
  await press(page.locator('[data-fixture="hand-made"]'))
  const plain = sheet(page, 'Sign in to Quilltip')
  await expect(plain.getByLabel('Email')).toBeVisible()
  await expect.poll(stored).toBeNull()
  await fill(plain, EMAIL, PASSWORD)
  await press(plain.getByRole('button', { name: 'Sign in', exact: true }))
  await expect(plain).toBeHidden()
  await expect(tipButton(page)).toHaveAttribute('data-phase', 'signed-in')
  expect(await stored()).toBeNull()
})

test.describe('errors are plain, specific and land on their field', () => {
  test('a wrong password says so, on the password field', async ({ page }) => {
    const dialog = await openFromTip(page)
    await fill(dialog, EMAIL, 'Wrong1password')
    await press(dialog.getByRole('button', { name: 'Sign in', exact: true }))
    const field = dialog.getByLabel('Password', { exact: true })
    await expect(field).toHaveAttribute('aria-invalid', 'true')
    await expect(dialog).toContainText(
      'Check your email and password. After several wrong tries, wait a few minutes before trying again.'
    )
    await expect.poll(async () => (await activeId(page)).name).toBe('password')
    await expect(tipButton(page)).toHaveAttribute('data-sends', '0')
  })

  test('no connection says so, and focus goes to the message', async ({
    page,
  }) => {
    const dialog = await openFromTip(page, '/article?offline')
    await fill(dialog, EMAIL, PASSWORD)
    await press(dialog.getByRole('button', { name: 'Sign in', exact: true }))
    await expect(dialog).toContainText(
      'We couldn’t confirm whether you signed in. Check your connection, then reload to see your account.'
    )
    await expect
      .poll(async () => (await activeId(page)).text)
      .toContain('We couldn’t confirm whether you signed in.')
  })

  test('an empty form points at the first field to fix', async ({ page }) => {
    const dialog = await openFromTip(page)
    await press(dialog.getByRole('button', { name: 'Sign in', exact: true }))
    await expect(dialog).toContainText('Enter your email.')
    await expect.poll(async () => (await activeId(page)).name).toBe('email')
  })

  test('password managers can fill it', async ({ page }) => {
    const dialog = await openFromTip(page)
    const form = dialog.locator('form')
    await expect(form).toHaveCount(1)
    const email = form.getByLabel('Email')
    const password = form.getByLabel('Password', { exact: true })
    await expect(email).toHaveAttribute('autocomplete', 'username')
    await expect(email).toHaveAttribute('type', 'email')
    await expect(password).toHaveAttribute('autocomplete', 'current-password')
    await expect(password).toHaveAttribute('type', 'password')
    await expect(password).not.toHaveAttribute('passwordrules')
    await press(dialog.getByRole('button', { name: 'Create an account' }))
    // A generated password always meets the server's rule.
    await expect(password).toHaveAttribute('autocomplete', 'new-password')
    await expect(password).toHaveAttribute(
      'passwordrules',
      'minlength: 8; maxlength: 256;'
    )
    for (const input of [email, password])
      expect(
        Number.parseFloat(
          await input.evaluate((el) => getComputedStyle(el).fontSize)
        )
      ).toBeGreaterThanOrEqual(16)
  })

  test('the Terms line is one sentence with a link, and no checkbox', async ({
    page,
  }) => {
    const dialog = await openFromTip(page)
    await expect(dialog.getByRole('checkbox')).toHaveCount(0)
    const terms = dialog.locator('.qt-signin__terms')
    await expect(terms).toHaveText('By continuing you agree to the Terms.')
    await expect(terms.getByRole('link', { name: 'Terms' })).toHaveAttribute(
      'href',
      '/terms'
    )
  })
})

test.describe('the /signin page', () => {
  test('from the sheet through the reset page to /signin, the tip comes back', async ({
    page,
  }) => {
    const dialog = await openFromTip(page, '/article?ceiling=75')
    // The intent is kept in this tab before any sign-in.
    await expect
      .poll(() =>
        page.evaluate(() => sessionStorage.getItem('quilltip:sign-in-intent'))
      )
      .not.toBeNull()
    // The sheet's own link hands it to the sign-in pages.
    await press(dialog.getByRole('link', { name: 'Forgot your password?' }))
    await page.waitForURL(/\/signin\/reset/)
    await page.goto('/signin?returnTo=%2Farticle%3Fceiling%3D75')
    await page.getByLabel('Email').fill(EMAIL)
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
    await press(page.getByRole('button', { name: 'Sign in', exact: true }))
    await page.waitForURL(/\/article/)
    await expect(tipButton(page)).toHaveAttribute('data-phase', 'signed-in')
    await expect(page.locator('[data-line-chosen]')).toHaveCount(1)
    // Within the ceiling ($0.75): the largest choice at or below it.
    await expect(tipButton(page)).toHaveText('Tip this line $0.50')
    await expect(tipButton(page)).toHaveAttribute('data-sends', '0')
    // Taken once: gone from storage.
    expect(
      await page.evaluate(() =>
        sessionStorage.getItem('quilltip:sign-in-intent')
      )
    ).toBeNull()
  })

  test('a /signin visit the sheet did not hand an intent to drops it', async ({
    page,
  }) => {
    const stored = () =>
      page.evaluate(() => sessionStorage.getItem('quilltip:sign-in-intent'))
    const dialog = await openFromTip(page, '/article?ceiling=75')
    await expect(dialog.getByLabel('Email')).toBeVisible()
    await expect.poll(stored).not.toBeNull()
    await page.keyboard.press('Escape')
    await page.goto('/signin?returnTo=%2Farticle%3Fceiling%3D75')
    await expect.poll(stored).toBeNull()
    await page.getByLabel('Email').fill(EMAIL)
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
    await press(page.getByRole('button', { name: 'Sign in', exact: true }))
    await page.waitForURL(/\/article/)
    await expect(tipButton(page)).toHaveAttribute('data-phase', 'signed-in')
    await expect(page.locator('[data-line-chosen]')).toHaveCount(0)
  })

  test('signs in and goes back to the path it came from', async ({ page }) => {
    await page.goto('/signin?returnTo=%2Farticle')
    await page.getByLabel('Email').fill(EMAIL)
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
    await press(page.getByRole('button', { name: 'Sign in', exact: true }))
    await page.waitForURL(/\/article$/)
    await expect(tipButton(page)).toHaveAttribute('data-phase', 'signed-in')
    await expect(tipButton(page)).toHaveAttribute('data-sends', '0')
  })

  for (const returnTo of [
    '//evil.example',
    'https://evil.example',
    '/%2F%2Fevil.example',
    '/%5Cevil.example',
  ])
    test(`never returns to ${returnTo}`, async ({ page }) => {
      await page.goto(`/signin?returnTo=${encodeURIComponent(returnTo)}`)
      await page.getByLabel('Email').fill(EMAIL)
      await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
      await press(page.getByRole('button', { name: 'Sign in', exact: true }))
      await page.waitForURL((url) => url.pathname === '/')
      expect(new URL(page.url()).host).toBe(
        new URL(test.info().project.use.baseURL!).host
      )
    })
})

test.describe('the page follows the person', () => {
  test('someone already signed in goes straight back, with no sign-in page left behind', async ({
    page,
  }) => {
    await page.goto('/signin?returnTo=%2Farticle')
    await page.getByLabel('Email').fill(EMAIL)
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
    await press(page.getByRole('button', { name: 'Sign in', exact: true }))
    await page.waitForURL(/\/article$/)
    await page.goto('/signin?returnTo=%2Farticle%3Fceiling%3D75')
    await page.waitForURL(/\/article\?ceiling=75$/)
    await expect(page.getByRole('button', { name: 'Sign in' })).toHaveCount(0)
    // Replaced, not pushed: Back does not land on the sign-in page.
    await page.goBack()
    await expect(page).toHaveURL(/\/article$/)
  })

  test('the heading says what the form does', async ({ page }) => {
    await page.goto('/signin')
    const heading = page.getByRole('heading', { level: 1 })
    await expect(heading).toHaveText('Sign in to Quilltip')
    await press(page.getByRole('button', { name: 'Create an account' }))
    await expect(heading).toHaveText('Create your account')
    await press(page.getByRole('button', { name: 'I have an account' }))
    await expect(heading).toHaveText('Sign in to Quilltip')
    await page.goto('/signin?mode=create')
    await expect(heading).toHaveText('Create your account')
  })

  test('a password that breaks the rule says the rule once', async ({
    page,
  }) => {
    await page.goto('/signin?mode=create')
    await page.getByLabel('Email').fill('new.reader@example.com')
    await page.getByLabel('Password', { exact: true }).fill('seven77')
    await press(page.getByRole('button', { name: 'Create account' }))
    const form = page.locator('form')
    await expect(form).toContainText('Use at least 8 characters.')
    expect((await form.innerText()).match(/8 characters/g)).toHaveLength(1)
  })
})

test.describe('nothing moves under the pointer', () => {
  // An invalid last field, then a press on the button: the field blurs as
  // the press starts, and nothing may appear then and move the button.
  // Errors come with the press itself, so the press lands.
  // Where layout puts the button. A press may scale it about its centre
  // (the pressed state, a transform); only a change of place moves it
  // from under the pointer.
  const placeOf = (button: Locator) =>
    button.evaluate((el: HTMLElement) => {
      let x = 0
      let y = 0
      let at: HTMLElement | null = el
      while (at) {
        x += at.offsetLeft
        y += at.offsetTop
        at = at.offsetParent as HTMLElement | null
      }
      return { x, y, width: el.offsetWidth, height: el.offsetHeight }
    })

  async function pressStays(page: Page, button: Locator, landed: Locator) {
    const before = await placeOf(button)
    const box = (await button.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    const during = await placeOf(button)
    await page.mouse.up()
    expect(during).toEqual(before)
    await expect(landed).toBeVisible()
  }

  test('signing in', async ({ page }) => {
    await page.goto('/signin')
    await page.getByLabel('Email').fill(EMAIL)
    await page.getByLabel('Password', { exact: true }).focus()
    await pressStays(
      page,
      page.getByRole('button', { name: 'Sign in', exact: true }),
      page.getByText('Enter your password.')
    )
  })

  test('creating an account', async ({ page }) => {
    await page.goto('/signin?mode=create')
    await page.getByLabel('Email').fill('new.reader@example.com')
    await page.getByLabel('Password', { exact: true }).fill('seven77')
    await pressStays(
      page,
      page.getByRole('button', { name: 'Create account' }),
      page.getByText('Use at least 8 characters.')
    )
  })

  test('choosing a new password', async ({ page }) => {
    await page.goto('/signin/reset#code=12345678')
    await page.getByLabel('Email', { exact: true }).fill(EMAIL)
    await page.getByLabel('New password').fill('short')
    await pressStays(
      page,
      page.getByRole('button', { name: 'Change password' }),
      page.getByText('Use at least 8 characters.')
    )
  })
})

test('the page shows only its words, in both forms', async ({ page }) => {
  // No source text (a comment, a stray brace) ever reaches the reader.
  for (const path of ['/signin', '/signin?mode=create', '/signin/reset']) {
    await page.goto(path)
    const text = await page.locator('#root').innerText()
    expect(text, path).not.toMatch(/\/\/|\/\*|\{|\}/)
  }
})

test.describe('the way back is returnTo', () => {
  test('next is not read on /signin: it goes to Today', async ({ page }) => {
    await page.goto('/signin?next=%2Farticle')
    await page.getByLabel('Email').fill(EMAIL)
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
    await press(page.getByRole('button', { name: 'Sign in', exact: true }))
    await page.waitForURL((url) => url.pathname === '/')
  })

  test('it is carried through a password reset and back to sign in', async ({
    page,
  }) => {
    await page.goto('/signin?returnTo=%2Farticle')
    await expect(
      page.getByRole('link', { name: 'Forgot your password?' })
    ).toHaveAttribute('href', '/signin/reset?returnTo=%2Farticle')
    await page.goto('/signin/reset?returnTo=%2Farticle#code=12345678')
    await page.getByLabel('Email', { exact: true }).fill(EMAIL)
    await page.getByLabel('New password').fill('Brand1newpass')
    await press(page.getByRole('button', { name: 'Change password' }))
    await expect(
      page.locator('#content').getByRole('link', { name: 'Sign in' })
    ).toHaveAttribute('href', '/signin?returnTo=%2Farticle')
  })
})

test.describe('resetting a password', () => {
  test('asks for a code, then a new password, then sign in with it', async ({
    page,
  }) => {
    await page.goto('/signin')
    await page.getByLabel('Email', { exact: true }).fill(EMAIL)
    // The email typed there fills the reset page.
    await press(page.getByRole('link', { name: 'Forgot your password?' }))
    await page.waitForURL(/\/signin\/reset$/)
    await expect(page.getByLabel('Email', { exact: true })).toHaveValue(EMAIL)
    await press(page.getByRole('button', { name: 'Send a code' }))
    await expect
      .poll(async () => (await activeId(page)).text)
      .toBe('Check your email')
    await press(page.getByRole('button', { name: 'Enter your code' }))
    await page.getByLabel('Code from the email').fill('12345678')
    await page.getByLabel('New password').fill('Brand1newpass')
    await press(page.getByRole('button', { name: 'Change password' }))
    await expect(
      page.getByText('Your password is changed. Sign in with it.')
    ).toBeVisible()
    await press(page.locator('#content').getByRole('link', { name: 'Sign in' }))
    await page.waitForURL(/\/signin$/)
    await page.getByLabel('Email', { exact: true }).fill(EMAIL)
    await page.getByLabel('Password', { exact: true }).fill('Brand1newpass')
    await press(page.getByRole('button', { name: 'Sign in', exact: true }))
    await page.waitForURL((url) => url.pathname === '/')
  })

  test('a link from the email opens on the code, filled in', async ({
    page,
  }) => {
    const seen: string[] = []
    page.on('request', (request) => seen.push(request.url()))
    page.on('console', (message) => seen.push(message.text()))
    await page.goto('/signin/reset#code=12345678')
    await expect(page.getByLabel('Code from the email')).toHaveValue('12345678')
    await expect(page.getByLabel('New password')).toHaveAttribute(
      'autocomplete',
      'new-password'
    )
    // Read once, then gone from the address; never in a request or the log.
    await expect.poll(() => new URL(page.url()).hash).toBe('')
    expect(new URL(page.url()).pathname).toBe('/signin/reset')
    // A reload has no code to read: it opens on asking for one.
    await page.reload()
    await expect(
      page.getByRole('button', { name: 'Send a code' })
    ).toBeVisible()
    await expect(page.getByLabel('Code from the email')).toHaveCount(0)
    expect(seen.filter((text) => text.includes('12345678'))).toEqual([])
  })

  test('a wrong code says so, on the code field', async ({ page }) => {
    await page.goto('/signin/reset#code=87654321')
    await page.getByLabel('Email', { exact: true }).fill(EMAIL)
    await page.getByLabel('New password').fill('Brand1newpass')
    await press(page.getByRole('button', { name: 'Change password' }))
    await expect(page.getByLabel('Code from the email')).toHaveAttribute(
      'aria-invalid',
      'true'
    )
    await expect(page.getByText(/That code didn’t work/)).toBeVisible()
    await expect.poll(async () => (await activeId(page)).name).toBe('code')
  })
})

// A button that fills its row takes a second row for its words. It never
// ends them in an ellipsis: the whole words are then only in its name, which
// a person who reads the page does not get.
test.describe('large text cuts no button', () => {
  test.beforeEach(async ({ page }, info) => {
    test.skip(!/-390$/.test(info.project.name), 'widths set here')
    await page.addInitScript(browserWithWebAuthn)
  })

  // The words that take a button's place for a press before the page is ready.
  const held = 'One moment…'

  for (const [font, wide] of FONTS) {
    /** The words of these buttons read whole on a 320 and a 390 px phone. */
    const readWhole = async (
      page: Page,
      root: Locator,
      names: string[],
      step: string
    ) => {
      if (wide) await setInAWideFont(page)
      const buttons = root.locator('.qt-button[data-block]:visible')
      await expect(buttons).toHaveText(names)
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 })
        await page.evaluate(() => {
          document.documentElement.style.fontSize = '200%'
        })
        await page.screenshot({
          path: test.info().outputPath(`${step}-${width}.png`),
          fullPage: true,
        })
        const at = `${step}, ${width} px`
        for (const button of await buttons.all()) {
          expect(await unreadableWords(button), at).toEqual([])
          // WebKit gives the place of the words before an ellipsis only.
          const hidden = await button
            .locator('.qt-button__label')
            .evaluate((label) => label.scrollWidth - label.clientWidth)
          expect(hidden, at).toBeLessThanOrEqual(1)
          const box = (await button.boundingBox())!
          expect(box.x, at).toBeGreaterThanOrEqual(0)
          expect(box.x + box.width, at).toBeLessThanOrEqual(width)
        }
        // Under a sheet lies the fixture's article, with sizes of its own.
        if (step !== 'sheet') expect(await pastTheEdge(page), at).toEqual([])
      }
      await page.evaluate(() => {
        document.documentElement.style.fontSize = ''
      })
    }

    test(`on the page, in ${font}`, async ({ page }) => {
      const form = page.locator('.qt-signin')
      await page.goto('/signin?first-paint=open&passkey-registration=open')
      await expect(
        page.getByRole('button', { name: 'Sign in with a passkey' })
      ).toHaveAttribute('data-variant', 'primary')
      await readWhole(
        page,
        form,
        ['Sign in with a passkey', `Sign in${held}`, 'Create an account'],
        'sign-in'
      )
      await press(page.getByRole('button', { name: 'Create an account' }))
      await readWhole(
        page,
        form,
        [`Create account${held}`, 'I have an account'],
        'create'
      )
    })

    test(`while a password is reset, in ${font}`, async ({ page }) => {
      const form = page.locator('.qt-signin')
      await page.goto('/signin/reset')
      await readWhole(page, form, ['Send a code'], 'ask')
      await page.getByLabel('Email', { exact: true }).fill(EMAIL)
      await press(page.getByRole('button', { name: 'Send a code' }))
      await readWhole(page, form, ['Enter your code'], 'sent')
      await press(page.getByRole('button', { name: 'Enter your code' }))
      await readWhole(page, form, ['Change password'], 'code')
      await page.getByLabel('Code from the email').fill('12345678')
      await page.getByLabel('New password').fill('Brand1newpass')
      await press(page.getByRole('button', { name: 'Change password' }))
      await readWhole(page, form, ['Sign in'], 'done')
    })

    test(`in the sheet over an article, in ${font}`, async ({ page }) => {
      const dialog = await openFromTip(page)
      await readWhole(
        page,
        dialog,
        [`Sign in${held}`, 'Create an account', 'Sign in with a passkey'],
        'sheet'
      )
    })
  }
})

test.describe('fit and contrast', () => {
  for (const scheme of ['light', 'dark'] as const)
    test(`the sheet meets contrast (${scheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme })
      const dialog = await openFromTip(page)
      await page.waitForFunction(() =>
        document
          .getAnimations()
          .every(
            (a) =>
              a.playState !== 'running' ||
              a.effect?.getComputedTiming().iterations === Infinity
          )
      )
      await press(dialog.getByRole('button', { name: 'Sign in', exact: true }))
      await expect(dialog).toContainText('Enter your email.')
      expect(await auditTextContrast(page)).toEqual([])
      expect(await auditControlContrast(page)).toEqual([])
    })

  test('no horizontal scroll at 360', async ({ page }) => {
    test.skip(!hasTouch(), 'phone width')
    await page.setViewportSize({ width: 360, height: 760 })
    await openFromTip(page)
    const overflow = await horizontalOverflow(page)
    expect(
      overflow.scrollWidth,
      String(overflow.offenders)
    ).toBeLessThanOrEqual(overflow.width)
  })
})

/**
 * The page draws the passkey button only in a browser with WebAuthn
 * (`lib/passkey/support.ts`). The fixture's stand-in flow never calls
 * WebAuthn, so these suites set what the page sees, the same in every
 * engine: Playwright's WebKit on Linux has no WebAuthn (it defines
 * `PublicKeyCredential` as a plain object, not a constructor), while
 * Chromium and WebKit on macOS have it. A real ceremony runs in
 * e2e/passkey-account.spec.ts.
 */
function browserWithWebAuthn() {
  if (typeof window.PublicKeyCredential !== 'function') {
    Object.defineProperty(window, 'PublicKeyCredential', {
      configurable: true,
      writable: true,
      value: function PublicKeyCredential() {},
    })
  }
  if (typeof navigator.credentials?.create !== 'function') {
    const refuse = () =>
      Promise.reject(
        new DOMException('Not in this fixture.', 'NotAllowedError')
      )
    Object.defineProperty(navigator, 'credentials', {
      configurable: true,
      value: { create: refuse, get: refuse },
    })
  }
}

function browserWithoutWebAuthn() {
  Object.defineProperty(window, 'PublicKeyCredential', {
    configurable: true,
    writable: true,
    value: undefined,
  })
}

// A browser without passkeys (some in-app browsers) gets the email form
// alone, with no passkey button, and loads and asks for nothing of the
// passkey.
test.describe('a browser without passkeys', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(browserWithoutWebAuthn)
  })

  test('shows the email form alone, and asks for no challenge', async ({
    page,
  }) => {
    await page.goto('/signin')
    await expect(page.getByLabel('Email')).toBeEditable()
    await expect(page.getByLabel('Password', { exact: true })).toBeEditable()
    await expect(
      page.getByRole('button', { name: 'Sign in', exact: true })
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Sign in with a passkey' })
    ).toHaveCount(0)
    // Long enough for a load to have started if anything asked for it (a
    // browser with WebAuthn loads at once: the tests below).
    await page.waitForTimeout(500)
    expect(
      await page.evaluate(() => {
        const f = (
          window as unknown as {
            passkeyFixture?: { loads: number; challenges: number }
          }
        ).passkeyFixture
        return { loads: f?.loads ?? 0, challenges: f?.challenges ?? 0 }
      })
    ).toEqual({ loads: 0, challenges: 0 })
  })
})

// The passkey button's code loads after the page. The fixture's stand-in
// (fixtures/signin/passkeyFlow.ts) holds that load at a gate or fails it
// once; a run counts one ceremony.
test.describe('the passkey button loads after the page', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(browserWithWebAuthn)
  })

  const passkey = (page: Page) =>
    page.getByRole('button', { name: 'Sign in with a passkey' })
  const fixture = (page: Page) =>
    page.evaluate(() => {
      const f = (
        window as unknown as {
          passkeyFixture: { loads: number; ceremonies: number }
        }
      ).passkeyFixture
      return { loads: f.loads, ceremonies: f.ceremonies }
    })
  const challenges = (page: Page) =>
    page.evaluate(
      () =>
        (window as unknown as { passkeyFixture?: { challenges: number } })
          .passkeyFixture?.challenges ?? 0
    )
  const loaded = (page: Page) =>
    page.evaluate(
      () =>
        (window as unknown as { passkeyFixture?: { loads: number } })
          .passkeyFixture?.loads ?? 0
    )

  test('nothing of the passkey loads, and nothing is asked, while the session check is going', async ({
    page,
  }) => {
    await page.goto('/signin?auth-loading')
    await expect(passkey(page)).toHaveAttribute('aria-busy', 'true')
    // Long enough for a load to have started if anything asked for it.
    await page.waitForTimeout(500)
    expect(await loaded(page)).toBe(0)
    expect(await challenges(page)).toBe(0)
    await page.evaluate(() =>
      (
        window as unknown as { signinFixtureAuth: { settle: () => void } }
      ).signinFixtureAuth.settle()
    )
    await expect(passkey(page)).not.toHaveAttribute('data-loading')
    expect(await loaded(page)).toBe(1)
    expect(await challenges(page)).toBe(1)
  })

  test('busy until the challenge is held, then one press opens one ceremony', async ({
    page,
  }) => {
    await page.goto('/signin?passkey-challenge=gate')
    await expect.poll(() => loaded(page)).toBe(1)
    // The code is here, its challenge is not: still busy.
    await expect(passkey(page)).toHaveAttribute('aria-busy', 'true')
    await page.evaluate(() =>
      (
        window as unknown as {
          passkeyFixture: { releaseChallenge: () => void }
        }
      ).passkeyFixture.releaseChallenge()
    )
    await expect(passkey(page)).not.toHaveAttribute('data-loading')
    await press(passkey(page))
    await expect.poll(() => fixture(page)).toEqual({ loads: 1, ceremonies: 1 })
  })

  test('busy while it loads, the email form works meanwhile, and one ready press opens one ceremony', async ({
    page,
  }) => {
    await page.goto('/signin?passkey-load=gate')
    await expect(passkey(page)).toHaveAttribute('data-loading', 'true')
    await expect(passkey(page)).toHaveAttribute('aria-busy', 'true')
    // The email form is usable while the passkey code loads.
    await page.getByLabel('Email').fill(EMAIL)
    await expect(page.getByLabel('Email')).toHaveValue(EMAIL)
    // A press while busy lands (forced past the busy state, as a finger
    // would) and is ignored: no ceremony.
    if (hasTouch()) await passkey(page).tap({ force: true })
    else await passkey(page).click({ force: true })
    expect(await fixture(page)).toEqual({ loads: 1, ceremonies: 0 })
    await page.evaluate(() =>
      (
        window as unknown as { passkeyFixture: { release: () => void } }
      ).passkeyFixture.release()
    )
    await expect(passkey(page)).not.toHaveAttribute('data-loading')
    await press(passkey(page))
    await expect.poll(() => fixture(page)).toEqual({ loads: 1, ceremonies: 1 })
  })

  test('a failed load says so, a press loads it again, and the next press opens one ceremony', async ({
    page,
  }) => {
    await page.goto('/signin?passkey-load=fail-once')
    const note = page.getByText(
      'Passkeys did not load. Tap to try again, or use your email.'
    )
    await expect(note).toBeVisible()
    await expect(passkey(page)).not.toHaveAttribute('data-loading')
    await expect(page.getByLabel('Email')).toBeEditable()
    // The press after a failure loads again; it opens no ceremony itself.
    await press(passkey(page))
    await expect(note).toBeHidden()
    await expect.poll(() => fixture(page)).toEqual({ loads: 2, ceremonies: 0 })
    await expect(passkey(page)).not.toHaveAttribute('data-loading')
    await press(passkey(page))
    await expect.poll(() => fixture(page)).toEqual({ loads: 2, ceremonies: 1 })
  })
})

// While passkeys cannot be made here a newcomer has none: the email form
// leads, and the passkey stays under it for people who already have one.
// When the switch is open the passkey leads. The order is the one known at
// the form's first paint (`?first-paint=` stands in for the /signin page's
// server read) and never changes after it.
test.describe('the order of the ways in follows the passkey switch', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(browserWithWebAuthn)
  })
  const passkey = (page: Page) =>
    page.getByRole('button', { name: 'Sign in with a passkey' })
  const submit = (page: Page) =>
    page.getByRole('button', { name: 'Sign in', exact: true })
  const primaries = (page: Page) =>
    page.locator('.qt-signin [data-variant="primary"]')
  const above = async (page: Page, a: Locator, b: Locator) => {
    const [boxA, boxB] = [await a.boundingBox(), await b.boundingBox()]
    return boxA!.y + boxA!.height <= boxB!.y
  }
  const answered = (page: Page) =>
    page.evaluate(
      () =>
        (window as unknown as { registrationAnswered: boolean })
          .registrationAnswered
    )
  const ceremonies = (page: Page) =>
    page.evaluate(
      () =>
        (window as unknown as { passkeyFixture: { ceremonies: number } })
          .passkeyFixture.ceremonies
    )
  async function emailLeads(page: Page) {
    await expect(passkey(page)).toBeVisible()
    await expect(submit(page)).toHaveAttribute('data-variant', 'primary')
    await expect(primaries(page)).toHaveCount(1)
    await expect(passkey(page)).toHaveAttribute('data-variant', 'quiet')
    const leadIn = page.getByText('Already have a passkey?')
    await expect(leadIn).toBeVisible()
    await expect(page.getByText('Or with your email')).toHaveCount(0)
    expect(await above(page, submit(page), leadIn)).toBe(true)
    expect(await above(page, leadIn, passkey(page))).toBe(true)
    // The email field still comes first for the keyboard.
    await expect(
      page.locator('.qt-signin input, .qt-signin button').first()
    ).toHaveAccessibleName('Email')
  }

  for (const [name, search] of [
    ['closed', '?first-paint=closed'],
    ['not known at mount, not answered', '?passkey-registration=pending'],
    ['not known at mount, and the read fails', '?passkey-registration=error'],
  ] as const) {
    test(`${name}: the email form leads, and the passkey is quiet under it`, async ({
      page,
    }) => {
      await page.goto(`/signin${search}`)
      await emailLeads(page)
    })
  }

  test('open at the first paint: the passkey leads, above the email form, and nothing moves', async ({
    page,
  }) => {
    await page.goto('/signin?first-paint=open&passkey-registration=open')
    await expect(passkey(page)).toHaveAttribute('data-variant', 'primary')
    await expect(primaries(page)).toHaveCount(1)
    await expect(submit(page)).toHaveAttribute('data-variant', 'secondary')
    await expect(page.getByText('Or with your email')).toBeVisible()
    await expect(page.getByText('Already have a passkey?')).toHaveCount(0)
    const email = page.getByLabel('Email')
    expect(await above(page, passkey(page), email)).toBe(true)
    const before = (await email.boundingBox())!.y
    await page.waitForTimeout(500)
    expect((await email.boundingBox())!.y).toBe(before)
  })

  test('open at the first paint of a create form: "I have an account" gives the open order', async ({
    page,
  }) => {
    await page.goto(
      '/signin?mode=create&first-paint=open&passkey-registration=open'
    )
    await press(page.getByRole('button', { name: 'I have an account' }))
    await expect(passkey(page)).toHaveAttribute('data-variant', 'primary')
    expect(await above(page, passkey(page), page.getByLabel('Email'))).toBe(
      true
    )
  })

  test('an open answer that arrives after the first paint moves nothing, and a press meanwhile runs one ceremony', async ({
    page,
  }) => {
    await page.goto('/signin?passkey-registration=late-open')
    await emailLeads(page)
    await expect(passkey(page)).not.toHaveAttribute('data-loading')
    // Marks this button, to see it is the same one after the answer.
    await passkey(page).evaluate((el) => {
      ;(el as unknown as { kept: boolean }).kept = true
    })
    const email = page.getByLabel('Email')
    const before = (await email.boundingBox())!.y
    expect(await answered(page)).toBe(false)
    await press(passkey(page))
    await expect.poll(() => answered(page)).toBe(true)
    await emailLeads(page)
    expect((await email.boundingBox())!.y).toBe(before)
    expect(
      await passkey(page).evaluate(
        (el) => (el as unknown as { kept?: boolean }).kept === true
      )
    ).toBe(true)
    await expect.poll(() => ceremonies(page)).toBe(1)
    await page.waitForTimeout(300)
    expect(await ceremonies(page)).toBe(1)
  })
})

test.describe('confirm it is you, over the sheet it was asked from', () => {
  const changeSheet = (page: Page) => sheet(page, 'Where your earnings go')
  const changeButton = (page: Page) =>
    changeSheet(page).getByRole('button', { name: 'Change where earnings go' })
  const confirmSheet = (page: Page) => sheet(page, 'Confirm it’s you')
  const saves = (page: Page) =>
    changeSheet(page).locator('[data-saves]').getAttribute('data-saves')

  async function refused(page: Page) {
    await page.goto('/confirm?as-reader')
    await press(
      page.getByRole('button', { name: 'Open where your earnings go' })
    )
    await settled(changeSheet(page))
    await press(changeButton(page))
    await expect(
      changeSheet(page).getByText(
        'To change where your earnings go, confirm it’s you.'
      )
    ).toBeVisible()
    expect(await saves(page)).toBe('0')
  }

  test('the password of the signed-in account confirms; the change waits for its own press', async ({
    page,
  }) => {
    await refused(page)
    await press(
      changeSheet(page).getByRole('button', { name: 'Confirm it’s you' })
    )
    const dialog = confirmSheet(page)
    await expect(dialog).toBeVisible()
    await settled(dialog)
    // The email is the signed-in one, shown, not a field to change.
    await expect(dialog).toContainText(`Signed in as ${EMAIL}`)
    await expect(dialog.getByRole('textbox', { name: 'Email' })).toHaveCount(0)
    await dialog.getByLabel('Password').fill(PASSWORD)
    await press(dialog.getByRole('button', { name: 'Confirm', exact: true }))
    await expect(dialog).toBeHidden()
    // The sheet it was asked from is still open, saying so, and nothing
    // was saved yet: focus is on the change itself.
    await expect(changeSheet(page)).toBeVisible()
    await expect(changeSheet(page).getByText('Confirmed.')).toBeVisible()
    expect((await activeId(page)).text).toBe('Change where earnings go')
    expect(await saves(page)).toBe('0')
    await press(changeButton(page))
    await expect.poll(() => saves(page)).toBe('1')
    // Confirmed on the session held: no new sign-in was made.
    expect(
      await page.evaluate(() =>
        (
          window as unknown as {
            signinFixtureState: () => { signIns: number; confirmed?: boolean }
          }
        ).signinFixtureState()
      )
    ).toMatchObject({ signIns: 0, confirmed: true })
  })

  test('a wrong password says so and confirms nothing', async ({ page }) => {
    await refused(page)
    await press(
      changeSheet(page).getByRole('button', { name: 'Confirm it’s you' })
    )
    const dialog = confirmSheet(page)
    await settled(dialog)
    await dialog.getByLabel('Password').fill('not the password')
    await press(dialog.getByRole('button', { name: 'Confirm', exact: true }))
    await expect(dialog).toContainText('That password does not match.')
    await expect(dialog).toBeVisible()
  })

  test('closing it changes nothing, and the sheet under it stays open', async ({
    page,
  }) => {
    await refused(page)
    await press(
      changeSheet(page).getByRole('button', { name: 'Confirm it’s you' })
    )
    const dialog = confirmSheet(page)
    await settled(dialog)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(changeSheet(page)).toBeVisible()
    await expect(changeSheet(page).getByText('Nothing changed.')).toBeVisible()
    expect(await saves(page)).toBe('0')
  })
})
