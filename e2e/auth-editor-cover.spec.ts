/**
 * R75 editor cover during sign-in re-check (real Chromium & WebKit against the
 * local anonymous Convex backend):
 * 1. Online wake after token expiry: blank cover immediately, role="status"
 *    notice after ~1 s, keeps editor mounted (scroll place, Undo over cover,
 *    desktop focus & caret restored without TitleField stealing focus, and no
 *    scripted focus on touch phones).
 * 2. Offline wake after token expiry covers nothing: the writer goes on, on
 *    this device only. Back online the check can be answered: the page, or an
 *    open link sheet inside its dialog, is covered until it is, and the words
 *    and the typed URL are there again. A check with no answer in ten seconds
 *    counts as offline. A sign-out or another account's sign-in in another tab
 *    covers the draft offline too, and its words stay their writer's.
 * 3. Signed out or switched to another account while covered: editor unmounts
 *    and PublishSheet closes with zero words leaked to the next viewer.
 * 4. Publish before and after dispatch while covered: unsent Publish holds
 *    until the same writer is confirmed; in-flight Publish delivers its result
 *    once the cover lifts.
 * 5. A draft without an owner: covered from a sign-in in another tab until this
 *    page knows the account, in one piece; a guest who stays signed out is
 *    never covered.
 * 6. Another person's draft: a check brings none of its words into the page.
 * 7. The Publish sheet stays covered until it has left the page.
 * 8. A key or a tap meant for the covered draft shows the notice at once, and
 *    goes nowhere. A letter still being composed as the cover comes is kept.
 * 9. The session ends in the middle of a word: the page waits a moment before
 *    it loads again, and no key opens the draft or gets into it meanwhile.
 */
import { randomBytes } from 'crypto'
import {
  expect,
  type BrowserContext,
  type Locator,
  type Page,
  type Route,
} from '@playwright/test'
import { ConvexHttpClient } from 'convex/browser'

import { api } from '../convex/_generated/api'
import { test } from './auth/test'

const CONVEX_URL = process.env.AUTH_E2E_CONVEX_URL
const localBackend =
  CONVEX_URL &&
  ['127.0.0.1', 'localhost'].includes(new URL(CONVEX_URL).hostname)

test.skip(!localBackend, 'Needs the local backend: bun run test:e2e:auth')

const tokenKey = () =>
  `__convexAuthJWT_${CONVEX_URL!.replace(/[^a-zA-Z0-9]/g, '')}`
const refreshKey = () =>
  `__convexAuthRefreshToken_${CONVEX_URL!.replace(/[^a-zA-Z0-9]/g, '')}`

type Tokens = { token: string; refreshToken: string }

/** The editor's own cover, its body and its sentence. The link sheet stands
 * closed in the page once its code has come, with a cover of its own. */
const PAGE_COVER = '.qt-write > .qt-write__cover-wrap >'
const PAGE_BODY = `${PAGE_COVER} .qt-write__covered-body`
const PAGE_SAYS = `${PAGE_COVER} [data-write-cover] [role="status"]`

async function sessionOf(account: {
  email: string
  password: string
}): Promise<Tokens> {
  const client = new ConvexHttpClient(CONVEX_URL!)
  const result = (await client.action(api.auth.signIn, {
    provider: 'password',
    params: { ...account, flow: 'signIn' },
  })) as { tokens?: Tokens | null }
  if (!result.tokens) throw new Error('no session')
  return result.tokens
}

async function newAccount(name = 'Cover Writer'): Promise<{
  email: string
  password: string
}> {
  const account = {
    email: `cover-${randomBytes(6).toString('hex')}@example.test`,
    password: `Aa1${randomBytes(12).toString('hex')}`,
  }
  const client = new ConvexHttpClient(CONVEX_URL!)
  for (let attempt = 1; ; attempt++) {
    try {
      await client.action(api.auth.signIn, {
        provider: 'password',
        params: { ...account, flow: 'signUp', name },
      })
      return account
    } catch (error) {
      try {
        await sessionOf(account)
        return account
      } catch {
        if (attempt >= 3) throw error
      }
    }
  }
}

async function draftTitles(tokens: Tokens): Promise<string[]> {
  const client = new ConvexHttpClient(CONVEX_URL!)
  client.setAuth(tokens.token)
  const drafts = (await client.query(api.articles.getUserDrafts, {})) as {
    title: string
  }[]
  return drafts.map((d) => d.title)
}

/** Installs an adjustable Date.now offset so tests can simulate waking a tab
 * past its JWT expiry (`sessionClock.ts`) without mocking auth or Convex. */
async function installClockOffset(context: BrowserContext) {
  await context.addInitScript(() => {
    const realNow = Date.now.bind(Date)
    ;(window as { __clockOffsetMs?: number }).__clockOffsetMs = 0
    Date.now = () =>
      realNow() +
      ((window as { __clockOffsetMs?: number }).__clockOffsetMs ?? 0)
  })
}

/** Waits out the second in which the token was issued. A page asks for a new
 * one as soon as it opens; within the same second the server gives the same
 * text again, and the page then watches for no expiry. */
async function pastItsSecond({ token }: Tokens) {
  const { iat } = JSON.parse(
    Buffer.from(token.split('.')[1]!, 'base64url').toString()
  ) as { iat: number }
  const left = (iat + 1) * 1_000 + 50 - Date.now()
  if (left > 0) await new Promise((resolve) => setTimeout(resolve, left))
}

/** From a page that runs nothing: the sign-in page would see the token while
 * it starts, and leave for Today in the middle of the next step. Each browser
 * gets a sign-in of its own: a session opened twice ends when the second one
 * renews it more than 10 seconds after the first. */
async function seedTokens(page: Page, tokens: Tokens) {
  await pastItsSecond(tokens)
  await page.goto('/icons.svg')
  await page.evaluate(
    ([tk, rk, value]) => {
      localStorage.setItem(tk, value.token)
      localStorage.setItem(rk, value.refreshToken)
      localStorage.setItem('quilltip:shell:signed-in', '1')
    },
    [tokenKey(), refreshKey(), tokens] as const
  )
}

async function storeFromAnotherPage(context: BrowserContext, tokens: Tokens) {
  const other = await context.newPage()
  await other.goto('/signin')
  await other.evaluate(
    ([tk, rk, value]) => {
      localStorage.setItem(tk, value.token)
      localStorage.setItem(rk, value.refreshToken)
      localStorage.setItem('quilltip:shell:signed-in', '1')
    },
    [tokenKey(), refreshKey(), tokens] as const
  )
  await other.close()
}

async function signOutFromAnotherPage(context: BrowserContext) {
  const other = await context.newPage()
  await other.goto('/signin')
  await other.evaluate(
    ([tk, rk]) => {
      localStorage.removeItem(tk)
      localStorage.removeItem(rk)
      localStorage.removeItem('quilltip:shell:signed-in')
    },
    [tokenKey(), refreshKey()] as const
  )
  await other.close()
}

const isRefreshRequest = (url: string, postData: string | null) =>
  url.includes('/api/action') &&
  (postData ?? '').includes('"path":"auth:signIn"') &&
  (postData ?? '').includes('refreshToken')

/** Holds the next refresh action until `release()` is called, and counts
 * completed refreshes so callers can wait until the initial mount refresh has
 * installed `sessionClock.monitorToken`. */
async function holdNextRefresh(page: Page) {
  let heldRoute: Route | null = null
  let hit!: () => void
  const reached = new Promise<void>((r) => (hit = r))
  let armed = false
  let completedRefreshes = 0
  page.on('response', (res) => {
    const req = res.request()
    if (isRefreshRequest(req.url(), req.postData())) completedRefreshes += 1
  })
  await page.route('**/api/action', async (route) => {
    const req = route.request()
    if (armed && isRefreshRequest(req.url(), req.postData())) {
      armed = false
      heldRoute = route
      hit()
      return
    }
    await route.continue()
  })
  return {
    waitForFreshToken: async () => {
      await expect
        .poll(() => completedRefreshes, { timeout: 15_000 })
        .toBeGreaterThan(0)
    },
    arm: () => {
      armed = true
    },
    reached,
    release: async () => {
      const r = heldRoute
      heldRoute = null
      if (r) await r.continue()
    },
  }
}

/** Simulates a device waking past the token's 1-hour expiry. */
async function wakePastTokenExpiry(page: Page) {
  await page.evaluate(() => {
    const w = window as { __clockOffsetMs?: number }
    w.__clockOffsetMs = (w.__clockOffsetMs ?? 0) + 2 * 60 * 60 * 1_000
    document.dispatchEvent(new Event('visibilitychange'))
  })
}

/** A deliberate press on a button of a sheet that has just come. The sheet
 * takes no pointer's press for 400 ms, so that a second tap on the button
 * that opened it does nothing: the press comes after its first frame and
 * that time. */
async function pressWhenSettled(target: Locator) {
  const page = target.page()
  await expect(target).toBeVisible({ timeout: 10_000 })
  await page.evaluate(
    () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() => setTimeout(done, 0))
      )
  )
  await page.waitForTimeout(450)
  await target.click()
}

/** Offline, and the page knows it. */
async function goOffline(context: BrowserContext, page: Page) {
  await context.setOffline(true)
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false)
}

/** The words in the editor, letter for letter, covered or not. */
const wordsIn = (page: Page) =>
  page.locator('.qt-write .ProseMirror').evaluate((el) => el.textContent)

/** The notice comes only by a key or a tap: its own second never ends. */
const noticeByPressOnly = (page: Page) =>
  page.addInitScript(() => {
    const real = window.setTimeout.bind(window)
    window.setTimeout = ((run: TimerHandler, ms?: number, ...rest: unknown[]) =>
      real(run, ms === 1_000 ? 600_000 : ms, ...rest)) as typeof setTimeout
  })

/** Tells the test, frame by frame and over reloads, where `secret` stands in
 * the page (fields too) with no cover over it, from the first cover on. With
 * `anywhere`, also under a cover. */
async function watchFor(
  page: Page,
  secret: string,
  { anywhere = false, from = 'cover' as 'cover' | 'start' } = {}
): Promise<string[]> {
  const seen: string[] = []
  await page.exposeFunction('__seen', (where: string) => {
    seen.push(where)
  })
  await page.addInitScript(
    ([secret, anywhere, from]) => {
      let armed = from === 'start'
      const holds = (el: Element) =>
        (el.textContent ?? '').includes(secret) ||
        [...el.querySelectorAll('input, textarea')].some((field) =>
          (field as HTMLInputElement).value.includes(secret)
        )
      const look = () => {
        armed ||= !!document.querySelector('[data-write-cover]')
        if (armed)
          for (const body of document.querySelectorAll(
            anywhere ? 'body' : '.qt-write__covered-body:not([data-covered])'
          ))
            if (holds(body))
              void (
                window as unknown as { __seen: (where: string) => void }
              ).__seen(body.closest('dialog') ? 'sheet' : 'page')
        requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    },
    [secret, anywhere, from] as const
  )
  return seen
}

/** Every change of the editor's cover, as drawn: true covered. */
async function watchCover(page: Page): Promise<boolean[]> {
  const drawn: boolean[] = []
  await page.exposeFunction('__drawn', (covered: boolean) => {
    if (drawn.at(-1) !== covered) drawn.push(covered)
  })
  await page.addInitScript(() => {
    let last: boolean | null = null
    const look = () => {
      const body = document.querySelector(
        '.qt-write > .qt-write__cover-wrap > .qt-write__covered-body'
      )
      const now = body ? body.hasAttribute('data-covered') : null
      if (now !== null && now !== last)
        void (
          window as unknown as { __drawn: (covered: boolean) => void }
        ).__drawn(now)
      last = now
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  return drawn
}

test.describe('R75 editor cover on sign-in re-check', () => {
  test('online wake keeps editor mounted: scroll, desktop caret/focus, Undo over cover, no phone focus', async ({
    browser,
    context,
    page,
  }) => {
    const account = await newAccount('Wake Writer')
    const tokens = await sessionOf(account)

    // --- 1. Desktop (fine pointer): scroll, caret, focus, Undo survive ---
    const desktop = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      hasTouch: false,
    })
    try {
      await installClockOffset(desktop)
      const dPage = await desktop.newPage()
      await seedTokens(dPage, tokens)
      const refreshGate = await holdNextRefresh(dPage)

      await dPage.goto('/write/new')
      await expect(dPage.getByLabel('Title')).toBeVisible({ timeout: 15_000 })
      await dPage.getByLabel('Title').fill('Scroll and caret survive wake')
      const body = dPage.getByRole('textbox', { name: 'Article' })
      await body.click()
      // Add enough paragraphs to make the page scrollable.
      for (let i = 1; i <= 18; i++) {
        await dPage.keyboard.type(
          `Paragraph ${i} carries enough text to fill lines and hold scroll position across a brief check.`
        )
        await dPage.keyboard.press('Enter')
      }
      await expect(dPage.locator('.qt-write__status-text')).toHaveText(
        'Saved',
        { timeout: 15_000 }
      )
      // Make a distinct latest edit for Undo verification and put caret mid-line.
      await dPage.keyboard.type('UNDOABLE_TAIL')
      await dPage.keyboard.press('ArrowLeft')
      await dPage.keyboard.press('ArrowLeft')
      await dPage.keyboard.press('ArrowLeft')
      await dPage.keyboard.press('ArrowLeft')
      await expect(dPage.locator('.qt-write__status-text')).toHaveText(
        'Saved',
        { timeout: 15_000 }
      )
      await dPage.evaluate(() => window.scrollTo(0, 220))
      const before = await dPage.evaluate(() => {
        const sel = window.getSelection()
        return {
          scrollY: window.scrollY,
          anchorOffset: sel?.anchorOffset ?? -1,
          anchorText: sel?.anchorNode?.textContent ?? '',
          activeClass: (document.activeElement as HTMLElement | null)
            ?.className,
        }
      })
      expect(before.scrollY).toBeGreaterThan(100)
      expect(before.anchorText).toContain('UNDOABLE_TAIL')

      // Ensure initial mount refresh has installed sessionClock before waking.
      await refreshGate.waitForFreshToken()
      refreshGate.arm()
      await wakePastTokenExpiry(dPage)
      await refreshGate.reached

      // Cover starts immediately: body + top status/actions hidden & inert, Close stays.
      const coveredBody = dPage.locator(PAGE_BODY)
      await expect(coveredBody).toHaveAttribute('data-covered', 'true')
      await expect(coveredBody).toHaveAttribute('inert', '')
      await expect(coveredBody).toHaveCSS('visibility', 'hidden')
      await expect(dPage.locator('.qt-write__status')).toHaveCSS(
        'visibility',
        'hidden'
      )
      await expect(dPage.locator('.qt-write__actions')).toHaveCSS(
        'visibility',
        'hidden'
      )
      await expect(
        dPage.locator('[aria-label="Close the editor"]')
      ).toBeVisible()
      // No immediate text flash on the first frame.
      await expect(dPage.locator(PAGE_SAYS)).toHaveCount(0)

      // Past 1 s: role="status" notice appears with exact stored wording.
      const statusNotice = dPage.locator(PAGE_SAYS)
      await expect(statusNotice).toContainText('Checking your sign-in', {
        timeout: 4_000,
      })
      await expect(statusNotice).toContainText(
        'Your words are stored on this device. They come back when your sign-in is confirmed.'
      )

      // Release refresh -> cover lifts, scroll/caret/focus/Undo all preserved!
      await refreshGate.release()
      await expect(dPage.locator('[data-write-cover]')).toHaveCount(0, {
        timeout: 15_000,
      })
      await expect(coveredBody).toHaveCSS('visibility', 'visible')

      const after = await dPage.evaluate(() => {
        const sel = window.getSelection()
        return {
          scrollY: window.scrollY,
          anchorOffset: sel?.anchorOffset ?? -1,
          anchorText: sel?.anchorNode?.textContent ?? '',
          isTitleFocused:
            document.activeElement?.getAttribute('aria-label') === 'Title',
          isBodyFocused:
            document.activeElement?.getAttribute('aria-label') === 'Article',
        }
      })
      expect(Math.abs(after.scrollY - before.scrollY)).toBeLessThan(10)
      expect(after.isTitleFocused).toBe(false)
      expect(after.isBodyFocused).toBe(true)
      expect(after.anchorText).toContain('UNDOABLE_TAIL')
      expect(after.anchorOffset).toBe(before.anchorOffset)

      // Undo over the cover works immediately without clicking first.
      const undoKey = process.platform === 'darwin' ? 'Meta+z' : 'Control+z'
      await dPage.keyboard.press(undoKey)
      await expect(body).not.toContainText('UNDOABLE_TAIL', {
        timeout: 5_000,
      })
    } finally {
      await desktop.close()
    }

    // --- 2. Phone (coarse pointer): no scripted focus when cover lifts ---
    await installClockOffset(context)
    await seedTokens(page, await sessionOf(account))
    const phoneRefresh = await holdNextRefresh(page)
    await page.goto('/write/new')
    const phoneBody = page.getByRole('textbox', { name: 'Article' })
    await expect(phoneBody).toBeVisible({ timeout: 15_000 })
    await phoneBody.tap()
    await page.keyboard.type('Phone draft words')
    await expect(page.locator('.qt-write__status-text')).toHaveText('Saved', {
      timeout: 15_000,
    })
    await phoneRefresh.waitForFreshToken()
    phoneRefresh.arm()
    await wakePastTokenExpiry(page)
    await phoneRefresh.reached
    await expect(page.locator(PAGE_BODY)).toHaveAttribute(
      'data-covered',
      'true'
    )
    await phoneRefresh.release()
    await expect(page.locator('[data-write-cover]')).toHaveCount(0, {
      timeout: 15_000,
    })
    const phoneFocused = await page.evaluate(
      () => document.activeElement?.getAttribute('aria-label') ?? null
    )
    expect(phoneFocused).not.toBe('Article')
    expect(phoneFocused).not.toBe('Title')
  })

  const checkAgain = (page: Page) =>
    page.getByRole('button', { name: 'Check sign-in again' })

  test('an offline wake covers nothing: the writer goes on, and back online their words are saved', async ({
    context,
    page,
  }) => {
    const tokens = await sessionOf(await newAccount('Offline Writer'))
    await installClockOffset(context)
    await noticeByPressOnly(page)
    await seedTokens(page, tokens)
    const gate = await holdNextRefresh(page)
    const drawn = await watchCover(page)

    await page.goto('/write/new')
    const body = page.getByRole('textbox', { name: 'Article' })
    await expect(body).toBeVisible({ timeout: 15_000 })
    await body.click()
    await page.keyboard.type('Before the tunnel.')
    const status = page.locator('.qt-write__status-text')
    await expect(status).toHaveText('Saved', { timeout: 15_000 })
    await gate.waitForFreshToken()

    // The check runs: its button is there. The draft stays open.
    await goOffline(context, page)
    await wakePastTokenExpiry(page)
    await expect(checkAgain(page)).toBeVisible({ timeout: 5_000 })
    await page.keyboard.type(' Written in it.')
    await expect(status).toHaveText('On this device')
    await page.waitForTimeout(1_500)
    expect(drawn).toEqual([false])
    expect(await wordsIn(page)).toBe('Before the tunnel. Written in it.')

    // Online the check can be answered: covered until it is.
    gate.arm()
    await context.setOffline(false)
    await gate.reached
    await expect(page.locator(PAGE_BODY)).toHaveAttribute('inert', '')
    await expect(page.locator(PAGE_BODY)).toHaveCSS('visibility', 'hidden')
    await expect(page.locator(PAGE_SAYS)).toHaveCount(0)
    const { width, height } = page.viewportSize()!
    await page.touchscreen.tap(width / 2, height / 2)
    await expect(page.locator(PAGE_SAYS)).toContainText('Checking your sign-in')
    await gate.release()
    await expect(page.locator('[data-write-cover]')).toHaveCount(0, {
      timeout: 15_000,
    })
    expect(await wordsIn(page)).toBe('Before the tunnel. Written in it.')
    await expect(status).toHaveText('Saved', { timeout: 15_000 })
    expect(drawn).toEqual([false, true, false])
  })

  test('an open link sheet: left alone offline, covered inside its dialog while the check can be answered, the typed URL intact', async ({
    context,
    page,
  }) => {
    const tokens = await sessionOf(await newAccount('Link Writer'))
    await installClockOffset(context)
    await seedTokens(page, tokens)
    const gate = await holdNextRefresh(page)

    await page.goto('/write/new')
    const body = page.getByRole('textbox', { name: 'Article' })
    await expect(body).toBeVisible({ timeout: 15_000 })
    await body.click()
    await page.keyboard.type('Link draft text.')
    await expect(page.locator('.qt-write__status-text')).toHaveText('Saved', {
      timeout: 15_000,
    })
    await gate.waitForFreshToken()
    await page.getByRole('button', { name: 'Add a link' }).click()
    const linkInput = page.getByLabel('Link address')
    await expect(linkInput).toBeVisible({ timeout: 5_000 })

    await goOffline(context, page)
    await wakePastTokenExpiry(page)
    await expect(checkAgain(page)).toBeVisible({ timeout: 5_000 })
    await expect(page.locator('[data-write-cover]')).toHaveCount(0)
    await linkInput.fill('https://example.com/private-reference')

    gate.arm()
    await context.setOffline(false)
    await gate.reached
    const sheetCovered = page.locator(
      'dialog[open] .qt-write__covered-body[data-covered]'
    )
    await expect(sheetCovered).toHaveAttribute('inert', '')
    await expect(sheetCovered).toHaveCSS('visibility', 'hidden')
    await expect(
      page.locator('dialog[open] [data-write-cover] [role="status"]')
    ).toContainText('Checking your sign-in', { timeout: 4_000 })
    await expect(checkAgain(page)).toBeVisible()
    await gate.release()
    await expect(page.locator('[data-write-cover]')).toHaveCount(0, {
      timeout: 15_000,
    })
    await expect(linkInput).toBeVisible()
    await expect(linkInput).toHaveValue('https://example.com/private-reference')
  })

  test('a check with no answer: a key under the cover is said to go nowhere, and after ten seconds the writer goes on', async ({
    context,
    page,
  }) => {
    test.setTimeout(90_000)
    const tokens = await sessionOf(await newAccount('Weak Network Writer'))
    await installClockOffset(context)
    await noticeByPressOnly(page)
    await seedTokens(page, tokens)
    const gate = await holdNextRefresh(page)
    const drawn = await watchCover(page)

    await page.goto('/write/new')
    const body = page.getByRole('textbox', { name: 'Article' })
    await expect(body).toBeVisible({ timeout: 15_000 })
    await body.click()
    await page.keyboard.type('Weak signal.')
    const status = page.locator('.qt-write__status-text')
    await expect(status).toHaveText('Saved', { timeout: 15_000 })
    await gate.waitForFreshToken()

    gate.arm()
    await wakePastTokenExpiry(page)
    await gate.reached
    await expect(page.locator(PAGE_BODY)).toHaveAttribute('inert', '')
    const since = Date.now()
    await expect(page.locator(PAGE_SAYS)).toHaveCount(0)
    await page.keyboard.press('x')
    await expect(page.locator(PAGE_SAYS)).toContainText('Checking your sign-in')
    await page.keyboard.type('yz')
    expect(await wordsIn(page)).toBe('Weak signal.')

    await expect(page.locator('[data-write-cover]')).toHaveCount(0, {
      timeout: 15_000,
    })
    expect(Date.now() - since).toBeGreaterThan(8_000)
    await expect(checkAgain(page)).toBeVisible()
    await body.click()
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.type(' Still writing.')
    await expect(status).toHaveText('On this device')
    await gate.release()
    await expect(status).toHaveText('Saved', { timeout: 15_000 })
    expect(await wordsIn(page)).toBe('Weak signal. Still writing.')
    expect(drawn).toEqual([false, true, false])
  })

  for (const [name, away] of [
    ['a sign-out', false],
    ['another account’s sign-in', true],
  ] as const)
    test(`offline, ${name} in another tab covers the draft, and what was written offline stays its writer’s`, async ({
      context,
      page,
    }) => {
      test.setTimeout(90_000)
      const account = await newAccount('Train Writer')
      const next = away
        ? await sessionOf(await newAccount('Seat Neighbour'))
        : null
      const tokens = await sessionOf(account)
      await installClockOffset(context)
      await seedTokens(page, tokens)
      const gate = await holdNextRefresh(page)
      const secret = 'Nobody else reads this.'
      const seen = await watchFor(page, secret)
      const other = await context.newPage()
      await other.goto('/icons.svg')

      await page.goto('/write/new')
      const body = page.getByRole('textbox', { name: 'Article' })
      await expect(body).toBeVisible({ timeout: 15_000 })
      await body.click()
      await page.keyboard.type('First words.')
      await expect(page.locator('.qt-write__status-text')).toHaveText('Saved', {
        timeout: 15_000,
      })
      await gate.waitForFreshToken()
      const draft = new URL(page.url()).pathname

      await goOffline(context, page)
      await wakePastTokenExpiry(page)
      await expect(checkAgain(page)).toBeVisible({ timeout: 5_000 })
      await page.keyboard.type(` ${secret}`)
      expect(await wordsIn(page)).toBe(`First words. ${secret}`)

      await other.evaluate(
        ([tk, rk, value]) => {
          if (value) {
            localStorage.setItem(tk, value.token)
            localStorage.setItem(rk, value.refreshToken)
            return
          }
          localStorage.removeItem(tk)
          localStorage.removeItem(rk)
          localStorage.removeItem('quilltip:shell:signed-in')
        },
        [tokenKey(), refreshKey(), next] as const
      )
      // The page loads again, which it cannot do offline: whatever stands
      // there, the words do not.
      const open = page.locator('.qt-write__covered-body:not([data-covered])')
      await expect(open).toHaveCount(0, { timeout: 2_000 })
      await page.waitForTimeout(1_500)
      await expect(open).toHaveCount(0)
      expect(seen).toEqual([])

      await context.setOffline(false)
      await page.goto(draft)
      await expect(
        page.getByText(away ? 'This draft is not here.' : 'You are signed out')
      ).toBeVisible({ timeout: 15_000 })
      await expect(page.locator('body')).not.toContainText(secret)
      expect(seen).toEqual([])

      // Not while the draft's page is open: it would load itself again too.
      await seedTokens(page, await sessionOf(account))
      await page.goto(draft)
      await expect(body).toBeVisible({ timeout: 15_000 })
      await expect
        .poll(() => wordsIn(page), { timeout: 15_000 })
        .toBe(`First words. ${secret}`)
      if (next) expect(await draftTitles(next)).toEqual([])
    })

  test('a letter still being composed as the cover comes is kept', async ({
    browserName,
    context,
    page,
  }) => {
    test.skip(browserName !== 'chromium', 'Only Chromium composes by command')
    const tokens = await sessionOf(await newAccount('Accent Writer'))
    await installClockOffset(context)
    await seedTokens(page, tokens)
    const gate = await holdNextRefresh(page)
    await page.goto('/write/new')
    const body = page.getByRole('textbox', { name: 'Article' })
    await expect(body).toBeVisible({ timeout: 15_000 })
    await body.click()
    await page.keyboard.type('Un caf')
    const status = page.locator('.qt-write__status-text')
    await expect(status).toHaveText('Saved', { timeout: 15_000 })
    await gate.waitForFreshToken()

    const keyboard = await context.newCDPSession(page)
    await keyboard.send('Input.imeSetComposition', {
      text: 'é',
      selectionStart: 1,
      selectionEnd: 1,
    })
    expect(await wordsIn(page)).toBe('Un café')
    gate.arm()
    await wakePastTokenExpiry(page)
    await gate.reached
    await expect(page.locator(PAGE_BODY)).toHaveAttribute('inert', '')
    await keyboard.send('Input.insertText', { text: 'x' })
    expect(await wordsIn(page)).toBe('Un café')
    await gate.release()
    await expect(page.locator('[data-write-cover]')).toHaveCount(0, {
      timeout: 15_000,
    })
    expect(await wordsIn(page)).toBe('Un café')
    await expect(status).toHaveText('Saved', { timeout: 15_000 })
    await page.reload()
    await expect(body).toBeVisible({ timeout: 15_000 })
    await expect.poll(() => wordsIn(page)).toBe('Un café')
  })

  test('the session ends in the middle of a word: no key gets into the draft before the page loads again, and its words come back', async ({
    page,
  }) => {
    test.setTimeout(90_000)
    const account = await newAccount('Ended Writer')
    const tokens = await sessionOf(account)
    await seedTokens(page, tokens)
    const gate = await holdNextRefresh(page)
    await page.goto('/write/new')
    const body = page.getByRole('textbox', { name: 'Article' })
    await expect(body).toBeVisible({ timeout: 15_000 })
    await body.click()
    await page.keyboard.type('Before the end. ')
    const status = page.locator('.qt-write__status-text')
    await expect(status).toHaveText('Saved', { timeout: 15_000 })
    const draftUrl = new URL(page.url()).pathname
    await gate.waitForFreshToken()
    gate.arm()

    const server = new ConvexHttpClient(CONVEX_URL!)
    server.setAuth(tokens.token)
    const ended = server.action(api.auth.signOut, {})
    let typed = 'Before the end. '
    const covered = () => page.locator(PAGE_BODY).getAttribute('inert')
    const until = Date.now() + 20_000
    for (let i = 0; (await covered()) === null && Date.now() < until; i++) {
      const letter = 'letter by letter, '[i % 18]!
      await page.keyboard.type(letter)
      typed += letter
    }
    const held = await wordsIn(page)
    expect([typed, typed.slice(0, -1)]).toContain(held)

    // The answer comes at once, while the last letter is still new: the
    // session is over. Someone keeps at the keys and tries for the field.
    await page.evaluate(() => {
      ;(window as { __sameLoad?: boolean }).__sameLoad = true
    })
    await gate.reached
    await gate.release()
    await ended
    const seen: (string | null)[] = []
    for (let i = 0; i < 60; i++) {
      const now = await page
        .evaluate(() => {
          const field = document.querySelector<HTMLElement>(
            '.qt-write .ProseMirror'
          )
          field?.focus()
          return {
            same: !!(window as { __sameLoad?: boolean }).__sameLoad,
            words: field ? field.textContent : null,
          }
        })
        .catch(() => null)
      if (!now?.same) break
      if (now.words !== null) seen.push(now.words)
      await page.keyboard.type('#')
      await page.waitForTimeout(50)
    }
    console.log(`looks before the page loaded again: ${seen.length}`)
    // The first look is before the first key.
    expect(seen.length).toBeGreaterThan(1)
    expect(seen.filter((words) => words !== held)).toEqual([])

    await seedTokens(page, await sessionOf(account))
    await page.goto(draftUrl)
    await expect(body).toBeVisible({ timeout: 15_000 })
    await expect.poll(() => wordsIn(page)).toBe(held)
    await expect(status).toHaveText('Saved', { timeout: 15_000 })
  })

  test('signed out or switched to another account while covered unmounts editor and closes PublishSheet with zero leak', async ({
    browser,
  }) => {
    const accA = await newAccount('Writer Alpha')
    const accB = await newAccount('Writer Beta')
    const tokensA = await sessionOf(accA)
    const tokensB = await sessionOf(accB)

    // Sub-case A: signed out in another tab while covered.
    const ctxOut = await browser.newContext()
    try {
      await installClockOffset(ctxOut)
      const pOut = await ctxOut.newPage()
      await seedTokens(pOut, tokensA)
      const gate = await holdNextRefresh(pOut)

      await pOut.goto('/write/new')
      await pOut.getByLabel('Title').fill('Alpha Secret Out')
      await pOut.getByRole('textbox', { name: 'Article' }).click()
      await pOut.keyboard.type('Alpha words must vanish on sign out.')
      await expect(pOut.locator('.qt-write__status-text')).toHaveText('Saved', {
        timeout: 15_000,
      })
      await pOut.getByRole('button', { name: 'Publish' }).click()
      await expect(pOut.locator('dialog[open] .qt-write-publish')).toBeVisible({
        timeout: 10_000,
      })

      await gate.waitForFreshToken()
      gate.arm()
      await wakePastTokenExpiry(pOut)
      await gate.reached
      await expect(
        pOut.locator('dialog[open] .qt-write__covered-body[data-covered]')
      ).toHaveCount(1)

      // Sign out from another tab: page retires/reloads signed out, zero words.
      await signOutFromAnotherPage(ctxOut)
      await gate.release()
      await expect(pOut.getByText('You are signed out')).toBeVisible({
        timeout: 15_000,
      })
      await expect(pOut.locator('dialog[open]')).toHaveCount(0)
      await expect(pOut.locator('body')).not.toContainText(
        'Alpha words must vanish on sign out.'
      )
    } finally {
      await ctxOut.close()
    }

    // Sub-case B: account B signs in in another tab while covered.
    const ctxSwitch = await browser.newContext()
    try {
      await installClockOffset(ctxSwitch)
      const pSw = await ctxSwitch.newPage()
      await seedTokens(pSw, await sessionOf(accA))
      const gate = await holdNextRefresh(pSw)

      await pSw.goto('/write/new')
      await pSw.getByLabel('Title').fill('Alpha Secret Switch')
      await pSw.getByRole('textbox', { name: 'Article' }).click()
      await pSw.keyboard.type('Alpha words must never show to Beta.')
      await expect(pSw.locator('.qt-write__status-text')).toHaveText('Saved', {
        timeout: 15_000,
      })

      await gate.waitForFreshToken()
      gate.arm()
      await wakePastTokenExpiry(pSw)
      await gate.reached
      await expect(pSw.locator(PAGE_BODY)).toHaveAttribute(
        'data-covered',
        'true'
      )

      await storeFromAnotherPage(ctxSwitch, tokensB)
      await gate.release()
      await expect(pSw.getByText('This draft is not here.')).toBeVisible({
        timeout: 15_000,
      })
      await expect(pSw.locator('body')).not.toContainText(
        'Alpha words must never show to Beta.'
      )
      expect(await draftTitles(tokensB)).toEqual([])
    } finally {
      await ctxSwitch.close()
    }
  })

  test('Publish before and after dispatch during checking: unsent waits for confirmation, in-flight delivers result', async ({
    browser,
  }) => {
    const account = await newAccount('Publish Cover Writer')
    const tokens = await sessionOf(account)

    // --- 1. Unsent Publish held during checking, then confirmed -> publishes once ---
    const ctx1 = await browser.newContext()
    try {
      await installClockOffset(ctx1)
      const p1 = await ctx1.newPage()
      await seedTokens(p1, tokens)
      const refreshGate = await holdNextRefresh(p1)

      let holdSave = false
      let releaseSave = null as (() => void) | null
      let saveHit!: () => void
      const saveReached = new Promise<void>((r) => (saveHit = r))
      let publishCount = 0
      await p1.routeWebSocket(/\/api\/[^/]+\/sync/, (ws) => {
        const server = ws.connectToServer()
        const heldSaveIds = new Set<number>()
        ws.onMessage((msg) => {
          if (typeof msg === 'string') {
            if (msg.includes('"udfPath":"write:publish"')) publishCount += 1
            if (holdSave && msg.includes('"udfPath":"write:saveDraft"')) {
              holdSave = false
              heldSaveIds.add(
                (JSON.parse(msg) as { requestId: number }).requestId
              )
              saveHit()
            }
          }
          server.send(msg)
        })
        server.onMessage((msg) => {
          if (typeof msg === 'string' && msg.includes('"MutationResponse"')) {
            const parsed = JSON.parse(msg) as { requestId: number }
            if (heldSaveIds.delete(parsed.requestId)) {
              releaseSave = () => ws.send(msg)
              return
            }
          }
          ws.send(msg)
        })
      })

      await p1.goto('/write/new')
      await p1.getByLabel('Title').fill('Unsent Publish Cover Test')
      await p1.getByRole('textbox', { name: 'Article' }).click()
      await p1.keyboard.type('First sentence ready for held publish test.')
      await expect(p1.locator('.qt-write__status-text')).toHaveText('Saved', {
        timeout: 15_000,
      })
      // Type one more word so Publish triggers saveNow() before write:publish.
      await p1.keyboard.type(' Extra word.')
      holdSave = true
      await p1.getByRole('button', { name: 'Publish' }).click()
      const sheet = p1.locator('dialog[open]')
      const sheetPublish = sheet.getByRole('button', {
        name: 'Publish',
        exact: true,
      })
      await expect(sheetPublish).toBeVisible({ timeout: 10_000 })
      // The writer's first article: a name and a link come first.
      await sheet.getByLabel('Name').fill('Cover Writer')
      await sheet
        .getByLabel('Your link')
        .fill(`cover_${randomBytes(4).toString('hex')}`)
      await expect(sheet.getByText('That link is free.')).toBeVisible()
      await sheetPublish.click()
      await saveReached

      // Start checking BEFORE saveNow resolves, then let saveDraft finish.
      await refreshGate.waitForFreshToken()
      refreshGate.arm()
      await wakePastTokenExpiry(p1)
      await refreshGate.reached
      await expect(
        p1.locator('dialog[open] .qt-write__covered-body[data-covered]')
      ).toHaveCount(1)
      releaseSave?.()
      await p1.waitForTimeout(250)
      // Must NOT dispatch write:publish while covered!
      expect(publishCount).toBe(0)

      // Confirm same writer -> write:publish leaves once and publishes.
      await refreshGate.release()
      await expect(
        p1.locator('dialog[open]').getByText('Published', { exact: true })
      ).toBeVisible({ timeout: 15_000 })
      expect(publishCount).toBe(1)
    } finally {
      await ctx1.close()
    }

    // --- 2. Already-dispatched Publish settles while covered -> result shows after ---
    const ctx2 = await browser.newContext()
    try {
      await installClockOffset(ctx2)
      const p2 = await ctx2.newPage()
      await seedTokens(p2, await sessionOf(account))
      const refreshGate = await holdNextRefresh(p2)

      let publishHit!: () => void
      const publishReached = new Promise<void>((r) => (publishHit = r))
      let releasePublish = null as (() => void) | null
      let publishCount = 0
      await p2.routeWebSocket(/\/api\/[^/]+\/sync/, (ws) => {
        const server = ws.connectToServer()
        const heldPubIds = new Set<number>()
        ws.onMessage((msg) => {
          if (
            typeof msg === 'string' &&
            msg.includes('"udfPath":"write:publish"')
          ) {
            publishCount += 1
            heldPubIds.add((JSON.parse(msg) as { requestId: number }).requestId)
            publishHit()
          }
          server.send(msg)
        })
        server.onMessage((msg) => {
          if (typeof msg === 'string' && msg.includes('"MutationResponse"')) {
            const parsed = JSON.parse(msg) as { requestId: number }
            if (heldPubIds.delete(parsed.requestId)) {
              releasePublish = () => ws.send(msg)
              return
            }
          }
          ws.send(msg)
        })
      })

      await p2.goto('/write/new')
      await p2.getByLabel('Title').fill('Inflight Publish Cover Test')
      await p2.getByRole('textbox', { name: 'Article' }).click()
      await p2.keyboard.type('First sentence for in-flight publish test.')
      await expect(p2.locator('.qt-write__status-text')).toHaveText('Saved', {
        timeout: 15_000,
      })
      await p2.getByRole('button', { name: 'Publish' }).click()
      const sheetPublish = p2
        .locator('dialog[open]')
        .getByRole('button', { name: 'Publish', exact: true })
      await pressWhenSettled(sheetPublish)
      await publishReached
      expect(publishCount).toBe(1)

      // Enter checking while write:publish is in flight, then let server answer
      // while covered, then confirm same writer.
      await refreshGate.waitForFreshToken()
      refreshGate.arm()
      await wakePastTokenExpiry(p2)
      await refreshGate.reached
      await expect(
        p2.locator('dialog[open] .qt-write__covered-body[data-covered]')
      ).toHaveCount(1)
      await expect.poll(() => releasePublish !== null).toBe(true)
      releasePublish!()
      await refreshGate.release()

      await expect(
        p2.locator('dialog[open]').getByText('Published', { exact: true })
      ).toBeVisible({ timeout: 15_000 })
      expect(publishCount).toBe(1)
    } finally {
      await ctx2.close()
    }
  })

  test('a draft without an owner is covered from a sign-in in another tab until this page knows the account, and never for a guest who stays', async ({
    context,
    page,
  }) => {
    const tokens = await sessionOf(await newAccount('Guest Then Writer'))
    const drawn = await watchCover(page)
    let hold = false
    const late: (() => void)[] = []
    await page.routeWebSocket(/\/api\/[^/]+\/sync/, (ws) => {
      const server = ws.connectToServer()
      ws.onMessage((message) => server.send(message))
      server.onMessage((message) => {
        if (hold) late.push(() => ws.send(message))
        else ws.send(message)
      })
    })

    await page.goto('/write/new')
    const body = page.getByRole('textbox', { name: 'Article' })
    await expect(body).toBeVisible({ timeout: 15_000 })
    await body.click()
    await page.keyboard.type('A guest wrote this.')
    await expect(page.locator('.qt-write__status-text')).toHaveText(
      'On this device',
      { timeout: 15_000 }
    )

    // A guest who stays: away and back, and a load of the draft's own page.
    await page.evaluate(() =>
      document.dispatchEvent(new Event('visibilitychange'))
    )
    await page.reload()
    await expect(body).toContainText('A guest wrote this.', {
      timeout: 15_000,
    })
    await page.waitForTimeout(500)
    expect(drawn).toEqual([false])

    // Another tab signs in; the server's answer to this page is held back.
    hold = true
    await storeFromAnotherPage(context, tokens)
    const covered = page.locator(`${PAGE_BODY}[data-covered]`)
    await expect(covered).toHaveAttribute('inert', '', { timeout: 10_000 })
    await expect(covered).toHaveCSS('visibility', 'hidden')
    await expect(page.locator(PAGE_SAYS)).toContainText(
      'Your words are stored on this device. They come back when your sign-in is confirmed.',
      { timeout: 4_000 }
    )

    hold = false
    for (const send of late.splice(0)) send()
    await expect(page.locator('[data-write-cover]')).toHaveCount(0, {
      timeout: 15_000,
    })
    await expect(body).toContainText('A guest wrote this.')
    await page.waitForTimeout(500)
    // One cover, from the sign-in to the account: no frame open in between.
    expect(drawn).toEqual([false, true, false])

    // It goes on where it was, and the account was sent nothing.
    await body.click()
    await page.keyboard.press('End')
    await page.keyboard.type(' And this after.')
    await expect(body).toContainText('And this after.')
    await page.waitForTimeout(1_500)
    expect(await draftTitles(tokens)).toEqual([])
  })

  test('a check brings none of another person’s draft into the page', async ({
    context,
    page,
  }) => {
    const mine = await sessionOf(await newAccount('Writer Gamma'))
    const theirs = await sessionOf(await newAccount('Reader Delta'))
    await installClockOffset(context)
    await seedTokens(page, mine)
    await page.goto('/write/new')
    await page.getByLabel('Title').fill('Gamma Secret Title')
    await page.getByRole('textbox', { name: 'Article' }).click()
    await page.keyboard.type('Gamma secret words.')
    await expect(page.locator('.qt-write__status-text')).toHaveText('Saved', {
      timeout: 15_000,
    })
    const address = new URL(page.url()).pathname
    await page.goto('about:blank')
    await storeFromAnotherPage(context, theirs)

    const other = await context.newPage()
    const seen = await watchFor(other, 'Gamma', {
      anywhere: true,
      from: 'start',
    })
    const gate = await holdNextRefresh(other)
    await other.goto(address)
    const notHere = other.getByText('This draft is not here.')
    await expect(notHere).toBeVisible({ timeout: 15_000 })
    await gate.waitForFreshToken()
    gate.arm()
    await wakePastTokenExpiry(other)
    await gate.reached
    await other.waitForTimeout(1_500)
    await expect(notHere).toBeVisible()
    await gate.release()
    await other.waitForTimeout(1_000)
    await expect(notHere).toBeVisible()
    expect(seen).toEqual([])
  })

  for (const [motion, reducedMotion] of [
    ['usual motion', 'no-preference'],
    ['reduced motion', 'reduce'],
  ] as const)
    for (const [ending, next] of [
      ['signed out', null],
      ['another account', 'Writer Zeta'],
    ] as const)
      test(`the Publish sheet stays covered until it has left the page: ${ending}, ${motion}`, async ({
        browser,
      }) => {
        const mine = await sessionOf(await newAccount('Writer Epsilon'))
        const theirs = next ? await sessionOf(await newAccount(next)) : null
        const context = await browser.newContext({ reducedMotion })
        try {
          await installClockOffset(context)
          const page = await context.newPage()
          await seedTokens(page, mine)
          const seen = await watchFor(page, 'Epsilon Secret')
          const gate = await holdNextRefresh(page)
          await page.goto('/write/new')
          await page.getByLabel('Title').fill('Epsilon Secret Title')
          await page.getByRole('textbox', { name: 'Article' }).click()
          await page.keyboard.type('Epsilon Secret words.')
          await expect(page.locator('.qt-write__status-text')).toHaveText(
            'Saved',
            { timeout: 15_000 }
          )
          await page.getByRole('button', { name: 'Publish' }).click()
          await expect(
            page.locator('dialog[open] .qt-write-publish')
          ).toBeVisible({ timeout: 10_000 })
          await gate.waitForFreshToken()
          gate.arm()
          await wakePastTokenExpiry(page)
          await gate.reached
          await expect(
            page.locator('dialog[open] .qt-write__covered-body[data-covered]')
          ).toHaveCount(1)

          if (theirs) await storeFromAnotherPage(context, theirs)
          else await signOutFromAnotherPage(context)
          await gate.release()
          await expect(
            page.getByText(
              theirs ? 'This draft is not here.' : 'You are signed out'
            )
          ).toBeVisible({ timeout: 15_000 })
          await expect(page.locator('dialog[open]')).toHaveCount(0)
          await page.waitForTimeout(500)
          expect(seen).toEqual([])
        } finally {
          await context.close()
        }
      })
})
