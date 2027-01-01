import {
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test'
import {
  auditControlContrast,
  auditHitAreas,
  auditTextContrast,
  horizontalOverflow,
  pastTheEdge,
} from './helpers/systemAudit'
import { expectWholeLetters } from './helpers/letterTails'
import { setInAWideFont, unreadableWords } from './helpers/wideFont'
import { passkeysOffered } from './helpers/webAuthn'
import { WRITER } from './fixtures/write/fake-stellar'
import { useWideType } from './fixtures/write/wide-type'
import {
  GOAL,
  desk,
  index,
  record,
  type DeskStatus,
  type MintProgress,
} from './fixtures/write/collectible'

// Write on the fixture account (e2e/fixtures/write). The rule above every
// other: a writer's words are never lost. Each fault journey ends with the
// exact words typed, read back from where they must be.

// The fixture's port: WRITE_FIXTURE_PORT, as the server reads it.
const BASE = `http://127.0.0.1:${process.env.WRITE_FIXTURE_PORT ?? 4300}`

type Node = {
  type?: string
  text?: string
  attrs?: Record<string, unknown>
  content?: Node[]
}
type Article = {
  _id: string
  title: string
  content: Node
  published: boolean
  authorId: string
  arweaveStatus?: string
}

/** The words of a stored document, one line per block. */
function words(doc: Node | undefined): string {
  if (!doc) return ''
  const blocks: string[] = []
  const inline = (n: Node): string =>
    n.type === 'text' ? (n.text ?? '') : (n.content ?? []).map(inline).join('')
  for (const block of doc.content ?? []) blocks.push(inline(block))
  return blocks.join('\n').trim()
}

let run = ''
test.beforeEach(async ({ context }, info) => {
  run = `${info.project.name}-${info.testId}-${Date.now()}`
  await context.addCookies([{ name: 'qt_run', value: run, url: BASE }])
})

const signIn = (context: BrowserContext, user: string) =>
  context.addCookies([{ name: 'qt_user', value: user, url: BASE }])

async function control(path: string) {
  const join = path.includes('?') ? '&' : '?'
  await fetch(`${BASE}${path}${join}run=${encodeURIComponent(run)}`)
}

async function account(): Promise<{
  articles: Article[]
  calls: { name: string; args: { id?: string } }[]
}> {
  return (await fetch(`${BASE}/__state?run=${encodeURIComponent(run)}`)).json()
}

/**
 * Waits until a sign-out from the page's own control has ended: this device
 * is cleaned up, and then the page loads the front page by itself. The
 * session goes first, so a test that waits only for that and moves on cuts
 * the clean-up off, and the next page still holds the drafts it takes away.
 */
async function signedOut(page: Page) {
  await page.waitForURL(`${BASE}/`)
  expect(
    await page.evaluate(() => ({
      user: document.cookie.includes('qt_user='),
      marker: localStorage.getItem('quilltip:shell:signed-in'),
    }))
  ).toEqual({ user: false, marker: null })
}

const body = (page: Page) => page.getByRole('textbox', { name: 'Article' })

/** A client navigation under the open sheets: the shell closes them. */
const moveTo = (page: Page, path: string) =>
  page.evaluate((to) => {
    history.pushState({}, '', to)
    dispatchEvent(new PopStateEvent('popstate'))
  }, path)

/** A control's box once it has held still for two frames in a row: a
 * sheet that is still settling moves it by under a pixel. */
async function settledBox(locator: Locator) {
  let last = await locator.boundingBox()
  for (let i = 0; i < 50; i++) {
    await locator
      .page()
      .evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(done))
          )
      )
    const next = await locator.boundingBox()
    if (
      last &&
      next &&
      last.x === next.x &&
      last.y === next.y &&
      last.width === next.width &&
      last.height === next.height
    )
      return next
    last = next
  }
  return last
}

/** The middle of a control, where a finger taps it twice. */
async function centre(locator: Locator) {
  const box = (await locator.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/** From now on, counts the pointer presses that reach the page (one held
 * by a press guard never does). */
const countPresses = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __presses: number }
    w.__presses = 0
    document.addEventListener('click', (event) => {
      if (event.detail !== 0) w.__presses += 1
    })
  })
const presses = (page: Page) =>
  page.evaluate(() => (window as unknown as { __presses: number }).__presses)

type Touch = { at: number; on: string; top: number }
/**
 * Notes each touch from now on as it lands: when, by the page's own clock,
 * the button under it, and where the button `name` is at that moment.
 */
const watchTouches = (page: Page, name: string) =>
  page.evaluate((name) => {
    const w = window as unknown as { __touches: Touch[] }
    w.__touches = []
    const words = (button?: Element | null) => button?.textContent?.trim() ?? ''
    window.addEventListener(
      'pointerdown',
      (event) => {
        const under = document.elementFromPoint(event.clientX, event.clientY)
        const named = [...document.querySelectorAll('dialog button')].find(
          (button) => words(button) === name
        )
        w.__touches.push({
          at: event.timeStamp,
          on: words(under?.closest('button')),
          top: named?.getBoundingClientRect().top ?? NaN,
        })
      },
      true
    )
  }, name)

/** How long a request for a passkey holds the button (`PROMPT_SEEN_MS`): a
 * second touch in that time belongs to the first press, a later one is a
 * press of its own. */
const HELD_MS = 500
/**
 * The two touches since `watchTouches`. The gap is the real one: a busy
 * machine can bring the second touch later than the test asked, and then the
 * case says so in place of blaming the page.
 */
async function twoTouches(page: Page, asked: number) {
  const touches = await page.evaluate(
    () => (window as unknown as { __touches: Touch[] }).__touches
  )
  expect(touches).toHaveLength(2)
  const [first, second] = touches as [Touch, Touch]
  const gap = second.at - first.at
  if (asked < HELD_MS)
    expect(
      gap,
      `This run proves nothing: the second touch came ${Math.round(gap)} ms after the first, asked for ${asked}. Run it again on a quieter machine.`
    ).toBeLessThan(HELD_MS)
  return { gap, on: second.on, moved: second.top - first.top }
}

/** What the second tap of a double tap meets: a row of the list that the first
 * one brought, or the scrim of the sheet around that list. */
type Meets = 'row' | 'scrim'
type DoubleTap = {
  first: number
  drawn: number
  second: number
  meets: Meets
  on: string
}
/**
 * From now on, the second tap of a double tap: the page sends it to `at`
 * itself, so the gap does not depend on the way from the test to the browser.
 * It keeps no set time, which a slow machine would miss: it comes as soon as a
 * list of `rows` is drawn and what it `meets` is under the finger (a sheet can
 * need a frame or two to be there). The first tap is the test's own, and comes
 * after this. Each time is by the page's own clock.
 */
const tapAgainAsDrawn = (
  page: Page,
  rows: string,
  meets: Meets,
  at: { x: number; y: number }
) =>
  page.evaluate(
    ({ rows, meets, at }) => {
      const w = window as unknown as { __doubleTap?: DoubleTap }
      let first = NaN
      window.addEventListener(
        'pointerdown',
        (event) => {
          first = event.timeStamp
        },
        { capture: true, once: true }
      )
      const tap = (drawn: number) => {
        const under =
          document.elementFromPoint(at.x, at.y) ?? document.documentElement
        const finger = {
          bubbles: true,
          cancelable: true,
          composed: true,
          clientX: at.x,
          clientY: at.y,
          pointerId: 1,
          pointerType: 'mouse',
          isPrimary: true,
        }
        const on =
          under.closest('button, a')?.textContent?.trim() ?? under.tagName
        under.dispatchEvent(new PointerEvent('pointerdown', finger))
        under.dispatchEvent(new PointerEvent('pointerup', finger))
        under.dispatchEvent(new PointerEvent('click', { ...finger, detail: 1 }))
        w.__doubleTap = { first, drawn, second: performance.now(), meets, on }
      }
      const observer = new MutationObserver(() => {
        if (!document.querySelector(rows)) return
        observer.disconnect()
        const drawn = performance.now()
        const look = () => {
          const there = document.elementFromPoint(at.x, at.y)
          const scrim = document.querySelector(rows)?.closest('dialog')
          if (meets === 'row' ? there?.closest(rows) : there && there === scrim)
            tap(drawn)
          else requestAnimationFrame(look)
        }
        look()
      })
      observer.observe(document, { childList: true, subtree: true })
    },
    { rows, meets, at }
  )

/**
 * The second tap of `tapAgainAsDrawn` was one that Write holds. A wallet row
 * takes no press for 400 ms from its first frame, however late it came
 * (`useFreshAction`). The sheet around it holds until 400 ms after the first
 * tap, or for 100 ms after a change that followed the first within a second
 * (`holdAfterChange`). A slow page can bring the tap later. Then it is no
 * double tap, and the case fails with the times in place of blaming the page.
 * Returns what it landed on.
 */
async function secondTapInTime(page: Page) {
  await page.waitForFunction(
    () => !!(window as unknown as { __doubleTap?: DoubleTap }).__doubleTap,
    null,
    { timeout: 15_000 }
  )
  const { first, drawn, second, meets, on } = await page.evaluate(
    () => (window as unknown as { __doubleTap: DoubleTap }).__doubleTap
  )
  expect(
    meets === 'row'
      ? second - drawn < 400
      : second - first < 400 || (drawn - first <= 1000 && second - drawn < 50),
    `This run proves nothing: the second tap came ${Math.round(second - first)} ms after the first and ${Math.round(second - drawn)} ms after what it lands on (${on}). Run it again on a quieter machine.`
  ).toBe(true)
  return on
}

/** Resolves on the frame the page changes, so the next tap follows the
 * change as a finger's second tap would. */
const changed = (page: Page, test: string) =>
  page.waitForFunction(test, null, { polling: 'raf' })

/**
 * Waits for a selector to have matched at some moment from now on, even
 * briefly: the watch starts before the action that brings it, so a state
 * that comes and goes (a closing sheet) is never missed on a slow machine.
 */
async function watchFor(page: Page, selector: string) {
  await page.evaluate((selector) => {
    const w = window as unknown as { __seenNow?: boolean }
    w.__seenNow = !!document.querySelector(selector)
    const observer = new MutationObserver(() => {
      if (document.querySelector(selector)) {
        w.__seenNow = true
        observer.disconnect()
      }
    })
    observer.observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
    })
  }, selector)
  return () =>
    page.waitForFunction(
      () => (window as unknown as { __seenNow?: boolean }).__seenNow === true
    )
}

/** Waits out Write's press guards. When a sheet opens or changes on the
 * heels of a press, a pointer press on it does nothing until 400 ms after
 * that press, and for at least 100 ms after the change (a finger's second
 * tap). A button that asks a wallet or a passkey and comes by itself takes
 * no pointer's press for 400 ms, however long ago the last press was. A
 * deliberate tap comes later; so do the tests'. That second hold counts from
 * the frame that draws the button, which a busy machine draws late: so the
 * wait begins with a frame, too. */
async function settle(page: Page) {
  await drawn(page)
  await page.waitForTimeout(450)
}

/** Waits until the page has drawn what is in it now. Nobody presses a button
 * before that, with a pointer or a key. */
const drawn = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() => setTimeout(done, 0))
      )
  )

/** A deliberate tap on a sheet's control: once it is shown and the sheet
 * has settled. */
async function press(page: Page, target: Locator) {
  await expect(target).toBeVisible()
  await settle(page)
  await target.click()
}
/**
 * When the editor takes focus, ProseMirror checks 20 ms later whether the
 * page's selection is the one it stored, and writes its own back if not
 * (prosemirror-view, `handlers.focus`). A selection made by keys inside
 * that window is undone: a probe that clicked, typed and selected at once
 * lost the selection in 6 of 8 runs in Chromium at 768, and in 0 of 8 with
 * this wait. A writer cannot click and select that fast; a test can. A
 * page timer queued after the focus with a longer delay runs after that
 * check, on any machine.
 */
const afterFocusCheck = (page: Page) =>
  page.evaluate(() => new Promise<void>((done) => setTimeout(done, 25)))
/**
 * Presses a shortcut with the editor's Mod key: Meta where the page's
 * platform is Apple's, Control elsewhere, as ProseMirror reads it
 * (prosemirror-keymap). Playwright's ControlOrMeta follows the machine that
 * runs the test instead, which differs from the browser's when the browser
 * runs elsewhere.
 */
async function pressMod(page: Page, key: string) {
  const apple = await page.evaluate(() =>
    /Mac|iP(hone|[oa]d)/.test(navigator.platform)
  )
  await page.keyboard.press(`${apple ? 'Meta' : 'Control'}+${key}`)
}
/**
 * Selects every word of the body as a pointer or the system's Select All
 * does: a page selection the editor reads. Not by Mod-A, which WebKit on
 * Linux (Safari's identity, Linux keys) takes as "to the line's start", a
 * pairing no device has.
 *
 * It first waits out the check the editor makes 20 ms after it gains focus
 * (prosemirror-view): a page selection the editor has not read by then is
 * put back to the editor's own. A test clicks, types and selects by script
 * within that time, and lost the selection to the caret; a person's
 * selection comes later, and one made with a pointer the editor reads as
 * it is made.
 */
async function selectAllWords(page: Page) {
  await body(page).evaluate(() => new Promise((done) => setTimeout(done, 25)))
  await body(page).selectText()
}
const title = (page: Page) => page.getByLabel('Title')
const status = (page: Page) => page.locator('.qt-write__status-text')

/** The word count under the text: whether it is drawn, or on the hidden line
 * under the bar's, and whether its first letters are cut. */
const wordCount = (page: Page) =>
  page.locator('.qt-write__count').evaluate((count) => {
    const words = document.createRange()
    words.selectNodeContents(count.querySelector('span')!)
    const said = words.getBoundingClientRect()
    const room = count.getBoundingClientRect()
    const drawn = said.top < room.bottom - 1
    return { drawn, cut: drawn && said.left < room.left - 0.5 }
  })

async function startDraft(page: Page) {
  await page.goto('/write/new')
  await expect(body(page)).toBeVisible()
  await expect(page).toHaveURL(/\/write\/l-[0-9a-f-]{36}$/)
}

async function typeInBody(page: Page, text: string) {
  await body(page).click()
  await page.keyboard.type(text)
}

test.describe('fault journeys', () => {
  test('1. type, reload within 100 ms: the words are back', async ({
    page,
  }) => {
    await startDraft(page)
    const typed = 'The kettle knows before I do.'
    await typeInBody(page, typed)
    await page.waitForTimeout(50)
    await page.reload()
    await expect(body(page)).toHaveText(typed)
  })

  test('2. type, close the page without beforeunload, reopen: the words are back', async ({
    context,
  }) => {
    const page = await context.newPage()
    await startDraft(page)
    const typed = 'Closed without asking.'
    await typeInBody(page, typed)
    // Past the device delay, as the rule promises.
    await page.waitForTimeout(400)
    const at = page.url()
    await page.close({ runBeforeUnload: false })
    const again = await context.newPage()
    await again.goto(at)
    await expect(body(again)).toHaveText(typed)
  })

  test('3. offline for 60 s while typing, then back: the account has the editor’s words', async ({
    context,
    page,
  }) => {
    test.setTimeout(150_000)
    await signIn(context, 'u1')
    await startDraft(page)
    await title(page).fill('Offline')
    await typeInBody(page, 'Before the train. ')
    await expect(status(page)).toHaveText('Saved')
    await context.setOffline(true)
    await page.keyboard.type('In the tunnel. ')
    await expect(status(page)).toHaveText('On this device')
    await expect(
      page
        .locator('.qt-write__notices')
        .getByText(/^Saved on this device\. Not yet saved to your account\./)
    ).toBeVisible()
    await page.waitForTimeout(30_000)
    await page.keyboard.type('Still under.')
    await page.waitForTimeout(30_000)
    await context.setOffline(false)
    await expect(status(page)).toHaveText('Saved', { timeout: 40_000 })
    const typed = 'Before the train. In the tunnel. Still under.'
    await expect(body(page)).toHaveText(typed)
    const { articles } = await account()
    expect(articles).toHaveLength(1)
    expect(words(articles[0]!.content)).toBe(typed)
  })

  test('4. the account fails for 30 s: saved on this device, then saved', async ({
    context,
    page,
  }) => {
    test.setTimeout(120_000)
    await signIn(context, 'u1')
    await control('/__fail?name=write:saveDraft&on=1')
    await startDraft(page)
    const typed = 'Kept here while the account is down.'
    await title(page).fill('Failing')
    await typeInBody(page, typed)
    await expect(status(page)).toHaveText('On this device')
    await page.waitForTimeout(30_000)
    await control('/__fail?name=write:saveDraft&on=0')
    await expect(status(page)).toHaveText('Saved', { timeout: 40_000 })
    const { articles } = await account()
    expect(articles).toHaveLength(1)
    expect(words(articles[0]!.content)).toBe(typed)
  })

  test('5. a save slower than the time limit, then answered: one article', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    // The suite's limit is 3 s; the account answers after 6 s.
    await control('/__delay?name=write:saveDraft&ms=6000')
    await startDraft(page)
    await title(page).fill('Slow')
    const typed = 'Slow but sure.'
    await typeInBody(page, typed)
    await expect(status(page)).toHaveText('On this device', { timeout: 10_000 })
    await expect(status(page)).toHaveText('Saved', { timeout: 20_000 })
    const { articles, calls } = await account()
    expect(articles).toHaveLength(1)
    const creates = calls.filter(
      (c) => c.name === 'write:saveDraft' && !c.args.id
    )
    expect(creates).toHaveLength(1)
    expect(words(articles[0]!.content)).toBe(typed)
    await expect(page).toHaveURL(new RegExp(`/write/${articles[0]!._id}$`))
  })

  test('6. two devices typing in one draft: nothing overwritten, both on the desk', async ({
    browser,
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await startDraft(page)
    await title(page).fill('Shared')
    await typeInBody(page, 'Start.')
    await expect(status(page)).toHaveText('Saved')
    const id = page.url().split('/').pop()!
    const other = await browser.newContext()
    await other.addCookies([
      { name: 'qt_run', value: run, url: BASE },
      { name: 'qt_user', value: 'u1', url: BASE },
    ])
    const second = await other.newPage()
    await second.goto(`/write/${id}`)
    await expect(body(second)).toHaveText('Start.')
    await body(page).click()
    await page.keyboard.press('End')
    await page.keyboard.type(' From the phone.')
    await body(second).click()
    await second.keyboard.press('End')
    await second.keyboard.type(' From the laptop.')
    await expect
      .poll(async () => (await account()).articles.length, { timeout: 15_000 })
      .toBe(2)
    // One of the two says what happened.
    await expect
      .poll(
        async () =>
          (await page.getByText('Both versions are kept').count()) +
          (await second.getByText('Both versions are kept').count())
      )
      .toBe(1)
    await expect
      .poll(
        async () =>
          (await account()).articles.map((a) => words(a.content)).sort(),
        { timeout: 15_000 }
      )
      .toEqual(['Start. From the laptop.', 'Start. From the phone.'])
    await page.goto('/write')
    await expect(page.getByText('Shared (this device)')).toBeVisible()
    await other.close()
  })

  test('7. a 900 KB paste: kept on this device, not sent, and the reason said', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await startDraft(page)
    await title(page).fill('Big')
    await body(page).click()
    const big = 'word '.repeat(180_000).trim()
    await page.evaluate((text) => {
      const data = new DataTransfer()
      data.setData('text/plain', text)
      document.querySelector('.ProseMirror')!.dispatchEvent(
        new ClipboardEvent('paste', {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        })
      )
    }, big)
    await expect(status(page)).toHaveText('On this device', { timeout: 15_000 })
    await expect(
      page.getByText(/too large to save to your account/)
    ).toBeVisible()
    const { calls } = await account()
    expect(calls.filter((c) => c.name === 'write:saveDraft')).toHaveLength(0)
    // Read it says why a reader could not be shown it. The paste left the
    // page at the end of the words, the top bar slid away: a scroll up
    // brings it back, as for a writer.
    const readIt = page.getByRole('button', { name: 'Read it' })
    await page.mouse.move(180, 400)
    await page.mouse.wheel(0, -600)
    await expect(readIt).toBeInViewport()
    await readIt.click()
    await expect(
      page.getByText(/Readers could not be shown this draft/)
    ).toBeVisible()
    await page.getByRole('button', { name: 'Edit' }).click()
    await page.reload()
    // Opening 900 KB from this device takes 4 to 6 s on a busy machine
    // (measured); the words must come back, all of them.
    await expect(body(page)).toContainText('word word word', {
      timeout: 15_000,
    })
    const length = await body(page).evaluate((el) => el.textContent!.length)
    expect(length).toBe(big.length)
  })

  test('8. signed out: write, reload, sign in, add to the account; nothing published', async ({
    context,
    page,
  }) => {
    await startDraft(page)
    await expect(status(page)).toHaveText('New draft')
    await title(page).fill('Morning')
    const typed = 'Written before signing in.'
    await typeInBody(page, typed)
    await expect(status(page)).toHaveText('On this device')
    await page.reload()
    await expect(body(page)).toHaveText(typed)
    await signIn(context, 'u1')
    await page.goto('/write')
    await expect(page.getByText('1 draft on this device')).toBeVisible()
    // Offered to whoever signs in next, labelled as written signed out.
    await expect(page.getByText('Written signed out')).toBeVisible()
    expect((await account()).articles).toHaveLength(0)
    await page.getByRole('button', { name: 'Add to your account' }).click()
    await expect.poll(async () => (await account()).articles.length).toBe(1)
    const { articles, calls } = await account()
    expect(words(articles[0]!.content)).toBe(typed)
    expect(articles[0]!.published).toBe(false)
    expect(calls.some((c) => c.name === 'write:publish')).toBe(false)
  })

  test('9. sign out with unsaved words; another writer does not see them; the first does', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await control('/__fail?name=write:saveDraft&on=1')
    await startDraft(page)
    await title(page).fill('Private words')
    const typed = 'Not yet in the account.'
    await typeInBody(page, typed)
    await expect(status(page)).toHaveText('On this device')
    await page.goto('/write')
    await expect(page.getByText('Private words')).toBeVisible()
    await page.evaluate(() =>
      (
        window as unknown as { __fixtureSignIn: (u: string | null) => void }
      ).__fixtureSignIn(null)
    )
    await page.waitForTimeout(500)
    await signIn(context, 'u2')
    await page.goto('/write')
    await expect(
      page.getByText('Write something worth a dollar.')
    ).toBeVisible()
    await expect(page.getByText('Private words')).toHaveCount(0)
    await control('/__fail?name=write:saveDraft&on=0')
    await signIn(context, 'u1')
    // While the desk sends it, the draft is on the desk once, at every
    // moment: never as the account's row and this device's row at once.
    await page.addInitScript(() => {
      const w = window as unknown as { __most: number }
      w.__most = 0
      new MutationObserver(() => {
        const shown = [
          ...document.querySelectorAll(
            '.qt-write-desk__current-title, .qt-write-desk__row-title'
          ),
        ].filter((el) => el.textContent === 'Private words').length
        w.__most = Math.max(w.__most, shown)
      }).observe(document, { childList: true, subtree: true })
    })
    await page.goto('/write')
    await expect(page.getByText('Private words')).toBeVisible()
    // The desk sends what the closed editor could not.
    await expect
      .poll(async () => (await account()).articles.map((a) => words(a.content)))
      .toEqual([typed])
    await page.waitForTimeout(500)
    expect(
      await page.evaluate(
        () => (window as unknown as { __most: number }).__most
      )
    ).toBe(1)
  })

  test('9c. the same, on a connection slower than the desk waits: the draft is still on the desk once', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await control('/__fail?name=write:saveDraft&on=1')
    await startDraft(page)
    await title(page).fill('Private words')
    const typed = 'Not yet in the account.'
    await typeInBody(page, typed)
    await expect(status(page)).toHaveText('On this device')
    await page.goto('/write')
    await expect(page.getByText('Private words')).toBeVisible()
    await page.evaluate(() =>
      (
        window as unknown as { __fixtureSignIn: (u: string | null) => void }
      ).__fixtureSignIn(null)
    )
    await page.waitForTimeout(500)
    await signIn(context, 'u2')
    await page.goto('/write')
    await expect(
      page.getByText('Write something worth a dollar.')
    ).toBeVisible()
    await expect(page.getByText('Private words')).toHaveCount(0)
    await control('/__fail?name=write:saveDraft&on=0')
    // The desk's send takes longer than it holds the account's list, so
    // the account's row arrives first: it is joined to this device's
    // copy by the id this device gave the draft.
    await control('/__delay?name=write:saveDraft&ms=3000')
    await signIn(context, 'u1')
    // While the desk sends it, the draft is on the desk once, at every
    // moment: never as the account's row and this device's row at once.
    await page.addInitScript(() => {
      const w = window as unknown as { __most: number }
      w.__most = 0
      new MutationObserver(() => {
        const shown = [
          ...document.querySelectorAll(
            '.qt-write-desk__current-title, .qt-write-desk__row-title'
          ),
        ].filter((el) => el.textContent === 'Private words').length
        w.__most = Math.max(w.__most, shown)
      }).observe(document, { childList: true, subtree: true })
    })
    await page.goto('/write')
    await expect(page.getByText('Private words')).toBeVisible()
    // The desk sends what the closed editor could not.
    await expect
      .poll(async () => (await account()).articles.map((a) => words(a.content)))
      .toEqual([typed])
    await page.waitForTimeout(500)
    await control('/__delay?name=write:saveDraft&ms=0')
    expect(
      await page.evaluate(
        () => (window as unknown as { __most: number }).__most
      )
    ).toBe(1)
  })

  test('9b. signing out from another surface after a fresh load: told about the words kept here, never about another account', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await control('/__fail?name=write:saveDraft&on=1')
    await startDraft(page)
    await title(page).fill('Private words')
    await typeInBody(page, 'Not yet in the account.')
    await expect(status(page)).toHaveText('On this device')
    // A fresh load on another surface: no Write code has run here.
    await page.goto('/you')
    await page.getByRole('button', { name: 'Sign out' }).click()
    const asked = page.getByRole('alertdialog', { name: 'Sign out?' })
    await expect(asked).toContainText(
      'One draft has words saved only on this device, not yet in your account.'
    )
    await asked.getByRole('button', { name: 'Stay' }).click()
    await expect(asked).toHaveCount(0)
    // Another writer on this browser: the first writer's words never count.
    await signIn(context, 'u2')
    await page.goto('/you')
    await page.getByRole('button', { name: 'Sign out' }).click()
    // Nothing is asked: a question would hold the sign-out.
    await signedOut(page)
  })

  test('9d. an older article of the same draft never takes the place of words whose first save failed', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await startDraft(page)
    const address = new URL(page.url()).pathname
    await title(page).fill('Trip')
    await typeInBody(page, 'Meet today at my home.')
    await expect(status(page)).toHaveText('Saved')
    // The sign-out clears this device; the account keeps the article.
    await page.goto('/you')
    await page.getByRole('button', { name: 'Sign out' }).click()
    await signedOut(page)
    await signIn(context, 'u1')
    const saves = async () =>
      (await account()).calls.filter((c) => c.name === 'write:saveDraft').length
    const before = await saves()
    await control('/__fail?name=write:saveDraft&on=1')
    await page.goto(address)
    await title(page).fill('Trip')
    await typeInBody(page, 'Meet today.')
    await expect(status(page)).toHaveText('On this device')
    await expect.poll(saves).toBeGreaterThan(before)
    await control('/__fail?name=write:saveDraft&on=0')
    // The next save is answered with the older article: both are kept.
    await expect
      .poll(
        async () =>
          (await account()).articles.map((a) => words(a.content)).sort(),
        { timeout: 40_000 }
      )
      .toEqual(['Meet today at my home.', 'Meet today.'])
    await expect(body(page)).toHaveText('Meet today.')
    await expect(status(page)).toHaveText('Saved')
    await page.reload()
    await expect(body(page)).toHaveText('Meet today.')
  })

  test('9e. an address without a draft for this writer says so on every visit, and a sign-out has nothing to warn about', async ({
    context,
    page,
  }) => {
    const seeded = await fetch(
      `${BASE}/__seed?run=${encodeURIComponent(run)}`,
      {
        method: 'POST',
        body: JSON.stringify({
          title: 'Kettle',
          content: {
            type: 'doc',
            content: [
              { type: 'paragraph', content: [{ type: 'text', text: 'Hers.' }] },
            ],
          },
          authorId: 'u1',
          authorUsername: 'kim',
        }),
      }
    )
    const { id } = (await seeded.json()) as { id: string }
    // Another writer has the address of Kim's draft.
    await signIn(context, 'u2')
    for (let visit = 0; visit < 3; visit++) {
      await page.goto(`/write/${id}`)
      await expect(page.getByText('This draft is not here.')).toBeVisible()
      await expect(title(page)).toHaveCount(0)
      await page.getByRole('link', { name: 'Close the editor' }).click()
      await expect(page.getByRole('heading', { name: 'Write' })).toBeVisible()
    }
    await page.goto('/you')
    await page.getByRole('button', { name: 'Sign out' }).click()
    // Nothing is asked: a question would hold the sign-out.
    await signedOut(page)
  })

  test('10. an old draft with a node outside the schema: notice, nothing changed', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    const content = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Before.' }] },
        { type: 'footnote', content: [{ type: 'text', text: 'A note.' }] },
      ],
    }
    const seeded = await fetch(
      `${BASE}/__seed?run=${encodeURIComponent(run)}`,
      {
        method: 'POST',
        body: JSON.stringify({
          title: 'Old draft',
          content,
          authorId: 'u1',
          authorUsername: 'kim',
        }),
      }
    )
    const { id } = (await seeded.json()) as { id: string }
    await page.goto(`/write/${id}`)
    await expect(
      page.getByText(
        'Part of this draft cannot be edited here. Nothing has been changed.'
      )
    ).toBeVisible()
    // Text style does nothing here, and says why.
    const style = page.getByRole('button', {
      name: 'Text style. This draft cannot be edited here.',
    })
    await expect(style).toHaveAttribute('aria-disabled', 'true')
    // Pressed anyway: nothing opens.
    await style.click({ force: true })
    await expect(page.getByRole('menu')).toHaveCount(0)
    await page.waitForTimeout(3_000)
    const { articles, calls } = await account()
    expect(calls.filter((c) => c.name === 'write:saveDraft')).toHaveLength(0)
    expect(articles[0]!.content).toEqual(content)
  })
})

// A page left for the back-forward cache is frozen right after its
// pagehide: it runs nothing until the writer comes back to it. Here the
// page's own thread is held instead, which stops it the same way, while a
// second page of the same browser opens drafts.
test.describe('a page left for the back-forward cache', () => {
  /**
   * The writer types `last` and the page is left for the back-forward
   * cache. As on a frozen page, a store transaction begun by the pagehide
   * handlers or the microtasks they queue stays open, and no timer set from
   * pagehide on runs, until `thaw`. The page's thread is not stopped, so
   * two pages may share a process.
   */
  const leaveFrozen = (page: Page, last: string) =>
    body(page).evaluate(async (node, last) => {
      let frozen = false
      let hiding = false
      const queued = new Map<number, () => void>()
      let nextId = 1e9
      const setTimer = window.setTimeout
      const clearTimer = window.clearTimeout
      window.setTimeout = ((
        run: TimerHandler,
        ms?: number,
        ...args: unknown[]
      ) => {
        if (!frozen) return setTimer(run, ms, ...args)
        const id = nextId++
        queued.set(id, () => {
          if (typeof run === 'function') run(...args)
        })
        return id
      }) as typeof window.setTimeout
      window.clearTimeout = ((id?: number) => {
        if (id !== undefined && queued.delete(id)) return
        clearTimer(id)
      }) as typeof window.clearTimeout
      const transaction = IDBDatabase.prototype.transaction
      IDBDatabase.prototype.transaction = function (
        this: IDBDatabase,
        ...args: Parameters<IDBDatabase['transaction']>
      ) {
        const begun = transaction.apply(this, args)
        if (hiding) {
          const store = begun.objectStore(begun.objectStoreNames[0]!)
          const keep = () => {
            if (frozen) store.get('held').onsuccess = keep
          }
          keep()
        }
        return begun
      }
      ;(window as unknown as { __thaw: () => void }).__thaw = () => {
        frozen = false
        window.setTimeout = setTimer
        window.clearTimeout = clearTimer
        IDBDatabase.prototype.transaction = transaction
        for (const run of queued.values()) run()
        queued.clear()
      }
      ;(node as HTMLElement).focus()
      document.execCommand('insertText', false, last)
      // The editor reads the change in a microtask.
      for (let i = 0; i < 10; i++) await Promise.resolve()
      frozen = true
      hiding = true
      window.dispatchEvent(
        new PageTransitionEvent('pagehide', { persisted: true })
      )
      // The browser freezes the page once those microtasks have run.
      for (let i = 0; i < 50; i++) await Promise.resolve()
      hiding = false
    }, last)

  /** The left page runs again: what it queued while frozen runs now. */
  const thaw = (page: Page) =>
    page.evaluate(() => (window as unknown as { __thaw: () => void }).__thaw())

  /** The drafts this browser stores, read straight from IndexedDB. */
  const storedDrafts = (page: Page) =>
    page.evaluate(
      () =>
        new Promise<{ localId: string; title: string; doc: Node }[]>((done) => {
          const open = indexedDB.open('quilltip-drafts')
          open.onsuccess = () => {
            const all = open.result
              .transaction('drafts')
              .objectStore('drafts')
              .getAll()
            all.onsuccess = () =>
              done(
                (
                  all.result as { localId: string; title: string; doc: Node }[]
                ).filter((r) => !r.localId.includes('#'))
              )
          }
        })
    )

  test('another page opens a new draft at once, and the left page’s last words are on this device', async ({
    context,
    page,
  }) => {
    await startDraft(page)
    await title(page).fill('Left')
    await typeInBody(page, 'Typed before leaving.')
    const left = new URL(page.url()).pathname
    // Those words are stored; the last ones are typed as the page leaves.
    await expect(status(page)).toHaveText('On this device')
    await page.waitForTimeout(500)
    await leaveFrozen(page, ' And at the last moment.')

    const other = await context.newPage()
    await other.goto('/write/new')
    await expect(body(other)).toBeVisible({ timeout: 10_000 })
    await typeInBody(other, 'A new start.')
    await expect(status(other)).toHaveText('On this device')
    // The left page's words, read back while it is still stopped.
    await other.goto(left)
    await expect(body(other)).toHaveText(
      'Typed before leaving. And at the last moment.',
      { timeout: 10_000 }
    )

    // The writer comes back to the left page: its words are as they were,
    // and its own late write is not taken for another tab's.
    await thaw(page)
    await expect(body(page)).toHaveText(
      'Typed before leaving. And at the last moment.'
    )
    await page.waitForTimeout(1_000)
    await expect(page.getByText('Both versions are kept')).toHaveCount(0)
    const drafts = await storedDrafts(other)
    expect(
      drafts.filter((d) => words(d.doc).includes('at the last moment'))
    ).toHaveLength(1)
    expect(drafts.filter((d) => words(d.doc) === 'A new start.')).toHaveLength(
      1
    )
  })

  /** A write the page had begun when it was frozen: it stays open, and every
   * other page's store waits, until the page runs again (`thaw`). */
  const holdStore = (page: Page) =>
    page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((done) => {
        const open = indexedDB.open('quilltip-drafts')
        open.onsuccess = () => done(open.result)
      })
      const store = db.transaction('drafts', 'readwrite').objectStore('drafts')
      let frozen = true
      const keep = () => {
        if (frozen) store.get('held').onsuccess = keep
      }
      keep()
      ;(window as unknown as { __thaw: () => void }).__thaw = () => {
        frozen = false
      }
    })

  /** Waits until this browser's store holds a draft with these words. */
  const expectStored = (page: Page, text: string) =>
    expect
      .poll(async () =>
        (await storedDrafts(page)).some((d) => words(d.doc) === text)
      )
      .toBe(true)

  test('a store another page still holds: a draft that must be read says why, and a new draft opens', async ({
    context,
    page,
  }) => {
    await startDraft(page)
    await title(page).fill('Kept')
    await typeInBody(page, 'Stored a while ago.')
    await expectStored(page, 'Stored a while ago.')
    const kept = new URL(page.url()).pathname
    await holdStore(page)

    const other = await context.newPage()
    await other.goto(kept)
    const notice = other.getByText(
      'Your drafts on this device are not answering.'
    )
    await expect(notice).toBeVisible({ timeout: 15_000 })
    await expect(body(other)).toHaveCount(0)
    await other.getByRole('link', { name: 'Start a new draft' }).click()
    await expect(body(other)).toBeVisible({ timeout: 10_000 })
    await typeInBody(other, 'Written while it waited.')
    // Kept on this device all the same: in the emergency copy.
    await expect(status(other)).toHaveText('On this device')

    // The other page runs again: both drafts are stored.
    await thaw(page)
    await other.goto(kept)
    await expect(body(other)).toHaveText('Stored a while ago.')
    await expectStored(other, 'Written while it waited.')
  })

  // A draft's last words while the store does not answer. The first place
  // for them holds one draft: here none, or the held page's own.
  for (const { how, taken } of [
    { how: 'loads another page', taken: true },
    { how: 'closes the editor and loads', taken: false },
    { how: 'closes the editor and loads', taken: true },
  ] as const)
    test(`a store another page still holds: a new draft whose page ${how}${taken ? ', beside another draft’s unsaved words' : ''}, is kept without a question`, async ({
      context,
      page,
    }) => {
      await startDraft(page)
      await typeInBody(page, 'Stored a while ago.')
      await expectStored(page, 'Stored a while ago.')
      await holdStore(page)
      if (taken) {
        await page.keyboard.type(' And more.')
        await expect
          .poll(() =>
            page.evaluate(() => JSON.stringify(Object.values(localStorage)))
          )
          .toContain('And more.')
      }

      const other = await context.newPage()
      let asked = 0
      other.on('dialog', (dialog) => {
        asked++
        void dialog.accept()
      })
      await other.goto('/write/new')
      await expect(body(other)).toBeVisible({ timeout: 10_000 })
      await typeInBody(other, 'Written while it waited.')
      if (how === 'loads another page') await other.goto('/shelf')
      else {
        // A move inside the app; the new route loads itself as soon as the
        // editor is gone, long before the store answers.
        const loaded = other.waitForEvent('load')
        await other.evaluate(() => {
          history.pushState(null, '', '/shelf')
          dispatchEvent(new PopStateEvent('popstate'))
          const look = () => {
            if (document.querySelector('[aria-label="Article"]'))
              setTimeout(look, 0)
            else location.reload()
          }
          look()
        })
        await loaded
      }

      await thaw(page)
      await other.goto('/write')
      await expectStored(other, 'Written while it waited.')
      await expectStored(
        other,
        taken ? 'Stored a while ago. And more.' : 'Stored a while ago.'
      )
      expect(asked).toBe(0)
    })

  test('the desk under a held store says why its drafts have not come, and offers a new draft', async ({
    context,
    page,
  }) => {
    await startDraft(page)
    await title(page).fill('Kept')
    await typeInBody(page, 'Stored a while ago.')
    await expect(status(page)).toHaveText('On this device')
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((done) => {
        const open = indexedDB.open('quilltip-drafts')
        open.onsuccess = () => done(open.result)
      })
      const store = db.transaction('drafts', 'readwrite').objectStore('drafts')
      let frozen = true
      const keep = () => {
        if (frozen) store.get('held').onsuccess = keep
      }
      keep()
      ;(window as unknown as { __thaw: () => void }).__thaw = () => {
        frozen = false
      }
    })

    const other = await context.newPage()
    await other.goto('/write')
    const notice = other.getByText(
      'Your drafts on this device are not answering.'
    )
    await expect(notice).toBeVisible({ timeout: 15_000 })
    await expect(
      other.getByRole('link', { name: 'Start a new draft' })
    ).toBeVisible()

    // The page that held the store runs again: the drafts come, and the
    // notice goes.
    await thaw(page)
    await expect(other.getByText('Kept', { exact: true })).toBeVisible({
      timeout: 10_000,
    })
    await expect(notice).toHaveCount(0)
  })

  test('type, leave at once for a new draft, come back: every word is there', async ({
    page,
  }) => {
    await startDraft(page)
    await title(page).fill('Straight on')
    await typeInBody(page, 'First words.')
    const left = new URL(page.url()).pathname
    await body(page).evaluate((node) => {
      ;(node as HTMLElement).focus()
      document.execCommand('insertText', false, ' Last words.')
      window.location.assign('/write/new')
    })
    await page.waitForURL(
      (url) => url.pathname !== left && /^\/write\/l-/.test(url.pathname)
    )
    await expect(body(page)).toHaveText('')
    await page.goto(left)
    await expect(body(page)).toHaveText('First words. Last words.')
  })
})

test.describe('the account and the session', () => {
  test('the session ends while the editor is open: says so, keeps the words, and Sign in comes back to this draft', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await startDraft(page)
    await title(page).fill('Mine')
    await typeInBody(page, 'Words before the session ended.')
    await expect(status(page)).toHaveText('Saved')
    await page.evaluate(() =>
      (
        window as unknown as { __fixtureSignIn: (u: string | null) => void }
      ).__fixtureSignIn(null)
    )
    await expect(page.getByText('You are signed out')).toBeVisible()
    await expect(page.getByText('This draft is not here.')).toHaveCount(0)
    await expect(body(page)).toHaveCount(0)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(
      page.getByRole('button', { name: 'Sign in as Kim' })
    ).toBeVisible()
    // The sheet is told this is to save this draft (the sign-in package's
    // `draft` intent).
    expect(
      await page.evaluate(
        () => (window as unknown as { __signInProps: unknown }).__signInProps
      )
    ).toMatchObject({
      intent: { kind: 'draft', path: new URL(page.url()).pathname },
    })
    await page.getByRole('button', { name: 'Sign in as Kim' }).click()
    await expect(body(page)).toHaveText('Words before the session ended.')
    await expect(status(page)).toHaveText('Saved')
  })

  test('the account says no one is signed in: said with Sign in, nothing tried again, and after signing in the words go', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await startDraft(page)
    await title(page).fill('Late')
    await typeInBody(page, 'First words.')
    await expect(status(page)).toHaveText('Saved')
    await control('/__refuse?name=write:saveDraft&code=not-signed-in')
    await page.keyboard.type(' More words.')
    await expect(page.getByText('You are signed out')).toBeVisible()
    await expect(status(page)).toHaveText('On this device')
    const saves = async () =>
      (await account()).calls.filter((c) => c.name === 'write:saveDraft').length
    const tried = await saves()
    await page.keyboard.type(' And more.')
    await page.waitForTimeout(6_000)
    expect(await saves()).toBe(tried)
    await control('/__refuse?name=write:saveDraft')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.getByRole('button', { name: 'Sign in as Kim' }).click()
    await expect(status(page)).toHaveText('Saved', { timeout: 10_000 })
    expect(words((await account()).articles[0]!.content)).toBe(
      'First words. More words. And more.'
    )
  })

  /** Written signed out, then Publish and Kim signs in: the press goes on,
   * and Kim types more. */
  async function pressedByKim(page: Page) {
    await startDraft(page)
    await title(page).fill('The shared desk')
    await typeInBody(page, 'Written signed out.')
    await expect(status(page)).toHaveText('On this device')
    await page.getByRole('button', { name: 'Publish', exact: true }).click()
    // Signed out, the Publish sheet comes first; an existing writer
    // signs in from it.
    await press(
      page,
      page
        .getByRole('dialog', { name: 'Publish' })
        .getByRole('button', { name: 'I have an account' })
    )
    await page.getByRole('button', { name: 'Sign in as Kim' }).click()
    await expect
      .poll(
        async () =>
          (await account()).calls.filter((c) => c.name === 'write:saveDraft')
            .length
      )
      .toBe(1)
    await body(page).click()
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.type(' Typed after the press.')
    await expect(body(page)).toHaveText(
      'Written signed out. Typed after the press.'
    )
    return new URL(page.url()).pathname
  }

  /** The browser is Ama's now, then nobody's: the draft is on neither's desk
   * nor shown at its address. */
  async function notShownToTheNext(
    context: BrowserContext,
    page: Page,
    address: string
  ) {
    const none = async (path: string) => {
      await page.goto(path)
      if (path === '/write')
        await expect(page.getByRole('heading', { name: 'Write' })).toBeVisible()
      await page.waitForTimeout(1_000)
      await expect(page.getByText('Typed after the press')).toHaveCount(0)
      await expect(page.getByText('The shared desk')).toHaveCount(0)
      await expect(page.getByText('on this device')).toHaveCount(
        path === address ? 1 : 0
      )
    }
    await signIn(context, 'u2')
    await none('/write')
    await none(address)
    await expect(
      page.getByText('This draft is kept for another account')
    ).toBeVisible()
    await expect(
      page.getByRole('link', { name: 'Go to your desk' })
    ).toBeInViewport({ ratio: 1 })
    await context.clearCookies({ name: 'qt_user' })
    await page.goto('/write')
    await page.waitForTimeout(1_000)
    await expect(page.getByText('Typed after the press')).toHaveCount(0)
    await page.goto(address)
    await expect(page.getByText('You are signed out')).toBeVisible()
    await expect(page.getByText('Typed after the press')).toHaveCount(0)
    await signIn(context, 'u1')
  }

  test('a Publish kept over the sign-in, and the page goes before the account answers: what was typed since is shown to that writer only, and their next Publish adds it', async ({
    context,
    page,
  }) => {
    await control('/__delay?name=write:saveDraft&ms=45000')
    const address = await pressedByKim(page)
    await page.waitForTimeout(500)
    await control('/__delay?name=write:saveDraft&ms=0')
    await notShownToTheNext(context, page, address)

    await page.goto(address)
    await expect(body(page)).toHaveText(
      'Written signed out. Typed after the press.'
    )
    await page.getByRole('button', { name: 'Publish', exact: true }).click()
    await expect
      .poll(async () => (await account()).articles.map((a) => words(a.content)))
      .toEqual(['Written signed out. Typed after the press.'])
  })

  test('a Publish kept over the sign-in, and another account is signed in as it arrives: the page keeps the words, says where they go, and publishes nothing', async ({
    context,
    page,
  }) => {
    await control('/__refuse?name=write:saveDraft&code=WRONG_ACCOUNT')
    const address = await pressedByKim(page)
    const said = page.locator('.qt-write__notices').getByRole('status')
    await expect(said).toContainText(
      'This browser is signed in to another account now'
    )
    await expect(said).toContainText(
      'Nothing was published. This draft stays on this device, kept for the account you pressed Publish with. Sign in with that account to see it again.'
    )
    // Another press is refused the same way, so none is asked for.
    await expect(page.getByText('Press Publish to try again.')).toHaveCount(0)
    await expect(status(page)).toHaveText('On this device')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const overflow = await horizontalOverflow(page)
    expect(overflow.offenders).toEqual([])
    expect((await account()).articles).toEqual([])
    await control('/__refuse?name=write:saveDraft')
    await notShownToTheNext(context, page, address)

    await page.goto(address)
    await expect(body(page)).toHaveText(
      'Written signed out. Typed after the press.'
    )
    await expect(
      page.getByText('This browser is signed in to another account now')
    ).toHaveCount(0)
  })

  for (const code of ['invalid-client-id', 'base-required'])
    test(`the account refuses a save as malformed (${code}): stopped at once, the words kept here, said, one console line naming the code`, async ({
      context,
      page,
    }) => {
      const errors: string[] = []
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text())
      })
      await signIn(context, 'u1')
      await control(`/__refuse?name=write:saveDraft&code=${code}`)
      await startDraft(page)
      await title(page).fill('Secret title')
      await typeInBody(page, 'Secret words.')
      await expect(
        page
          .locator('.qt-write__notices')
          .getByText(
            'Saved on this device. It could not be saved to your account.'
          )
      ).toBeVisible()
      await expect(status(page)).toHaveText('On this device')
      await page.keyboard.type(' More secret words.')
      await page.waitForTimeout(6_000)
      const calls = (await account()).calls.filter(
        (c) => c.name === 'write:saveDraft'
      )
      expect(calls).toHaveLength(1)
      const lines = errors.filter((e) => e.includes(code))
      expect(lines).toHaveLength(1)
      expect(lines[0]).not.toMatch(/secret/i)
      await control('/__refuse?name=write:saveDraft')
      await page.reload()
      await expect(body(page)).toHaveText('Secret words. More secret words.')
    })

  test('the account cannot give the draft: tried a few times, then said, with Try again; never “not here” and never for ever', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    const seeded = await fetch(
      `${BASE}/__seed?run=${encodeURIComponent(run)}`,
      {
        method: 'POST',
        body: JSON.stringify({
          title: 'Far away',
          content: {
            type: 'doc',
            content: [
              { type: 'paragraph', content: [{ type: 'text', text: 'Kept.' }] },
            ],
          },
          authorId: 'u1',
          authorUsername: 'kim',
        }),
      }
    )
    const { id } = (await seeded.json()) as { id: string }
    await control('/__fail?name=articles:getArticleById&on=1')
    await page.goto(`/write/${id}`)
    await expect(page.getByText('Your draft could not be read.')).toBeVisible()
    await expect(page.getByText('This draft could not be opened.')).toBeVisible(
      { timeout: 30_000 }
    )
    await expect(page.getByText('This draft is not here.')).toHaveCount(0)
    await control('/__fail?name=articles:getArticleById&on=0')
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(body(page)).toHaveText('Kept.', { timeout: 15_000 })
  })

  test('signed out, an article address with no copy on this device says so, with Sign in, never an empty page', async ({
    page,
  }) => {
    const seeded = await fetch(
      `${BASE}/__seed?run=${encodeURIComponent(run)}`,
      {
        method: 'POST',
        body: JSON.stringify({
          title: 'Far away',
          authorId: 'u1',
          authorUsername: 'kim',
          content: {
            type: 'doc',
            content: [
              { type: 'paragraph', content: [{ type: 'text', text: 'Kept.' }] },
            ],
          },
        }),
      }
    )
    const { id } = (await seeded.json()) as { id: string }
    await page.goto(`/write/${id}`)
    await expect(page.getByText('You are signed out')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
    await expect(body(page)).toHaveCount(0)
    await expect(page.getByText('Kept.', { exact: true })).toHaveCount(0)
  })

  for (const width of [360, 390])
    test(`at ${width} px a status that matters is read in full: short in the bar, the whole sentence under it`, async ({
      context,
      page,
    }) => {
      await page.setViewportSize({ width, height: 780 })
      await signIn(context, 'u1')
      await startDraft(page)
      await title(page).fill('Narrow')
      await typeInBody(page, 'Words.')
      await expect(status(page)).toHaveText('Saved')
      await control('/__fail?name=write:saveDraft&on=1')
      await page.keyboard.type(' More.')
      await expect(status(page)).toHaveText('On this device', {
        timeout: 15_000,
      })
      const cut = await status(page).evaluate(
        (el) => el.scrollWidth > el.clientWidth
      )
      expect(cut).toBe(false)
      const line = page
        .locator('.qt-write__notices')
        .getByText(/^Saved on this device\. Not yet saved to your account\./)
      await expect(line).toBeVisible()
      const box = (await line.boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(width)
      const overflow = await horizontalOverflow(page)
      expect(overflow.offenders).toEqual([])
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.width)
      await control('/__fail?name=write:saveDraft&on=0')
    })
})

/**
 * Kim is signed in and writes on a draft that was written signed out. From
 * her first change on, what she writes is a draft of her own; the other
 * stays as it was, for everyone who uses this browser. The page changes
 * its draft and its address while she types, and she notices nothing.
 */
test.describe('a signed-in writer on a draft written signed out', () => {
  const WORDS = 'Written before anyone signed in.'
  const GUESTS =
    'Only on this device. Anyone who uses this browser can open it.'
  const HERS =
    'Not in your account yet. Quilltip shows it here only when you are signed in.'
  const own = /\/write\/p-[0-9a-f-]{36}$/
  const saves = async () =>
    (await account()).calls.filter((c) => c.name === 'write:saveDraft').length
  /** The sentence under the bar (it is also spoken as it changes). */
  const line = (page: Page, text: string) =>
    page.locator('.qt-write__status-line').filter({ hasText: text })
  const row = (page: Page, place: string) =>
    page
      .locator('.qt-write-desk__current, .qt-write-desk__row')
      .filter({ hasText: place })
  /** Signs in (or out) on the open page. */
  const signInHere = (page: Page, user: string | null) =>
    page.evaluate((user) => {
      const w = window as unknown as {
        __fixtureSignIn: (user: string | null) => void
      }
      w.__fixtureSignIn(user)
    }, user)
  const toTheEnd = async (page: Page) => {
    await body(page).click()
    await afterFocusCheck(page)
    await page.keyboard.press('ControlOrMeta+End')
  }

  /** Writes a draft signed out; returns its address. */
  async function writtenSignedOut(
    page: Page,
    name = 'The ferry',
    text = WORDS
  ) {
    await startDraft(page)
    await title(page).fill(name)
    await typeInBody(page, text)
    await expect(status(page)).toHaveText('On this device')
    await expect(line(page, GUESTS)).toBeVisible()
    const address = new URL(page.url()).pathname
    await page.goto('/write')
    await expect(page.getByText(name)).toBeVisible()
    return address
  }

  test('her words are hers from the first letter: every letter arrives, a reload keeps them, and nobody else is shown one', async ({
    context,
    page,
  }) => {
    const address = await writtenSignedOut(page)
    await signIn(context, 'u1')
    await page.goto('/write')
    await page.getByRole('link', { name: /The ferry/ }).click()
    await expect(page).toHaveURL(address)
    await expect(body(page)).toHaveText(WORDS)
    await expect(line(page, GUESTS)).toBeVisible()
    await body(page).evaluate((el) => el.setAttribute('data-same', ''))
    await toTheEnd(page)
    const top = (await title(page).boundingBox())!.y
    await page.keyboard.type(' And', { delay: 40 })
    await expect(page).toHaveURL(own)
    await expect(line(page, HERS)).toBeVisible()
    await expect(body(page)).toBeFocused()
    // The change under her fingers moves nothing.
    expect(
      Math.abs((await title(page).boundingBox())!.y - top)
    ).toBeLessThanOrEqual(1)
    await page.keyboard.type(' more.', { delay: 40 })
    await expect(page.locator('[data-same]')).toHaveText(`${WORDS} And more.`)
    const hers = new URL(page.url()).pathname
    await page.waitForTimeout(2_500)
    expect(await saves()).toBe(0)
    await page.reload()
    await expect(body(page)).toHaveText(`${WORDS} And more.`)
    await expect(line(page, HERS)).toBeVisible()

    // Her desk has both, each with its label.
    await page.goto('/write')
    await expect(row(page, 'Not in your account yet')).toHaveCount(1)
    await expect(row(page, 'Written signed out')).toHaveCount(1)
    await expect(page.getByText('1 draft on this device')).toBeVisible()

    // Signed out, then another writer: the first draft only, as it was.
    for (const user of [null, 'u2']) {
      if (user) await signIn(context, user)
      else await context.clearCookies({ name: 'qt_user' })
      await page.goto('/write')
      await expect(page.getByRole('link', { name: /The ferry/ })).toHaveCount(1)
      await expect(page.getByText('And more')).toHaveCount(0)
      await page.goto(hers)
      await page.waitForTimeout(700)
      await expect(page.getByText('And more')).toHaveCount(0)
      await page.goto(address)
      await expect(body(page)).toHaveText(WORDS)
    }
    expect(await saves()).toBe(0)
  })

  test('the sentence under the bar changes at her first letter and moves nothing, at any width and in large text', async ({
    context,
    page,
  }) => {
    const address = await writtenSignedOut(page)
    await signIn(context, 'u1')
    await page.goto(address)
    await expect(line(page, GUESTS)).toBeVisible()
    const first = page.viewportSize()!
    /** How far the title, her text and the caret are under the start of the
     * sentence, at each size. */
    const places = async () => {
      const found: string[] = []
      for (const [width, text] of [
        [320, 100],
        [320, 200],
        [360, 100],
        [390, 200],
        [430, 100],
        [480, 100],
        [540, 100],
        [600, 100],
        [1440, 100],
        [1440, 200],
      ] as const) {
        await page.setViewportSize({ width, height: first.height })
        const down = await page.evaluate(async (text) => {
          document.documentElement.style.fontSize = `${text}%`
          await document.fonts.ready
          const top = (of: Element | Range) => of.getBoundingClientRect().top
          const { anchorNode, anchorOffset } = getSelection()!
          const letter = document.createRange()
          letter.setStart(anchorNode!, anchorOffset - 1)
          letter.setEnd(anchorNode!, anchorOffset)
          const read = () => {
            const from = top(document.querySelector('.qt-write__own')!)
            return [
              document.querySelector('.qt-write__title')!,
              document.querySelector('.ProseMirror p')!,
              letter,
            ]
              .map((of) => Math.round(top(of) - from))
              .join(', ')
          }
          // The title's field takes its new height a little after the
          // width changes: read a page that has been still for ten frames.
          let last = read()
          for (let still = 0; still < 10; still += 1) {
            await new Promise((done) => requestAnimationFrame(done))
            const now = read()
            if (now !== last) still = -1
            last = now
          }
          return last
        }, text)
        found.push(`${width} px, ${text}%: ${down}`)
      }
      await page.evaluate(() => {
        document.documentElement.style.fontSize = ''
      })
      await page.setViewportSize(first)
      return found
    }
    // In her first word, which stays on the first line at every size.
    await toTheEnd(page)
    await body(page).evaluate((el) => {
      const words = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      getSelection()!.collapse(words.nextNode(), 3)
    })
    // The editor reads the caret a moment after the browser moves it.
    await page.waitForTimeout(200)
    const before = await places()
    await page.keyboard.type('s')
    await expect(page).toHaveURL(own)
    await expect(line(page, HERS)).toBeVisible()
    await expect(body(page)).toHaveText(WORDS.replace('Wri', 'Wris'))
    await expect(body(page)).toBeFocused()
    expect(await places()).toEqual(before)
    // Undo takes her to the first draft again, and to its sentence.
    await page.waitForTimeout(700)
    await pressMod(page, 'z')
    await expect(page).toHaveURL(address)
    await expect(line(page, GUESTS)).toBeVisible()
    expect(await places()).toEqual(before)
  })

  test('her first change in the title: the whole of it, and the page ends right after it', async ({
    context,
    page,
  }) => {
    const address = await writtenSignedOut(page)
    await signIn(context, 'u1')
    await page.goto(address)
    await expect(title(page)).toHaveValue('The ferry')
    await title(page).click()
    await page.keyboard.press('End')
    await page.keyboard.type(' home')
    await expect(title(page)).toHaveValue('The ferry home')
    await expect(title(page)).toBeFocused()
    await page.reload()
    await expect(page).toHaveURL(own)
    await expect(title(page)).toHaveValue('The ferry home')
    await expect(body(page)).toHaveText(WORDS)
    await page.goto(address)
    await expect(title(page)).toHaveValue('The ferry')
  })

  test('a first change that is pasted arrives whole and once, and Undo goes back to the draft she opened', async ({
    context,
    page,
  }) => {
    const address = await writtenSignedOut(page)
    await signIn(context, 'u1')
    await page.goto(address)
    await expect(body(page)).toHaveText(WORDS)
    await toTheEnd(page)
    await page.evaluate(() => {
      const data = new DataTransfer()
      data.setData('text/plain', ' Pasted in one go.')
      document.querySelector('.ProseMirror')!.dispatchEvent(
        new ClipboardEvent('paste', {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        })
      )
    })
    await expect(body(page)).toHaveText(`${WORDS} Pasted in one go.`)
    await expect(page).toHaveURL(own)
    await page.waitForTimeout(700)
    await pressMod(page, 'z')
    await expect(body(page)).toHaveText(WORDS)
    // Nothing of hers is left: the page is on the first draft again.
    await expect(page).toHaveURL(address)
    await expect(line(page, GUESTS)).toBeVisible()
    await page.goto('/write')
    await expect(page.getByRole('link', { name: /The ferry/ })).toHaveCount(1)
    await expect(page.getByText('Not in your account yet')).toHaveCount(0)
  })

  test('a first word that is composed (Japanese) arrives whole and once', async ({
    browserName,
    context,
    page,
  }) => {
    test.skip(browserName !== 'chromium', 'Composition is driven by CDP.')
    const address = await writtenSignedOut(page)
    await signIn(context, 'u1')
    await page.goto(address)
    await expect(body(page)).toHaveText(WORDS)
    await toTheEnd(page)
    const cdp = await context.newCDPSession(page)
    for (const text of ['に', 'にほ', 'にほん']) {
      await cdp.send('Input.imeSetComposition', {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      })
      await page.waitForTimeout(400)
    }
    await cdp.send('Input.insertText', { text: '日本' })
    await expect(body(page)).toHaveText(`${WORDS}日本`)
    await expect(page).toHaveURL(own)
    await page.waitForTimeout(700)
    await page.reload()
    await expect(body(page)).toHaveText(`${WORDS}日本`)
  })

  test('she signs in on the page where she wrote, and writes on: what came before stays open to this browser', async ({
    context,
    page,
  }) => {
    await startDraft(page)
    await title(page).fill('The ferry')
    await typeInBody(page, WORDS)
    const address = new URL(page.url()).pathname
    await signInHere(page, 'u1')
    await expect(
      page.getByRole('button', { name: 'Add to your account' })
    ).toBeVisible()
    await toTheEnd(page)
    await page.keyboard.type(' Only mine.', { delay: 20 })
    await expect(page).toHaveURL(own)
    await expect(body(page)).toHaveText(`${WORDS} Only mine.`)
    await page.waitForTimeout(700)
    await signInHere(page, null)
    await expect(page.getByText('Only mine')).toHaveCount(0)
    expect(await saves()).toBe(0)
    await context.clearCookies({ name: 'qt_user' })
    await page.goto(address)
    await expect(body(page)).toHaveText(WORDS)
  })

  test('she adds hers and goes Back and Forward: her article opens, never the draft without her words', async ({
    context,
    page,
  }) => {
    await writtenSignedOut(page)
    await signIn(context, 'u1')
    await page.goto('/write')
    await page.getByRole('link', { name: /The ferry/ }).click()
    await expect(body(page)).toHaveText(WORDS)
    await toTheEnd(page)
    await page.keyboard.type(' And more.')
    await expect(page).toHaveURL(own)
    // Before the press, too, the entry in the history is hers.
    await page.goBack()
    await expect(page.getByRole('heading', { name: 'Write' })).toBeVisible()
    await page.goForward()
    await expect(body(page)).toHaveText(`${WORDS} And more.`)
    await page.getByRole('button', { name: 'Add to your account' }).click()
    await expect(status(page)).toHaveText('Saved')
    await expect(page).toHaveURL(/\/write\/[a-z0-9]+$/)
    await page.goBack()
    await expect(page.getByRole('heading', { name: 'Write' })).toBeVisible()
    await page.goForward()
    await expect(body(page)).toHaveText(`${WORDS} And more.`)
    expect((await account()).articles.map((a) => words(a.content))).toEqual([
      `${WORDS} And more.`,
    ])
  })

  test('she adds it before she changes it: it is her draft, and none is left behind', async ({
    context,
    page,
  }) => {
    const address = await writtenSignedOut(page)
    await signIn(context, 'u1')
    await page.goto(address)
    await expect(line(page, GUESTS)).toBeVisible()
    await page.waitForTimeout(1_500)
    expect(await saves()).toBe(0)
    await page.getByRole('button', { name: 'Add to your account' }).click()
    await expect(status(page)).toHaveText('Saved')
    await expect(line(page, GUESTS)).toHaveCount(0)
    await toTheEnd(page)
    await page.keyboard.type(' And more.')
    await expect
      .poll(async () => (await account()).articles.map((a) => words(a.content)))
      .toEqual([`${WORDS} And more.`])
    await page.goto('/write')
    await expect(page.getByRole('link', { name: /The ferry/ })).toHaveCount(1)
    await expect(page.getByText('on this device')).toHaveCount(0)
  })

  test('the desk adds the drafts she chooses, and no other', async ({
    context,
    page,
  }) => {
    await writtenSignedOut(page, 'The ferry', 'One.')
    await writtenSignedOut(page, 'The kettle', 'Two.')
    await writtenSignedOut(page, 'The shelf', 'Three.')
    await signIn(context, 'u1')
    await page.goto('/write')
    await expect(page.getByText('3 drafts on this device')).toBeVisible()
    const add = page.getByRole('button', { name: 'Add to your account' })
    // None is chosen for her.
    await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(0)
    await expect(add).toHaveAttribute('aria-disabled', 'true')
    await expect(add).toHaveAccessibleDescription('Choose a draft first.')
    await add.click({ force: true })
    await page.waitForTimeout(500)
    expect(await saves()).toBe(0)
    // By key, then by a tap on the title.
    await page.getByRole('checkbox', { name: /The kettle/ }).focus()
    await page.keyboard.press('Space')
    const shelf = page.getByRole('checkbox', { name: /The shelf/ })
    await page.locator('label').filter({ hasText: 'The shelf' }).click()
    await expect(shelf).toBeChecked()
    await page.locator('label').filter({ hasText: 'The shelf' }).click()
    await expect(shelf).not.toBeChecked()
    await add.click()
    await expect(page.getByText('2 drafts on this device')).toBeVisible()
    await expect
      .poll(async () => (await account()).articles.map((a) => a.title))
      .toEqual(['The kettle'])
    await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(0)
  })

  for (const wide of [false, true])
    test(`the drafts to choose from, and the button beside the sentence, are whole in large text in ${wide ? 'a wide' : 'the usual'} font`, async ({
      context,
      page,
    }, info) => {
      const long = 'A kettle, the ferry and one long summer in Aalborg'
      const address = await writtenSignedOut(page, long, 'One.')
      await writtenSignedOut(page, 'The shelf', 'Two.')
      await signIn(context, 'u1')
      for (const [path, part] of [
        ['/write', page.locator('.qt-notice')],
        [address, page.locator('.qt-write__own')],
      ] as const) {
        await page.goto(path)
        await expect(part).toBeVisible()
        if (wide) await setInAWideFont(page)
        for (const { width, text } of info.project.use.hasTouch
          ? [
              { width: 390, text: 100 },
              { width: 390, text: 200 },
              { width: 320, text: 200 },
            ]
          : [{ width: page.viewportSize()!.width, text: 100 }])
          await test.step(`${path}, ${width} px, ${text}% text`, async () => {
            await page.setViewportSize({ width, height: 844 })
            await page.evaluate((text) => {
              document.documentElement.style.fontSize = `${text}%`
            }, text)
            await settle(page)
            expect(await unreadableWords(part)).toEqual([])
            expect(await pastTheEdge(page)).toEqual([])
            expect(await auditHitAreas(page)).toEqual([])
            expect(await auditTextContrast(page)).toEqual([])
            await part.scrollIntoViewIfNeeded()
            await page.screenshot({
              path: info.outputPath(
                `${path === '/write' ? 'desk' : 'editor'}-${width}-${text}.png`
              ),
            })
          })
      }
    })

  test('the desk by keyboard: space chooses, enter adds, and the button keeps the focus while drafts are left', async ({
    context,
    page,
  }) => {
    await writtenSignedOut(page, 'The ferry', 'One.')
    await writtenSignedOut(page, 'The shelf', 'Two.')
    await signIn(context, 'u1')
    await page.goto('/write')
    const box = page.getByRole('checkbox', { name: /The shelf/ })
    const add = page.getByRole('button', { name: 'Add to your account' })
    await add.focus()
    await expect(add).toHaveAccessibleDescription('Choose a draft first.')
    await page.keyboard.press('Enter')
    await expect(page.getByText('2 drafts on this device')).toBeVisible()
    await box.focus()
    await page.keyboard.press('Space')
    await expect(box).toBeChecked()
    await add.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByText('1 draft on this device')).toBeVisible()
    await expect(add).toBeFocused()
    expect((await account()).articles.map((a) => a.title)).toEqual([
      'The shelf',
    ])
  })

  /**
   * The desk reads this device's drafts twice: at once, and again after it has
   * looked after them. The second read waits here for the returned function, so
   * that a case decides which of the two the desk shows at the press.
   */
  async function holdSecondRead(page: Page): Promise<() => Promise<void>> {
    await page.addInitScript(() => {
      const { query } = LockManager.prototype
      const held = new Promise<void>((go) =>
        Object.assign(window, { __secondRead: go })
      )
      LockManager.prototype.query = function () {
        return held.then(() => query.call(this))
      }
    })
    return () =>
      page.evaluate(() =>
        (window as unknown as { __secondRead: () => void }).__secondRead()
      )
  }

  /** Another tab, still signed out, stores a new title and more words. */
  async function changeElsewhere(
    page: Page,
    address: string,
    name: string,
    more: string
  ): Promise<void> {
    await page.evaluate(
      ([id, title, text]) =>
        new Promise<void>((done, fail) => {
          const open = indexedDB.open('quilltip-drafts')
          open.onerror = () => fail(open.error)
          open.onsuccess = () => {
            const tx = open.result.transaction('drafts', 'readwrite')
            const drafts = tx.objectStore('drafts')
            const read = drafts.get(id!)
            read.onsuccess = () => {
              const { doc, rev, ...rest } = read.result
              doc.content.push({
                type: 'paragraph',
                content: [{ type: 'text', text }],
              })
              drafts.put({ ...rest, title, doc, rev: rev + 1 })
            }
            tx.oncomplete = () => {
              open.result.close()
              done()
            }
            tx.onerror = () => fail(tx.error)
          }
        }),
      [address.split('/').pop()!, name, more]
    )
  }

  test('the desk: a draft that has changed in another tab since is not added, and she is told', async ({
    context,
    page,
  }) => {
    const address = await writtenSignedOut(page)
    await signIn(context, 'u1')
    await holdSecondRead(page)
    await page.goto('/write')
    await expect(page.getByText('1 draft on this device')).toBeVisible()
    await changeElsewhere(
      page,
      address,
      'The late ferry',
      'From the other tab.'
    )
    await page.getByRole('button', { name: 'Add to your account' }).click()
    await expect(
      page.getByText(
        '“The ferry” was not added to your account. It has changed on this device since this page listed it.'
      )
    ).toBeVisible()
    expect((await account()).articles).toHaveLength(0)
    // The desk shows the new words by now: this press is for them.
    await expect(
      page.getByRole('link', { name: /The late ferry/ })
    ).toBeVisible()
    await page.getByRole('button', { name: 'Add to your account' }).click()
    await expect
      .poll(async () => (await account()).articles.map((a) => words(a.content)))
      .toEqual([`${WORDS}\nFrom the other tab.`])
    await expect(page.getByText('was not added')).toHaveCount(0)
  })

  test('the desk: a change in another tab that the desk already shows is added with one press', async ({
    context,
    page,
  }) => {
    const address = await writtenSignedOut(page)
    await signIn(context, 'u1')
    const readAgain = await holdSecondRead(page)
    await page.goto('/write')
    await expect(page.getByText('1 draft on this device')).toBeVisible()
    await changeElsewhere(
      page,
      address,
      'The late ferry',
      'From the other tab.'
    )
    await readAgain()
    await expect(
      page.getByRole('link', { name: /The late ferry/ })
    ).toBeVisible()
    await page.getByRole('button', { name: 'Add to your account' }).click()
    await expect
      .poll(async () => (await account()).articles.map((a) => words(a.content)))
      .toEqual([`${WORDS}\nFrom the other tab.`])
    await expect(page.getByText('was not added')).toHaveCount(0)
  })
})

/**
 * A draft that a signed-in writer wrote on this browser and that is in no
 * account. The case turns a draft written signed out into Kim's own in the
 * browser's store, as the editor keeps it.
 */
test.describe('a writer’s own draft, in no account', () => {
  const WORDS = 'Written here by Kim.'
  const PLACE = 'Not in your account yet'
  const SENTENCE =
    'Not in your account yet. Quilltip shows it here only when you are signed in.'
  const add = (page: Page) =>
    page.getByRole('button', { name: 'Add to your account' })
  const saves = async () =>
    (await account()).calls.filter((c) => c.name === 'write:saveDraft').length

  /** Returns the draft's address. */
  async function kimsOwn(page: Page): Promise<string> {
    await startDraft(page)
    await title(page).fill('The ferry')
    await typeInBody(page, WORDS)
    await expect(status(page)).toHaveText('On this device')
    const guest = new URL(page.url()).pathname.split('/').pop()!
    await page.goto('/write')
    await expect(page.getByText('The ferry')).toBeVisible()
    const own = guest.replace(/^l-/, 'p-')
    await page.evaluate(
      ([from, to]) =>
        new Promise<void>((done, fail) => {
          const open = indexedDB.open('quilltip-drafts')
          open.onerror = () => fail(open.error)
          open.onsuccess = () => {
            const tx = open.result.transaction('drafts', 'readwrite')
            const drafts = tx.objectStore('drafts')
            const read = drafts.get(from!)
            read.onsuccess = () => {
              drafts.delete(from!)
              drafts.put({ ...read.result, localId: to, ownerId: 'u1' })
            }
            tx.oncomplete = () => {
              open.result.close()
              done()
            }
            tx.onerror = () => fail(tx.error)
          }
        }),
      [guest, own]
    )
    return `/write/${own}`
  }

  test('the desk names it, and adds it at a press: once, and only then', async ({
    context,
    page,
  }) => {
    await kimsOwn(page)
    await signIn(context, 'u1')
    await page.goto('/write')
    await expect(page.getByText(PLACE)).toBeVisible()
    await expect(page.getByText('The ferry')).toHaveCount(1)
    // Never with the drafts written signed out.
    await expect(page.getByText('on this device')).toHaveCount(0)
    await expect(page.getByText('Written signed out')).toHaveCount(0)
    await page.waitForTimeout(1_500)
    expect(await saves()).toBe(0)

    await page.getByRole('button', { name: 'More for The ferry' }).click()
    await page.getByRole('menuitem', { name: 'Add to your account' }).click()
    await expect(page.getByText('Added to your account')).toBeVisible()
    await expect(page.getByText(PLACE)).toHaveCount(0)
    await expect(page.getByText('The ferry')).toHaveCount(1)
    const { articles } = await account()
    expect(articles.map((a) => [a.authorId, words(a.content)])).toEqual([
      ['u1', WORDS],
    ])
    await page.reload()
    await expect(page.getByText('The ferry')).toHaveCount(1)
    await expect(page.getByText(PLACE)).toHaveCount(0)
  })

  /** Two of Kim's drafts, written on another device. */
  async function twoFromElsewhere() {
    for (const [i, name] of ['The harbour', 'The bridge'].entries())
      await fetch(`${BASE}/__seed?run=${encodeURIComponent(run)}`, {
        method: 'POST',
        body: JSON.stringify({
          authorId: 'u1',
          authorUsername: 'kim',
          title: name,
          updatedAt: Date.now() - (i + 1) * 3_600_000,
          content: {
            type: 'doc',
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: 'Words.' }],
              },
            ],
          },
        }),
      })
  }
  const ADDING = 'Adding to your account'

  test('the desk with drafts from another device alone: none says where it is, or that it is being added', async ({
    context,
    page,
  }) => {
    await twoFromElsewhere()
    await signIn(context, 'u1')
    await page.goto('/write')
    const current = page.locator('.qt-write-desk__current')
    const other = page
      .getByRole('list', { name: 'Other drafts' })
      .getByRole('link')
    await expect(current).toContainText('The harbour')
    await expect(other).toContainText('The bridge')
    for (const row of [current, other]) {
      await expect(row).not.toContainText(ADDING)
      await expect(row).not.toContainText(/this device|your account/)
    }
  })

  test('the desk with drafts from another device: only the one that is being added says so', async ({
    context,
    page,
  }) => {
    await kimsOwn(page)
    await twoFromElsewhere()
    await signIn(context, 'u1')
    await page.goto('/write')
    await expect(page.getByText(PLACE)).toBeVisible()
    await expect(page.getByText('The harbour')).toBeVisible()
    await expect(page.getByText('The bridge')).toBeVisible()
    await expect(page.getByText(ADDING)).toHaveCount(0)
    await control('/__delay?name=write:saveDraft&ms=3000')
    await page.getByRole('button', { name: 'More for The ferry' }).click()
    await page.getByRole('menuitem', { name: 'Add to your account' }).click()
    await expect(
      page.getByRole('link').filter({ hasText: ADDING })
    ).toContainText('The ferry')
    await expect(page.getByText(ADDING)).toHaveCount(1)
    await expect(page.getByText('Added to your account')).toBeVisible()
    await expect(page.getByText(ADDING)).toHaveCount(0)
    await expect(page.getByText('The ferry')).toHaveCount(1)
  })

  test('the desk: the account does not take it, the row and the words stay, and another press adds it', async ({
    context,
    page,
  }) => {
    await kimsOwn(page)
    await signIn(context, 'u1')
    await page.goto('/write')
    await control('/__fail?name=write:saveDraft&on=1')
    const menu = page.getByRole('button', { name: 'More for The ferry' })
    await menu.click()
    await page.getByRole('menuitem', { name: 'Add to your account' }).click()
    await expect(
      page.getByText(
        '“The ferry” was not added to your account. It is still on this device.'
      )
    ).toBeVisible()
    await expect(page.getByText(PLACE)).toBeVisible()
    expect((await account()).articles).toHaveLength(0)
    await control('/__fail?name=write:saveDraft&on=0')
    // For a moment after a choice, a press where the list was does nothing.
    const again = page.getByRole('menuitem', { name: 'Add to your account' })
    await expect(async () => {
      await menu.click()
      await expect(again).toBeVisible({ timeout: 300 })
    }).toPass()
    await again.click()
    await expect.poll(async () => (await account()).articles.length).toBe(1)
    await expect(page.getByText('was not added')).toHaveCount(0)
    await expect(page.getByText(PLACE)).toHaveCount(0)
  })

  test('the editor: she writes on, nothing is sent, and her press adds it with the text left as it is', async ({
    context,
    page,
  }) => {
    const address = await kimsOwn(page)
    await signIn(context, 'u1')
    await page.goto('/write')
    await page.getByRole('link', { name: /The ferry/ }).click()
    await expect(page).toHaveURL(address)
    await expect(body(page)).toHaveText(WORDS)
    await expect(page.getByText(SENTENCE)).toBeVisible()
    await body(page).click()
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.type(' And more.')
    await page.waitForTimeout(2_500)
    expect(await saves()).toBe(0)
    await expect(status(page)).toHaveText('On this device')
    // The same text stays in the editor: it is not built again.
    await body(page).evaluate((el) => el.setAttribute('data-same', ''))
    await add(page).click()
    await expect(status(page)).toHaveText('Saved')
    await expect(page.getByText(SENTENCE)).toHaveCount(0)
    await expect(page).toHaveURL(/\/write\/[a-z0-9]+$/)
    await expect(page.locator('[data-same]')).toHaveText(`${WORDS} And more.`)
    await body(page).click()
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.type(' Then the rest.')
    await expect
      .poll(async () => (await account()).articles.map((a) => words(a.content)))
      .toEqual([`${WORDS} And more. Then the rest.`])
    await page.goto('/write')
    await expect(page.getByText('The ferry')).toHaveCount(1)
  })

  /** How many drafts this browser's store has. */
  const draftsHere = (page: Page) =>
    page.evaluate(
      () =>
        new Promise<number>((done, fail) => {
          const open = indexedDB.open('quilltip-drafts')
          open.onerror = () => fail(open.error)
          open.onsuccess = () => {
            const all = open.result
              .transaction('drafts')
              .objectStore('drafts')
              .count()
            all.onsuccess = () => {
              open.result.close()
              done(all.result)
            }
            all.onerror = () => fail(all.error)
          }
        })
    )

  test('two tabs: the other one added it and wrote on, so this one shows the newest words, and nothing is added twice', async ({
    context,
    page,
  }) => {
    const address = await kimsOwn(page)
    await signIn(context, 'u1')
    await page.goto(address)
    await expect(body(page)).toHaveText(WORDS)
    const other = await context.newPage()
    await other.goto(address)
    await add(other).click()
    await expect(status(other)).toHaveText('Saved')
    await body(other).click()
    await other.keyboard.press('ControlOrMeta+End')
    await other.keyboard.type(' And more.')
    const articles = async () =>
      (await account()).articles.map((a) => words(a.content))
    await expect.poll(articles).toEqual([`${WORDS} And more.`])

    await add(page).click()
    await expect(body(page)).toHaveText(`${WORDS} And more.`)
    await expect(status(page)).toHaveText('Saved')
    await expect(add(page)).toHaveCount(0)
    await page.waitForTimeout(1_500)
    expect(await articles()).toEqual([`${WORDS} And more.`])
  })

  test('two tabs: the other one deleted it, so a press here says that the text is a new draft', async ({
    context,
    page,
  }) => {
    const address = await kimsOwn(page)
    await signIn(context, 'u1')
    await page.goto(address)
    await expect(body(page)).toHaveText(WORDS)
    const other = await context.newPage()
    await other.goto('/write')
    await other.getByRole('button', { name: 'More for The ferry' }).click()
    await other.getByRole('menuitem', { name: 'Delete draft' }).click()
    // It goes once Undo has gone.
    await expect(other.getByText('“The ferry” deleted.')).toBeVisible()
    await expect(other.getByRole('button', { name: 'Undo' })).toHaveCount(0, {
      timeout: 10_000,
    })
    await expect.poll(() => draftsHere(other)).toBe(0)

    await add(page).click()
    const said = page.getByRole('status').filter({
      hasText:
        'This draft was deleted somewhere else. Your text from here is kept as a new draft.',
    })
    await expect(said).toBeVisible()
    await expect(said).toContainText('Your text is kept')
    await expect(body(page)).toHaveText(WORDS)
    await expect(status(page)).toHaveText('Saved')
    expect((await account()).articles).toHaveLength(1)
  })

  test('the editor: the account does not take it, and says so once; the next press adds it', async ({
    context,
    page,
  }) => {
    const address = await kimsOwn(page)
    await signIn(context, 'u1')
    await page.goto(address)
    await expect(page.getByText(SENTENCE)).toBeVisible()
    await control('/__fail?name=write:saveDraft&on=1')
    await add(page).click()
    const refused = page.getByRole('alert').filter({ hasText: 'Not added' })
    await expect(refused).toHaveText(/Press Add to your account to try again\./)
    await expect(page.getByText(SENTENCE)).toBeVisible()
    await body(page).click()
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.type(' And more.')
    const sent = await saves()
    await page.waitForTimeout(2_500)
    expect(await saves()).toBe(sent)
    await page.reload()
    await expect(body(page)).toHaveText(`${WORDS} And more.`)
    await expect(page.getByText(SENTENCE)).toBeVisible()
    await control('/__fail?name=write:saveDraft&on=0')
    await add(page).click()
    await expect(status(page)).toHaveText('Saved')
    await expect(refused).toHaveCount(0)
    expect((await account()).articles.map((a) => words(a.content))).toEqual([
      `${WORDS} And more.`,
    ])
  })

  test('Publish waits for the account: refused, no sheet; then the sheet, and one article', async ({
    context,
    page,
  }) => {
    const address = await kimsOwn(page)
    await signIn(context, 'u1')
    await page.goto(address)
    await expect(page.getByText(SENTENCE)).toBeVisible()
    await control('/__fail?name=write:saveDraft&on=1')
    const publish = page.getByRole('button', { name: 'Publish', exact: true })
    await publish.click()
    await expect(
      page.getByRole('alert').filter({ hasText: 'Not published' })
    ).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await control('/__fail?name=write:saveDraft&on=0')
    await publish.click()
    await expect(page.getByRole('dialog', { name: 'Publish' })).toBeVisible()
    expect((await account()).articles).toHaveLength(1)
    expect((await account()).articles[0]!.published).toBe(false)
  })

  test('nobody else is shown it: not signed out, not another writer, not at its address', async ({
    context,
    page,
  }) => {
    const address = await kimsOwn(page)
    const none = async () => {
      await page.waitForTimeout(1_000)
      await expect(page.getByText('The ferry')).toHaveCount(0)
      await expect(page.getByText(WORDS)).toHaveCount(0)
      await expect(page.getByText(PLACE)).toHaveCount(0)
    }
    await page.goto('/write')
    await none()
    await page.goto(address)
    await none()
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
    await signIn(context, 'u2')
    await page.goto('/write')
    await none()
    await page.goto(address)
    await none()
    await expect(
      page.getByText(
        'It is on this device. Sign in with the account that wrote it to see it again.'
      )
    ).toBeVisible()
    await signIn(context, 'u1')
    await page.goto(address)
    await expect(body(page)).toHaveText(WORDS)
    expect(await saves()).toBe(0)
  })

  test('an address with nothing under it says so, and makes nothing', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await page.goto('/write/p-0b8f6c1e-2d3a-4f5b-8c6d-7e8f9a0b1c2d')
    await expect(page.getByText('This draft is not here.')).toBeVisible()
    await page.goto('/write')
    await expect(
      page.getByRole('link', { name: 'New article' }).first()
    ).toBeVisible()
    await expect(page.getByText('Untitled')).toHaveCount(0)
  })
})

test.describe('the desk', () => {
  test('empty, then a draft, then delete with Undo', async ({
    context,
    page,
  }) => {
    const body = page.locator('.qt-write-desk__empty-body')
    // Signed out, the share is said only in a browser that can make
    // passkeys. This one can (Playwright's WebKit on Linux has no WebAuthn).
    await page.addInitScript(passkeysOffered)
    // Signed out, the empty desk says sign-in waits until Publish. Where a
    // passkey writer cannot turn tips on, it promises no share.
    await page.goto('/write')
    await expect(body).toHaveText(
      'Readers tip the exact line that got them. No setup: you sign in when you publish.'
    )
    // Where passkey writers can turn tips on, the share is said.
    await context.addCookies([
      { name: 'qt_passkey_tips', value: 'on', url: BASE },
    ])
    await page.goto('/write')
    await expect(body).toHaveText(
      'Readers tip the exact line that got them. You keep 97.5% of every tip. No setup: you sign in when you publish.'
    )
    // A browser that cannot make passkeys: no share.
    const bare = await context.newPage()
    await bare.addInitScript(() =>
      Object.defineProperty(window, 'PublicKeyCredential', {
        value: undefined,
        configurable: true,
      })
    )
    await bare.goto('/write')
    await expect(bare.locator('.qt-write-desk__empty-body')).toHaveText(
      'Readers tip the exact line that got them. No setup: you sign in when you publish.'
    )
    await bare.close()
    // A build that cannot sign for a passkey account: no share.
    await context.addCookies([
      { name: 'qt_passkey_closed', value: '1', url: BASE },
    ])
    await page.goto('/write')
    await expect(body).toHaveText(
      'Readers tip the exact line that got them. No setup: you sign in when you publish.'
    )
    await context.clearCookies({ name: 'qt_passkey_closed' })
    await signIn(context, 'u1')
    await page.goto('/write')
    await expect(
      page.getByText('Write something worth a dollar.')
    ).toBeVisible()
    // Signed in, it says nothing about signing in. A writer with no passkey
    // account reads the share on the Publish sheet, for the article.
    await expect(body).toHaveText('Readers tip the exact line that got them.')
    // A passkey writer who can turn tips on reads it here.
    await control('/__passkey?user=u1&stage=ready')
    await page.goto('/write')
    await expect(body).toHaveText(
      'Readers tip the exact line that got them. You keep 97.5% of every tip.'
    )
    // Tips are testnet here, and the desk says so beside them.
    await expect(
      page.getByText(
        'Quilltip runs on Stellar testnet. Tips have no cash value.'
      )
    ).toBeVisible()
    await startDraft(page)
    await title(page).fill('A small thing')
    await typeInBody(page, 'The kettle knows before I do.')
    await expect(status(page)).toHaveText('Saved')
    await page.goto('/write')
    const card = page.getByRole('article', { name: 'A small thing' })
    await expect(card).toContainText('6 words · Continue writing')
    await card.getByRole('button', { name: 'More for A small thing' }).click()
    await page.getByRole('menuitem', { name: 'Delete draft' }).click()
    await expect(page.getByText('“A small thing” deleted.')).toBeVisible()
    await page.getByRole('button', { name: 'Undo' }).click()
    await expect(card).toBeVisible()
    await page.waitForTimeout(5_500)
    expect((await account()).articles).toHaveLength(1)
    await card.getByRole('button', { name: 'More for A small thing' }).click()
    await page.getByRole('menuitem', { name: 'Delete draft' }).click()
    await expect
      .poll(async () => (await account()).articles.length, {
        timeout: 10_000,
      })
      .toBe(0)
    await expect(
      page.getByText('Write something worth a dollar.')
    ).toBeVisible()
  })

  test('signed in, a list the account has not answered or could not read is never shown as an empty desk', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    // Not answered yet: the desk is loading.
    await control('/__delay?name=write:deskDrafts&ms=4000')
    await page.goto('/write')
    await expect(page.getByLabel('Loading your drafts')).toBeVisible()
    await expect(page.getByText('Write something worth a dollar.')).toHaveCount(
      0
    )
    await control('/__delay?name=write:deskDrafts&ms=0')
    // Could not be read: said, with Try again.
    await control('/__fail?name=write:deskDrafts&on=1')
    await page.goto('/write')
    await expect(
      page.getByText('Your writing could not be loaded.')
    ).toBeVisible()
    await expect(page.getByText('Write something worth a dollar.')).toHaveCount(
      0
    )
    await expect(page.getByText(/sign in when you publish/)).toHaveCount(0)
    await control('/__fail?name=write:deskDrafts&on=0')
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(
      page.getByText('Write something worth a dollar.')
    ).toBeVisible()
  })

  test('once a deletion has started, Undo is no longer offered', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await startDraft(page)
    await title(page).fill('A small thing')
    await typeInBody(page, 'The kettle knows before I do.')
    await expect(status(page)).toHaveText('Saved')
    await page.goto('/write')
    // The account takes a while to delete.
    await control('/__delay?name=articles:deleteArticle&ms=4000')
    const card = page.getByRole('article', { name: 'A small thing' })
    await card.getByRole('button', { name: 'More for A small thing' }).click()
    await page.getByRole('menuitem', { name: 'Delete draft' }).click()
    await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible()
    await expect(page.getByText('Deleting “A small thing”…')).toBeVisible({
      timeout: 7_000,
    })
    await expect(page.getByRole('button', { name: 'Undo' })).toHaveCount(0)
    await expect
      .poll(async () => (await account()).articles.length, {
        timeout: 10_000,
      })
      .toBe(0)
    await expect(
      page.getByText('Write something worth a dollar.')
    ).toBeVisible()
  })

  test('drafts only on this device come first, marked', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await startDraft(page)
    await title(page).fill('In the account')
    await typeInBody(page, 'Saved there.')
    await expect(status(page)).toHaveText('Saved')
    await control('/__fail?name=write:saveDraft&on=1')
    await startDraft(page)
    await title(page).fill('Only here')
    await typeInBody(page, 'Not there yet.')
    await expect(status(page)).toHaveText('On this device')
    await startDraft(page)
    await title(page).fill('Newest')
    await typeInBody(page, 'Last edited.')
    await page.waitForTimeout(400)
    await page.goto('/write')
    const rows = page
      .getByRole('list', { name: 'Other drafts' })
      .getByRole('link')
    await expect(rows.first()).toContainText('Only here')
    await expect(rows.first()).toContainText('On this device')
  })

  test('a slow account while the desk sends a draft kept here: the desk shows at once, the draft once', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await control('/__fail?name=write:saveDraft&on=1')
    await startDraft(page)
    await title(page).fill('Kept here')
    await typeInBody(page, 'Not yet in the account.')
    await expect(status(page)).toHaveText('On this device')
    await page.goto('/write/new')
    await expect(body(page)).toBeVisible()
    // The account answers again, slowly: each save takes 5 s, and the
    // desk's first page arrives after the desk has begun sending.
    await control('/__fail?name=write:saveDraft&on=0')
    await control('/__delay?name=write:saveDraft&ms=5000')
    await control('/__delay?name=write:deskDrafts&ms=800')
    await page.goto('/write')
    await expect(page.getByText('Kept here')).toHaveCount(1, { timeout: 3_000 })
    await expect(page.locator('.qt-write-desk__loading')).toHaveCount(0)
    await expect
      .poll(
        async () => (await account()).articles.map((a) => words(a.content)),
        {
          timeout: 15_000,
        }
      )
      .toContain('Not yet in the account.')
    await expect(page.getByText('Kept here')).toHaveCount(1)
  })

  test('every draft and every published article is in reach: Show more loads the next page', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    const now = Date.now()
    const seed = (article: object) =>
      fetch(`${BASE}/__seed?run=${encodeURIComponent(run)}`, {
        method: 'POST',
        body: JSON.stringify({
          authorId: 'u1',
          authorUsername: 'kim',
          content: {
            type: 'doc',
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: 'Words.' }],
              },
            ],
          },
          ...article,
        }),
      })
    for (let i = 1; i <= 25; i++)
      await seed({ title: `Draft ${i}`, updatedAt: now - i * 60_000 })
    const tipReads: string[] = []
    page.on('request', (request) => {
      if (request.postData()?.includes('publishing:registrationState'))
        tipReads.push(request.url())
    })
    for (let i = 1; i <= 23; i++)
      await seed({
        title: `Article ${i}`,
        slug: `article-${i}`,
        published: true,
        publishedAt: now - i * 86_400_000,
        updatedAt: now - 30 * 86_400_000 + i,
      })
    await page.goto('/write')
    const drafts = page
      .getByRole('list', { name: 'Other drafts' })
      .getByRole('link')
    const published = page
      .getByRole('region', { name: 'Published' })
      .getByRole('link')
    // The first page: the newest draft large, then 19 more; 20 articles,
    // the most recently published first.
    await expect(page.locator('.qt-write-desk__current')).toContainText(
      'Draft 1'
    )
    await expect(drafts).toHaveCount(19)
    await expect(published).toHaveCount(20)
    await expect(published.first()).toContainText('Article 1')
    await expect(published.first()).toContainText('Tips not on yet')
    await page.getByRole('button', { name: 'Show more drafts' }).click()
    await expect(drafts).toHaveCount(24)
    await expect(drafts.last()).toContainText('Draft 25')
    await expect(
      page.getByRole('button', { name: 'Show more drafts' })
    ).toHaveCount(0)
    await page.getByRole('button', { name: 'Show more articles' }).click()
    await expect(published).toHaveCount(23)
    await expect(published.last()).toContainText('Article 23')
    await expect(
      page.getByRole('button', { name: 'Show more articles' })
    ).toHaveCount(0)
    // Each row's tips come with the row: no read per article.
    expect(tipReads).toEqual([])
  })
})

test.describe('the editor', () => {
  test('toolbar by touch and keyboard, Focus and the count', async ({
    page,
  }, info) => {
    await startDraft(page)
    await title(page).fill('Tools')
    await typeInBody(page, 'One two three.')
    await expect(page.locator('.qt-write__count')).toHaveText('3 words · 1 min')
    const textStyle = page.getByRole('button', { name: 'Text style' })
    if (info.project.use.hasTouch) await textStyle.tap()
    else await textStyle.click()
    // The menu opens toward the page: every item is on the screen.
    const width = page.viewportSize()!.width
    for (const item of await page.getByRole('menuitem').all()) {
      const box = (await item.boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(width)
    }
    await page.getByRole('menuitem', { name: 'Heading', exact: true }).click()
    await expect(body(page).locator('h2')).toHaveText('One two three.')
    // Choosing a style returns the caret to the text (on the next frame).
    await expect(body(page)).toBeFocused()
    // That frame has run, so the caret stays in the text until moved.
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done))
        )
    )
    // By keyboard: the menu opens on Enter and moves with the arrows.
    await textStyle.focus()
    await page.keyboard.press('Enter')
    await expect(
      page.getByRole('menuitem', { name: 'Paragraph' })
    ).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(
      page.getByRole('menuitem', { name: 'Heading', exact: true })
    ).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(body(page).locator('h2')).toHaveCount(0)
    const focus = page.getByRole('button', { name: 'Focus' })
    await focus.click()
    await expect(focus).toHaveAttribute('aria-pressed', 'true')
    await expect(body(page)).toHaveAttribute('data-focus-mode', 'on')
  })

  test('with words selected, Text style offers Bold, Italic and Remove link, as the shortcuts do', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    const seeded = await fetch(
      `${BASE}/__seed?run=${encodeURIComponent(run)}`,
      {
        method: 'POST',
        body: JSON.stringify({
          title: 'Styles',
          authorId: 'u1',
          authorUsername: 'kim',
          content: {
            type: 'doc',
            content: [
              {
                type: 'paragraph',
                content: [
                  {
                    type: 'text',
                    text: 'Linked words',
                    marks: [
                      { type: 'link', attrs: { href: 'https://example.com' } },
                    ],
                  },
                ],
              },
            ],
          },
        }),
      }
    )
    const { id } = (await seeded.json()) as { id: string }
    await page.goto(`/write/${id}`)
    await expect(body(page)).toContainText('Linked words')
    await body(page).click()
    // Selected after the editor's own check on focus, which would put its
    // stored caret back over a selection made sooner.
    await afterFocusCheck(page)
    await selectAllWords(page)
    const style = page.getByRole('button', { name: 'Text style', exact: true })
    await style.click()
    const bold = page.getByRole('menuitem', { name: 'Bold', exact: true })
    await expect(bold).toBeVisible()
    // Its layout height (the menu scales in as it opens).
    expect(
      await bold.evaluate((el) => (el as HTMLElement).offsetHeight)
    ).toBeGreaterThanOrEqual(44)
    await expect(
      page.getByRole('menuitem', { name: 'Italic', exact: true })
    ).toBeVisible()
    await bold.click()
    await expect(body(page).locator('strong')).toHaveText('Linked words')
    await style.click()
    await expect(
      page.getByRole('menuitem', { name: 'Not bold', exact: true })
    ).toBeVisible()
    await page.getByRole('menuitem', { name: 'Remove link' }).click()
    await expect(body(page).locator('a')).toHaveCount(0)
    await expect(body(page)).toContainText('Linked words')
    // Nothing selected: the marks are not offered. The editor has just
    // taken focus back from the menu: collapse the selection after its own
    // focus check, which would put the stored selection back over it.
    await expect(body(page)).toBeFocused()
    await afterFocusCheck(page)
    await page.keyboard.press('ArrowRight')
    await style.click()
    await expect(page.getByRole('menuitem', { name: 'Bold' })).toHaveCount(0)
    await page.keyboard.press('Escape')
  })

  test('pictures: a paste with words is words, signed out a picture is refused in words, one at a time, and it keeps its place', async ({
    context,
    page,
  }) => {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
      'base64'
    ).toString('base64')
    const paste = (html: string | null) =>
      page.evaluate(
        ({ b64, html }) => {
          const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
          const data = new DataTransfer()
          if (html !== null) {
            data.setData('text/html', html)
            data.setData('text/plain', 'Pasted words')
          }
          data.items.add(new File([bytes], 'p.png', { type: 'image/png' }))
          document.querySelector('.ProseMirror')!.dispatchEvent(
            new ClipboardEvent('paste', {
              clipboardData: data,
              bubbles: true,
              cancelable: true,
            })
          )
        },
        { b64: png, html }
      )
    // Signed out: refused in words; the draft is as it was.
    await startDraft(page)
    await typeInBody(page, 'Signed out words.')
    await paste(null)
    await expect(
      page.getByText('Sign in to add pictures to a draft.')
    ).toBeVisible()
    await expect(body(page)).toHaveText('Signed out words.')
    expect(
      (await account()).calls.some((c) => c.name.startsWith('uploadIngress'))
    ).toBe(false)
    // Signed in: copying from a page brings words and a picture of them.
    await signIn(context, 'u1')
    await startDraft(page)
    await typeInBody(page, 'A picture follows.')
    await paste('<p>Pasted words</p>')
    await expect(body(page)).toContainText('Pasted words')
    await expect(body(page).locator('figure img')).toHaveCount(0)
    expect(
      (await account()).calls.some((c) => c.name.startsWith('uploadIngress'))
    ).toBe(false)
    // A picture alone, slow: a second is refused; typing before it moves it.
    await control('/__delay?name=upload&ms=4000')
    await paste(null)
    await expect(page.getByText(/Adding the picture/)).toBeVisible()
    await paste(null)
    await expect(
      page.getByText(
        'One picture at a time. Add the next one when this one is in.'
      )
    ).toBeVisible()
    // The caret to the start of the first line, and type there.
    await body(page)
      .locator('p')
      .first()
      .click({ position: { x: 1, y: 8 } })
    await page.keyboard.type('Start. ')
    await expect(body(page).locator('figure img')).toHaveCount(1, {
      timeout: 10_000,
    })
    await control('/__delay?name=upload&ms=0')
    const order = await body(page).evaluate((el) =>
      [...el.children].map((c) =>
        c.matches('figure') ? 'picture' : (c.textContent ?? '')
      )
    )
    expect(order[0]).toBe('Start. A picture follows.Pasted words')
    expect(order[1]).toBe('picture')
  })

  /** A paste, as the clipboard hands it to the page. */
  const pasteData = (page: Page, data: Record<string, string>) =>
    page.evaluate((entries) => {
      const clip = new DataTransfer()
      for (const [type, value] of Object.entries(entries))
        clip.setData(type, value)
      document.querySelector('.ProseMirror')!.dispatchEvent(
        new ClipboardEvent('paste', {
          clipboardData: clip,
          bubbles: true,
          cancelable: true,
        })
      )
    }, data)

  test('a pasted picture from another site: one line where it was, with Upload, and nothing of it saved', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await startDraft(page)
    await title(page).fill('Pictures')
    await typeInBody(page, 'Start.')
    await pasteData(page, {
      'text/html':
        '<p>Before.</p><img src="https://example.com/cat.jpg" alt="A cat"><p>After.</p>',
      'text/plain': 'Before. After.',
    })
    const line = body(page).getByRole('note')
    await expect(line).toContainText(
      'This image was not added. Upload it from your device.'
    )
    await expect(status(page)).toHaveText('Saved')
    expect(JSON.stringify((await account()).articles[0]!.content)).not.toMatch(
      /example\.com|This image/
    )
    const chooser = page.waitForEvent('filechooser')
    await line.getByRole('button', { name: 'Upload' }).click()
    await chooser
    await expect(line).toHaveCount(0)
  })

  test('signed out, Upload on a picture that was not added says to sign in, and the line stays', async ({
    page,
  }) => {
    await startDraft(page)
    await title(page).fill('Pictures')
    await typeInBody(page, 'Start.')
    await pasteData(page, {
      'text/html':
        '<p>Before.</p><img src="https://example.com/cat.jpg" alt="A cat"><p>After.</p>',
      'text/plain': 'Before. After.',
    })
    const line = body(page).getByRole('note')
    await expect(line).toContainText(
      'This image was not added. Upload it from your device.'
    )
    let chose = false
    page.on('filechooser', () => {
      chose = true
    })
    await line.getByRole('button', { name: 'Upload' }).click()
    await expect(
      page.getByText('Sign in to add pictures to a draft.')
    ).toBeVisible()
    await expect(line).toHaveCount(1)
    expect(chose).toBe(false)
  })

  test('a pasted web address becomes a link; over selected words it links them', async ({
    page,
  }) => {
    await startDraft(page)
    await title(page).fill('Links')
    await typeInBody(page, 'See ')
    await pasteData(page, { 'text/plain': 'https://example.org/archive' })
    await expect(body(page).locator('a')).toHaveAttribute(
      'href',
      'https://example.org/archive'
    )
    await expect(body(page).locator('a')).toHaveText(
      'https://example.org/archive'
    )
    await page.keyboard.type(' now.')
    await expect(body(page)).toHaveText('See https://example.org/archive now.')
    await expect(body(page).locator('a')).toHaveText(
      'https://example.org/archive'
    )
  })

  test('Mod-K opens Add a link on the selected words', async ({ page }) => {
    await startDraft(page)
    await title(page).fill('Links')
    await typeInBody(page, 'A word to link.')
    await selectAllWords(page)
    await pressMod(page, 'k')
    const sheet = page.getByRole('dialog', { name: 'Add a link' })
    await expect(sheet).toBeVisible()
    await sheet.getByLabel('Link address').fill('example.com')
    await sheet.getByRole('button', { name: 'Add link' }).click()
    await expect(body(page).locator('a')).toHaveAttribute(
      'href',
      /^https:\/\/example\.com\/?$/
    )
    // The next key writes after the link, never over the linked words.
    await expect(body(page)).toBeFocused()
    await page.keyboard.type(' More.')
    await expect(body(page)).toHaveText('A word to link. More.')
    await expect(body(page).locator('a')).toHaveText('A word to link.')
  })

  // A browser runs waiting input before the page's selectionchange, so on a
  // busy page a shortcut pressed just after a selection can reach the editor
  // before the editor has read that selection. Here the selection and the
  // key are in one task: the key always comes first.
  const selectThenPress = (page: Page, key: string) =>
    body(page).evaluate((node, pressed) => {
      const range = document.createRange()
      range.selectNodeContents(node.querySelector('p')!)
      const selection = getSelection()!
      selection.removeAllRanges()
      selection.addRange(range)
      const apple = /Mac|iP(hone|[oa]d)/.test(navigator.platform)
      node.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: pressed,
          code: `Key${pressed.toUpperCase()}`,
          metaKey: apple,
          ctrlKey: !apple,
          bubbles: true,
          cancelable: true,
        })
      )
    }, key)

  test('Mod-K before the editor has read the selection still links the selected words', async ({
    page,
  }) => {
    await startDraft(page)
    await title(page).fill('Links')
    await typeInBody(page, 'A word to link.')
    await selectThenPress(page, 'k')
    const sheet = page.getByRole('dialog', { name: 'Add a link' })
    await expect(sheet).toBeVisible()
    await sheet.getByLabel('Link address').fill('example.com')
    await sheet.getByRole('button', { name: 'Add link' }).click()
    await expect(body(page)).toHaveText('A word to link.')
    await expect(body(page).locator('a')).toHaveText('A word to link.')
  })

  test('Mod-B before the editor has read the selection bolds the selected words', async ({
    page,
  }) => {
    await startDraft(page)
    await title(page).fill('Bold')
    await typeInBody(page, 'A word to bold.')
    await selectThenPress(page, 'b')
    await expect(body(page).locator('strong')).toHaveText('A word to bold.')
  })

  test('Mod-B pressed as focus comes back to the text bolds the words selected before', async ({
    page,
  }) => {
    await startDraft(page)
    await title(page).fill('Bold')
    await typeInBody(page, 'A word to bold.')
    // Select "word" and let the editor read it (after its check 20 ms after
    // focus, as in selectAllWords).
    await body(page).evaluate(() => new Promise((done) => setTimeout(done, 25)))
    await body(page).evaluate((node) => {
      const text = node.querySelector('p')!.firstChild!
      const range = document.createRange()
      range.setStart(text, 2)
      range.setEnd(text, 6)
      getSelection()!.removeAllRanges()
      getSelection()!.addRange(range)
    })
    await body(page).evaluate(() => new Promise((done) => setTimeout(done, 50)))
    await title(page).focus()
    // Focus comes back by keys (as a Tab does): the browser puts the caret at
    // the start of the text, and the key comes in the same task, before the
    // editor puts its own selection back.
    await body(page).evaluate((node) => {
      node.focus()
      const apple = /Mac|iP(hone|[oa]d)/.test(navigator.platform)
      node.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'b',
          code: 'KeyB',
          metaKey: apple,
          ctrlKey: !apple,
          bubbles: true,
          cancelable: true,
        })
      )
    })
    await expect(body(page).locator('strong')).toHaveText('word')
    await expect(body(page)).toHaveText('A word to bold.')
  })

  test('Change the link: the whole link changes from a caret inside it', async ({
    page,
  }) => {
    await startDraft(page)
    await title(page).fill('Links')
    await typeInBody(page, 'Read the archive')
    // The editor reads a selection made by keys from the page's
    // `selectionchange`; a listener added after the editor's own hears each
    // one after the editor has.
    await page.evaluate(() => {
      const w = window as unknown as { __selected: string | null }
      w.__selected = null
      document.addEventListener('selectionchange', () => {
        const s = getSelection()
        // Strictly inside the link's text: at its end the caret is after
        // the link to the editor (a link does not grow at its end).
        const node = s?.anchorNode
        const inside =
          !!node?.parentElement?.closest('a') &&
          s!.anchorOffset > 0 &&
          s!.anchorOffset < (node.textContent ?? '').length
        w.__selected = s ? `${s.toString()}|${inside ? 'in a link' : ''}` : null
      })
    })
    const heard = () =>
      page.evaluate(
        () => (window as unknown as { __selected: string | null }).__selected
      )
    await afterFocusCheck(page)
    await page.keyboard.down('Shift')
    for (let i = 0; i < 'archive'.length; i++)
      await page.keyboard.press('ArrowLeft')
    await page.keyboard.up('Shift')
    await expect.poll(heard).toMatch(/^archive\|/)
    await pressMod(page, 'k')
    let sheet = page.getByRole('dialog', { name: 'Add a link' })
    await sheet.getByLabel('Link address').fill('example.com/one')
    await sheet.getByRole('button', { name: 'Add link' }).click()
    await expect(sheet).toHaveCount(0)
    // The caret back inside the linked word, with nothing selected.
    await expect(body(page)).toBeFocused()
    await afterFocusCheck(page)
    // Three letters back: inside the word, whichever side of the link's end
    // the caret came back on.
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft')
    await expect.poll(heard).toBe('|in a link')
    await pressMod(page, 'k')
    sheet = page.getByRole('dialog', { name: 'Change the link' })
    await sheet.getByLabel('Link address').fill('example.com/two')
    await sheet.getByRole('button', { name: 'Change link' }).click()
    await expect(body(page).locator('a')).toHaveCount(1)
    await expect(body(page).locator('a')).toHaveText('archive')
    await expect(body(page).locator('a')).toHaveAttribute(
      'href',
      'https://example.com/two'
    )
  })

  test('a new draft starts at its title (on a touch screen, at the writer’s tap), says Start writing, and shows no count until there are words', async ({
    page,
  }, info) => {
    await startDraft(page)
    if (info.project.use.hasTouch) {
      // No focus without a tap: a phone would hold it with no keyboard.
      await afterFocusCheck(page)
      await expect(title(page)).not.toBeFocused()
      await expect(body(page)).not.toBeFocused()
      await title(page).tap()
    }
    await expect(title(page)).toBeFocused()
    const first = body(page).locator('p').first()
    await expect(first).toHaveAttribute('data-placeholder', 'Start writing')
    expect(
      await first.evaluate((p) => getComputedStyle(p, '::before').content)
    ).toBe('"Start writing"')
    await expect(page.locator('.qt-write__count')).toHaveText('')
    await typeInBody(page, 'One two.')
    await expect(page.locator('.qt-write__count')).toHaveText('2 words · 1 min')
    await expect(first).not.toHaveAttribute('data-placeholder', /./)
  })

  test('coming back to a draft: the caret is where the writer left it, and the page has not moved', async ({
    page,
  }) => {
    await startDraft(page)
    await title(page).fill('Fish')
    await typeInBody(page, 'One fish. Two fish.')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Red fish.')
    // The caret goes to the start of the first line (a click at its left
    // edge: Home does not move a caret on macOS), then four letters in.
    await body(page)
      .getByText('One fish. Two fish.')
      .click({ position: { x: 1, y: 8 } })
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight')
    const stored = () =>
      page.evaluate(
        (localId) =>
          new Promise<number | null>((done) => {
            const open = indexedDB.open('quilltip-drafts')
            open.onsuccess = () => {
              const get = open.result
                .transaction('drafts')
                .objectStore('drafts')
                .get(localId)
              get.onsuccess = () => done(get.result?.caret?.pos ?? null)
              get.onerror = () => done(null)
            }
            open.onerror = () => done(null)
          }),
        new URL(page.url()).pathname.split('/').pop()!
      )
    // Kept on this device once the caret rests (position 1 is the first
    // line's start, so four characters in is 5).
    await expect.poll(stored).toBe(5)
    await page.reload()
    await expect(body(page)).toBeVisible()
    await expect(body(page)).toContainText('Red fish.')
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
    // A phone opens no keyboard for it: the text takes focus only by the
    // writer's own act, and the caret is there when it does.
    if (!(await body(page).evaluate((el) => el === document.activeElement)))
      await body(page).focus()
    await expect
      .poll(() =>
        page.evaluate(() => {
          const s = getSelection()!
          return `${s.anchorNode?.textContent}|${s.anchorOffset}|${s.isCollapsed}`
        })
      )
      .toBe('One fish. Two fish.|4|true')
    await page.keyboard.type('big ')
    await expect(body(page).locator('p').first()).toHaveText(
      'One big fish. Two fish.'
    )
  })

  test('five keystrokes: the editor’s options are never reset, and the count changes once, when typing pauses', async ({
    page,
  }) => {
    await startDraft(page)
    await title(page).fill('Count')
    await typeInBody(page, 'Start.')
    await expect(page.locator('.qt-write__count')).toHaveText('1 word · 1 min')
    await page.evaluate(() => {
      const w = window as unknown as {
        __setOptions: number
        __countChanges: number
      }
      const editor = (
        document.querySelector('.ProseMirror') as unknown as {
          editor: { setOptions: (...args: unknown[]) => unknown }
        }
      ).editor
      w.__setOptions = 0
      const original = editor.setOptions.bind(editor)
      editor.setOptions = (...args: unknown[]) => {
        w.__setOptions += 1
        return original(...args)
      }
      w.__countChanges = 0
      new MutationObserver(() => {
        w.__countChanges += 1
      }).observe(document.querySelector('.qt-write__count')!, {
        subtree: true,
        childList: true,
        characterData: true,
      })
    })
    await page.keyboard.type(' abcd', { delay: 30 })
    await expect(page.locator('.qt-write__count')).toHaveText('2 words · 1 min')
    await page.waitForTimeout(500)
    const seen = await page.evaluate(() => {
      const w = window as unknown as {
        __setOptions: number
        __countChanges: number
      }
      return { setOptions: w.__setOptions, countChanges: w.__countChanges }
    })
    expect(seen.setOptions).toBe(0)
    // One update after typing paused (its text and number may be two
    // mutations), never one per keystroke.
    expect(seen.countChanges).toBeLessThanOrEqual(2)
  })

  test('a picture uploads with progress, and can be stopped', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await startDraft(page)
    await typeInBody(page, 'A picture follows.')
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
      'base64'
    )
    const file = { name: 'shelf.png', mimeType: 'image/png', buffer: png }
    await control('/__delay?name=upload&ms=4000')
    await page.locator('input[type=file]').setInputFiles(file)
    await expect(page.getByText(/Adding the picture/)).toBeVisible()
    await page.getByRole('button', { name: 'Stop' }).click()
    await expect(page.getByText(/Adding the picture/)).toHaveCount(0)
    await expect(body(page).locator('figure img')).toHaveCount(0)
    await control('/__delay?name=upload&ms=0')
    await page.locator('input[type=file]').setInputFiles(file)
    await expect(body(page).locator('figure img')).toHaveCount(1)
    const src = await body(page).locator('figure img').getAttribute('src')
    expect(src?.startsWith(`${BASE}/api/storage/`)).toBe(true)
    // Storage refuses: Write's own sentence, never the server's text.
    await control('/__fail?name=upload&on=1')
    await page.locator('input[type=file]').setInputFiles(file)
    await expect(
      page.getByText('The picture did not upload. Try again.')
    ).toBeVisible()
    await expect(page.getByText(/bucket|Internal/)).toHaveCount(0)
    await control('/__fail?name=upload&on=0')
  })

  test('a picture that can’t be used says so and asks for another; one that was lost on the way says to try again', async ({
    context,
    page,
  }) => {
    const refused =
      'This picture can’t be used. The file may be damaged. Choose another one.'
    const again = 'The picture did not upload. Try again.'
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
      'base64'
    )
    const choose = (name: string, mimeType: string, buffer: Buffer) =>
      page.locator('input[type=file]').setInputFiles({ name, mimeType, buffer })
    const good = () => choose('shelf.png', 'image/png', png)
    const tickets = async () =>
      (await account()).calls.filter(
        (c) => c.name === 'uploadIngress:issueTicket'
      ).length
    const pictures = body(page).locator('figure img')
    await signIn(context, 'u1')
    await startDraft(page)
    await typeInBody(page, 'Before after.')

    // The browser cannot open it: nothing of it leaves the device.
    await choose('torn.jpg', 'image/jpeg', Buffer.from('not a picture'))
    await expect(page.getByText(refused)).toBeVisible()
    await expect(page.getByText(/Try again/)).toHaveCount(0)
    expect(await tickets()).toBe(0)

    // A damaged GIF goes up as it is, and the endpoint refuses it. The words
    // typed meanwhile and the place of the caret stay.
    for (let i = 0; i < 'after.'.length; i++)
      await page.keyboard.press('ArrowLeft', { delay: 30 })
    await expect
      .poll(() => page.evaluate(() => getSelection()!.anchorOffset))
      .toBe('Before '.length)
    // The editor reads the caret a moment after the browser moves it.
    await page.waitForTimeout(200)
    await control('/__delay?name=upload&ms=1500')
    await choose('torn.gif', 'image/gif', Buffer.from('GIF89a, and no more'))
    await expect(page.getByText(/Adding the picture/)).toBeVisible()
    await page.keyboard.type('and ')
    await expect(page.getByText(refused)).toBeVisible()
    await expect(page.getByText(/Try again/)).toHaveCount(0)
    expect(await tickets()).toBe(1)
    await page.keyboard.type('long ')
    await expect(body(page)).toHaveText('Before and long after.')
    await expect(pictures).toHaveCount(0)
    await control('/__delay?name=upload&ms=0')

    // Whole on the smallest phone, in large text.
    const size = page.viewportSize()!
    await page.setViewportSize({ width: 320, height: 568 })
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    const said = page.getByText(refused)
    // The caret's line follows the last key in a later frame: the scrolls
    // below come after it.
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done))
        )
    )
    // The page may be at the caret by now or still at its top. From both, a
    // writer who scrolls to the sentence has all of it between the two bars,
    // and the page leaves it there.
    for (const from of ['the top', 'the foot']) {
      await said.evaluate((el, from) => {
        const edge = (bar: string, side: 'top' | 'bottom') =>
          document.querySelector(bar)!.getBoundingClientRect()[side]
        scrollTo(0, from === 'the top' ? 0 : document.body.scrollHeight)
        const { top, bottom } = el.getBoundingClientRect()
        const middle =
          (edge('.qt-write__top', 'bottom') + edge('.qt-write__dock', 'top')) /
          2
        scrollBy(0, (top + bottom) / 2 - middle)
      }, from)
      await page.waitForTimeout(500)
      const room = await said.evaluate((el) => {
        const { top, bottom } = el.getBoundingClientRect()
        const bar = document.querySelector('.qt-write__top')!
        const tools = document.querySelector('.qt-write__dock')!
        return {
          underTheBar: bar.getBoundingClientRect().bottom - top,
          underTheTools: bottom - tools.getBoundingClientRect().top,
        }
      })
      expect(room.underTheBar, from).toBeLessThanOrEqual(0)
      expect(room.underTheTools, from).toBeLessThanOrEqual(0)
      await expect(said).toBeInViewport({ ratio: 1 })
      expect(
        await said.evaluate((el) => {
          const words = document.createRange()
          words.selectNodeContents(el)
          const { left, right } = words.getBoundingClientRect()
          return left >= 0 && right <= innerWidth
        })
      ).toBe(true)
    }
    await page.evaluate(() => {
      document.documentElement.style.fontSize = ''
    })
    await page.setViewportSize(size)

    // Lost on the way: the same picture can go through.
    await page.route('**/__upload', (route) => route.abort())
    await good()
    await expect(page.getByText(again)).toBeVisible()
    await expect(page.getByText(refused)).toHaveCount(0)
    await page.unroute('**/__upload')
    await good()
    await expect(pictures).toHaveCount(1)
    await expect(page.getByText(again)).toHaveCount(0)

    // After a refusal another picture goes in, and the sentence goes.
    await choose('torn.gif', 'image/gif', Buffer.from('GIF89a, and no more'))
    await expect(page.getByText(refused)).toBeVisible()
    await good()
    await expect(pictures).toHaveCount(2)
    await expect(page.getByText(refused)).toHaveCount(0)
  })

  test('Read it on a draft with no words yet: Write’s own sentence, never the reader’s not-available state', async ({
    page,
  }) => {
    await startDraft(page)
    await title(page).fill('Only a title')
    await page.getByRole('button', { name: 'Read it' }).click()
    await expect(
      page.getByText('Nothing to read yet. Write something first.')
    ).toBeVisible()
    await expect(
      page.getByRole('document', { name: 'Your article as a reader sees it' })
    ).toHaveCount(0)
    await expect(page.getByText(/not available/i)).toHaveCount(0)
  })

  test('Read it: tap a sentence, the dashed line, kept after reload', async ({
    page,
  }) => {
    await startDraft(page)
    await title(page).fill('Shelf')
    await typeInBody(
      page,
      'I stopped buying books. Most of them, it turned out, I had kept for one sentence.'
    )
    await page.getByRole('button', { name: 'Read it' }).click()
    const reading = page.getByRole('document', {
      name: 'Your article as a reader sees it',
    })
    await reading.getByText('Most of them').click()
    await expect(page.getByText('Share line chosen')).toBeVisible()
    const line = reading.locator('mark[data-state="share-line"]')
    await expect(line).toHaveText(
      'Most of them, it turned out, I had kept for one sentence.'
    )
    await page.waitForTimeout(400)
    await page.reload()
    await page.getByRole('button', { name: 'Read it' }).click()
    await expect(
      page
        .getByRole('document', { name: 'Your article as a reader sees it' })
        .locator('mark[data-state="share-line"]')
    ).toHaveText('Most of them, it turned out, I had kept for one sentence.')
  })

  test('the earlier editor’s backup: shown only to the writer whose article it is; with no article, to nobody, and the old key keeps it', async ({
    context,
    page,
  }) => {
    const words = (text: string) => ({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    })
    const seeded = await fetch(
      `${BASE}/__seed?run=${encodeURIComponent(run)}`,
      {
        method: 'POST',
        body: JSON.stringify({
          title: 'Kettle',
          content: words('Saved words.'),
          authorId: 'u1',
          authorUsername: 'kim',
        }),
      }
    )
    const { id } = (await seeded.json()) as { id: string }
    const leave = (backup: object) =>
      page.evaluate(
        (value) => localStorage.setItem('quilltip_draft_backup', value),
        JSON.stringify(backup)
      )
    const oldKey = () =>
      page.evaluate(() => localStorage.getItem('quilltip_draft_backup'))
    // Writer B (Ama) on this browser.
    await signIn(context, 'u2')
    await page.goto('/write')
    // A backup with no article: whose it is cannot be known.
    const noArticle = {
      title: 'Nobody’s',
      content: words('Words of no known writer.'),
      savedAt: Date.now(),
    }
    await leave(noArticle)
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Write' })).toBeVisible()
    await page.waitForTimeout(1_000)
    await expect(page.getByText('Nobody’s')).toHaveCount(0)
    expect(JSON.parse((await oldKey())!)).toEqual(noArticle)
    // A backup of Kim's article: Ama never sees it.
    await leave({
      title: 'Kettle',
      content: words('Saved words. And the unsaved end.'),
      articleId: id,
      savedAt: Date.now(),
    })
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Write' })).toBeVisible()
    await page.waitForTimeout(1_000)
    await expect(page.getByText('Kettle')).toHaveCount(0)
    await expect(page.getByText('drafts on this device')).toHaveCount(0)
    await expect(page.getByText('draft on this device')).toHaveCount(0)
    await page.goto(`/write/${id}`)
    await expect(page.getByText('This draft is not here.')).toBeVisible()
    await expect(page.getByText('the unsaved end')).toHaveCount(0)
    // Signed out: nobody.
    await context.clearCookies({ name: 'qt_user' })
    await page.goto('/write')
    await page.waitForTimeout(1_000)
    await expect(page.getByText('Kettle')).toHaveCount(0)
    // Kim signs in: hers, once her account lists the article.
    await signIn(context, 'u1')
    await page.goto('/write')
    await expect(page.getByText('And the unsaved end.')).toBeVisible()
  })
})

test.describe('a press on the writing tools', () => {
  const add = (page: Page) => page.getByRole('button', { name: 'Add an image' })
  /** The writer's own way to a picture: the button, then a file. */
  const choose = async (
    page: Page,
    press: () => Promise<void>,
    file: { name: string; mimeType: string; buffer: Buffer }
  ) => {
    const chooser = page.waitForEvent('filechooser')
    // A key reaches the page by its own way, and can pass the word that the
    // test takes the chooser. A question goes the way of that word, after it:
    // once it is answered, the page has heard both.
    await page.evaluate(() => null)
    await press()
    await (await chooser).setFiles(file)
  }
  const torn = {
    name: 'torn.gif',
    mimeType: 'image/gif',
    buffer: Buffer.from('GIF89a, and no more'),
  }
  const shelf = {
    name: 'shelf.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
      'base64'
    ),
  }
  /** An upload that stays on its way until the function given back is called;
   * then it arrives, or is lost. */
  const holdUpload = async (page: Page, lost = false) => {
    let arrive = () => {}
    const held = new Promise<void>((resolve) => (arrive = resolve))
    await page.route('**/__upload', async (route) => {
      await held
      await (lost ? route.abort() : route.continue())
    })
    return () => arrive()
  }
  const notice = (page: Page, says: RegExp) =>
    page.locator('.qt-notice').filter({ hasText: says })
  const another = /another/
  /** What the writer typed, without what stands with a picture. */
  const typed = (page: Page) =>
    body(page).evaluate((el) =>
      [...el.querySelectorAll('p')].map((p) => p.textContent).join('')
    )

  /** `A short one.`, with the caret before ` one.` */
  const insideSentence = async (page: Page) => {
    await typeInBody(page, 'A short one.')
    await afterFocusCheck(page)
    for (let i = 0; i < ' one.'.length; i++)
      await page.keyboard.press('ArrowLeft')
    await drawn(page)
    expect(
      await page.evaluate(() => {
        const at = getSelection()!
        return at.focusNode?.textContent?.slice(at.focusOffset)
      }),
      'what stands after the caret'
    ).toBe(' one.')
  }

  for (const [what, file, says] of [
    ['a picture that goes in', shelf, null],
    ['a picture that is refused', torn, another],
    ['a picture that does not upload', shelf, /did not upload/],
  ] as const)
    test(`Add an image, and ${what}: the words typed meanwhile and after are in the text`, async ({
      context,
      page,
    }, info) => {
      await signIn(context, 'u1')
      await startDraft(page)
      await typeInBody(page, 'A short one.')
      const arrive = await holdUpload(page, file === shelf && says !== null)
      await choose(
        page,
        () => (info.project.use.hasTouch ? add(page).tap() : add(page).click()),
        file
      )
      await expect(
        page.getByRole('progressbar', { name: 'Adding the picture' })
      ).toBeVisible()
      await drawn(page)
      await page.keyboard.type(' And two more.')
      expect(await typed(page)).toBe('A short one. And two more.')
      arrive()
      if (says) await expect(notice(page, says)).toBeVisible()
      await expect(body(page).locator('figure img')).toHaveCount(says ? 0 : 1)
      await page.keyboard.type(' And on.')
      expect(await typed(page)).toBe('A short one. And two more. And on.')
      await expect(body(page)).toBeFocused()
    })

  test('with Tab and Enter, Add an image keeps the focus', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await startDraft(page)
    await typeInBody(page, 'A short one.')
    await add(page).focus()
    await choose(page, () => page.keyboard.press('Enter'), torn)
    await expect(notice(page, another)).toBeVisible()
    await expect(add(page)).toBeFocused()
  })

  test('inside a sentence, Add an image and then Focus: the words stay where they are typed', async ({
    context,
    page,
  }, info) => {
    const press = (button: Locator) =>
      info.project.use.hasTouch ? button.tap() : button.click()
    await signIn(context, 'u1')
    await startDraft(page)
    await insideSentence(page)
    const arrive = await holdUpload(page)
    await choose(page, () => press(add(page)), shelf)
    await expect(
      page.getByRole('progressbar', { name: 'Adding the picture' })
    ).toBeVisible()
    await drawn(page)
    await page.keyboard.type(' and plain')
    expect(await typed(page)).toBe('A short and plain one.')
    const focus = page.getByRole('button', { name: 'Focus', exact: true })
    await press(focus)
    await expect(focus).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.type(' and true')
    expect(await typed(page)).toBe('A short and plain and true one.')
    arrive()
    await expect(body(page).locator('figure img')).toHaveCount(1)
    await page.keyboard.type(' and new')
    expect(await typed(page)).toBe('A short and plain and true and new one.')
    await expect(focus).toHaveAttribute('aria-pressed', 'true')
    await expect(body(page)).toBeFocused()
  })

  /** The sheet of Add a link, opened by a press with the caret before
   * ` one.` in `A short one.` */
  const openLink = async (page: Page, touch: boolean) => {
    await startDraft(page)
    await insideSentence(page)
    const button = page.getByRole('button', { name: 'Add a link' })
    await (touch ? button.tap() : button.click())
    const sheet = page.getByRole('dialog', { name: 'Add a link' })
    await expect(sheet.getByLabel('Link address')).toBeFocused()
    await settledBox(sheet.getByRole('button', { name: 'Add link' }))
    return sheet
  }
  /** The sheet has left the page and has given the focus back, to the text or
   * to a button: it does that a moment after it has gone. */
  const sheetGone = async (page: Page) => {
    await expect(page.locator('dialog[open]')).toHaveCount(0)
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.tagName), {
        message: 'the focus comes back after the sheet',
      })
      .not.toBe('BODY')
    await afterFocusCheck(page)
  }

  for (const how of ['Escape', 'its close button', 'a press outside it'])
    test(`Add a link, left without a link by ${how}: the next words are where the caret was`, async ({
      page,
    }, info) => {
      const touch = !!info.project.use.hasTouch
      const sheet = await openLink(page, touch)
      if (how === 'Escape') await page.keyboard.press('Escape')
      else if (how === 'its close button') {
        const close = sheet.getByRole('button', { name: 'Close' })
        await (touch ? close.tap() : close.click())
      } else {
        // The corner of the page: no sheet reaches it.
        expect(
          await page.evaluate(
            () => document.elementFromPoint(8, 8)?.tagName ?? ''
          )
        ).toBe('DIALOG')
        await (touch ? page.touchscreen.tap(8, 8) : page.mouse.click(8, 8))
      }
      await sheetGone(page)
      await page.keyboard.type(' and plain')
      expect(await typed(page)).toBe('A short and plain one.')
      await expect(body(page)).toBeFocused()
      await expect(body(page).locator('a')).toHaveCount(0)
    })

  test('Add a link by a press: the next words come after the link', async ({
    page,
  }, info) => {
    const sheet = await openLink(page, !!info.project.use.hasTouch)
    await page.keyboard.type('example.com')
    await page.keyboard.press('Enter')
    await expect(sheet).toHaveCount(0)
    await sheetGone(page)
    await expect(body(page).locator('a')).toHaveCount(1)
    const linked = await typed(page)
    expect(linked).toMatch(/^A short.*example\.com\/? one\.$/)
    await page.keyboard.type(' and plain')
    expect(await typed(page)).toBe(linked.replace(/ one\.$/, ' and plain one.'))
    await expect(body(page)).toBeFocused()
  })

  test('with Tab and Enter, a link sheet left without a link gives the focus back to its button', async ({
    page,
  }) => {
    await startDraft(page)
    await typeInBody(page, 'A short one.')
    const button = page.getByRole('button', { name: 'Add a link' })
    await button.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByLabel('Link address')).toBeFocused()
    await page.keyboard.press('Escape')
    await sheetGone(page)
    await expect(button).toBeFocused()
  })

  test('Focus leaves the writer in the text', async ({ page }, info) => {
    await startDraft(page)
    await typeInBody(page, 'A short one.')
    const focus = page.getByRole('button', { name: 'Focus', exact: true })
    await (info.project.use.hasTouch ? focus.tap() : focus.click())
    await expect(focus).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.type(' And on.')
    await expect(body(page)).toHaveText('A short one. And on.')
    await expect(focus).toHaveAttribute('aria-pressed', 'true')
  })
})

test.describe('publishing', () => {
  async function readyDraft(
    page: Page,
    words = 'It was a good shelf. Oak, put up by someone who meant it.'
  ) {
    await startDraft(page)
    await title(page).fill('The shelf')
    await typeInBody(page, words)
    await expect(status(page)).toHaveText('Saved')
  }

  test('a read of the sheet that fails: the writer is told, with Try again and Close, and Try again opens the sheet', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await readyDraft(page)
    // One of the sheet's own reads fails every time (as a backend that
    // times a query out): it is asked again twice, a second and then three
    // more apart, with the sheet still there; then the sheet's body throws
    // into its load boundary.
    await control('/__fail?name=publishing:registrationState&on=1')
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish', exact: true })
    const failed = sheet.locator('[data-error]')
    await page.waitForTimeout(2_000)
    await expect(sheet).toBeVisible()
    await expect(failed).toHaveCount(0)
    await expect(failed).toHaveAttribute('data-error', /^threw:/, {
      timeout: 15_000,
    })
    await expect(failed).toContainText('This part stopped working')
    await expect(
      failed.getByRole('button', { name: 'Try again' })
    ).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Close' })).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Publish' })).toHaveCount(0)
    // The account answers again: Try again opens the sheet, ready to publish.
    await control('/__fail?name=publishing:registrationState&on=0')
    await failed.getByRole('button', { name: 'Try again' }).click()
    await expect(sheet.getByRole('button', { name: 'Publish' })).toBeVisible()
    await expect(sheet.locator('[data-error]')).toHaveCount(0)
    await expect(sheet.getByLabel('The line card')).toContainText(
      'It was a good shelf.'
    )
  })

  test('on a phone, a newcomer goes from the empty desk to a published article and never meets a wallet', async ({
    context,
    page,
  }, testInfo) => {
    test.skip(!testInfo.project.name.endsWith('-390'), 'A phone journey')
    const walletCode: string[] = []
    page.on('request', (request) => {
      if (/wallet|walletconnect|freighter|albedo|xbull/i.test(request.url()))
        walletCode.push(new URL(request.url()).pathname)
    })
    // Every step: no word of a wallet on the screen, and no wallet dialog.
    const noWallet = async (step: string) => {
      await expect(page.getByText(/wallet/i), step).toHaveCount(0)
      await expect(
        page.getByRole('dialog', { name: /wallet/i }),
        step
      ).toHaveCount(0)
    }
    await signIn(context, 'u5')
    await page.goto('/write')
    await noWallet('the empty desk')
    await press(page, page.getByRole('link', { name: 'New article' }).first())
    await expect(body(page)).toBeVisible()
    await title(page).fill('The shelf')
    await typeInBody(
      page,
      'It was a good shelf. Oak, put up by someone who meant it.'
    )
    await expect(status(page)).toHaveText('Saved')
    await noWallet('the editor')
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    await sheet.getByLabel('Name').fill('Noor Haddad')
    await expect(sheet.getByText('That link is free.')).toBeVisible()
    await noWallet('the Publish sheet')
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible()
    // The tips step has answered before the screen is checked.
    await expect(
      sheet.getByText(
        'Your article is published. Tips are off until you set them up.'
      )
    ).toBeVisible()
    await noWallet('published')
    expect((await account()).articles[0]!.published).toBe(true)
    expect(walletCode).toEqual([])
    // The way to tips: one quiet button. The word "wallet" first appears
    // in the sheet it opens, with the testnet line, after this press.
    const setUp = sheet.getByRole('button', { name: 'Set up tips' })
    await expect(setUp).toBeVisible()
    expect((await setUp.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await press(page, setUp)
    const walletSheet = page.getByRole('dialog', {
      name: 'Your earnings wallet',
    })
    await expect(walletSheet).toContainText(
      'Quilltip runs on Stellar testnet. Tips have no cash value.'
    )
  })

  test('published sentence keeps the second occurrence and shares a verified line, even after reload', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'canShare', {
        configurable: true,
        value: () => true,
      })
      Object.defineProperty(navigator, 'share', {
        configurable: true,
        value: async (data: ShareData) => {
          document.documentElement.dataset.shared = JSON.stringify(data)
        },
      })
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (url: string) => {
            document.documentElement.dataset.copied = url
          },
        },
      })
    })
    await readyDraft(page, 'The rain stopped. It was quiet. The rain stopped.')
    const reader = page.getByRole('document', {
      name: 'Your article as a reader sees it',
    })
    await page.getByRole('button', { name: 'Read it' }).click()
    await reader.press('End')
    await expect(page.getByText(/Sentence 3 of 3/)).toHaveCount(1)
    await reader.press('Enter')
    await expect(page.getByText('Share line chosen')).toBeVisible()
    await page.waitForTimeout(450)
    await page.reload()
    await page.getByRole('button', { name: 'Read it' }).click()
    const mark = reader.locator('mark[data-state="share-line"]')
    await expect(mark).toHaveText('The rain stopped.')
    expect(
      await mark.evaluate((node) => node.nextSibling?.textContent ?? '')
    ).toBe('')
    await page.getByRole('button', { name: 'Edit' }).click()
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    await press(
      page,
      sheet.getByRole('button', { name: 'Publish', exact: true })
    )
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible()
    const calls = async () =>
      (await account()).calls.filter((c) => c.name === 'shares:create')
    expect(await calls()).toHaveLength(0)
    const line = sheet.getByRole('button', { name: 'Copy line link' })
    await control('/__null?name=shares:resolve&on=1')
    await press(page, line)
    await expect(sheet.getByText(/couldn’t link to this line/)).toBeVisible()
    const root = page.locator('html')
    expect(await root.getAttribute('data-copied')).toBeNull()
    await control('/__null?name=shares:resolve&on=0')
    await press(page, line)
    await expect(root).toHaveAttribute('data-copied', BASE + '/p/qtabcdeb')
    expect((await calls())[1]!.args).toMatchObject({
      text: 'The rain stopped.',
      contentVersion: 1,
      repeated: true,
      passage: { startOffset: 32, endOffset: 49 },
    })
    await press(page, sheet.getByRole('button', { name: 'Share the line' }))
    await expect(root).toHaveAttribute('data-shared', /qtabcdeb/)
    expect(JSON.parse((await root.getAttribute('data-shared'))!)).toMatchObject(
      { text: '“The rain stopped.”', url: BASE + '/p/qtabcdeb' }
    )
    await press(page, sheet.getByRole('button', { name: 'Copy article link' }))
    await expect(root).toHaveAttribute('data-copied', /\/the-shelf$/)
    expect(await calls()).toHaveLength(2)
    expect(
      (await account()).calls.filter((c) => c.name === 'write:publish')
    ).toHaveLength(1)
  })

  test('published sentence keeps an ambiguous edit from falling back after reload', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await readyDraft(page, 'The rain stopped. It was quiet. The rain stopped.')
    await page.getByRole('button', { name: 'Read it' }).click()
    const reading = page.getByRole('document', {
      name: 'Your article as a reader sees it',
    })
    await reading.press('End')
    await expect(page.getByText(/Sentence 3 of 3/)).toHaveCount(1)
    await reading.press('Enter')
    await expect(page.getByText('Share line chosen')).toBeVisible()
    await page.getByRole('button', { name: 'Edit' }).click()
    // Start at the first word. WebKit can leave a select-all range in
    // place after ArrowLeft and overwrite both occurrences.
    await body(page)
      .getByText('The rain stopped. It was quiet. The rain stopped.')
      .click({ position: { x: 1, y: 8 } })
    await page.keyboard.insertText('Once. ')
    await expect(body(page)).toHaveText(
      'Once. The rain stopped. It was quiet. The rain stopped.'
    )
    await expect(status(page)).toHaveText('Saved')
    await page.reload()
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    await expect(sheet.getByText(/Choose it again in Read it/)).toBeVisible()
    await press(
      page,
      sheet.getByRole('button', { name: 'Publish', exact: true })
    )
    await expect(
      sheet.getByRole('button', { name: 'Copy article link' })
    ).toBeVisible()
    await expect(
      sheet.getByRole('button', { name: 'Copy line link' })
    ).toHaveCount(0)
    expect(
      (await account()).calls.filter((c) => c.name === 'shares:create')
    ).toHaveLength(0)
  })

  test('published sentence keeps a changed edition from sharing the wrong words at the same offsets', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await page.addInitScript(() =>
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (url: string) => {
            document.documentElement.dataset.copied = url
          },
        },
      })
    )
    await readyDraft(page, 'The rain stopped. It was quiet. The rain stopped.')
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    await press(
      page,
      sheet.getByRole('button', { name: 'Publish', exact: true })
    )
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible()
    const [article] = (await account()).articles
    if (!article?.published) throw new Error('Publication failed')
    // Another tab has published a new edition. Its first sentence is identical.
    const newer = await fetch(`${BASE}/__seed?run=${encodeURIComponent(run)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...article, contentVersion: 2 }),
    })
    expect(newer.ok).toBe(true)
    await press(page, sheet.getByRole('button', { name: 'Copy line link' }))
    await expect(sheet.getByText(/couldn’t link to this line/)).toBeVisible()
    expect(await page.locator('html').getAttribute('data-copied')).toBeNull()
    await expect(
      sheet.getByRole('button', { name: 'Copy article link' })
    ).toBeVisible()
    expect(
      (await account()).calls.filter((c) => c.name === 'write:publish')
    ).toHaveLength(1)
  })

  test('published sentence keeps keyboard focus after a good copy and a lost connection', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async () => {} },
      })
    })
    await readyDraft(page, 'The rain stopped. It was quiet.')
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    await press(
      page,
      sheet.getByRole('button', { name: 'Publish', exact: true })
    )
    const copy = sheet.getByRole('button', { name: 'Copy line link' })
    await copy.focus()
    await copy.press('Enter')
    const done = sheet.getByRole('button', { name: 'Line link copied' })
    await expect(done).toBeFocused()
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'onLine', {
        configurable: true,
        value: false,
      })
      window.dispatchEvent(new Event('offline'))
    })
    await expect(sheet.getByText(/Check this line again/)).toHaveCount(0)
    await expect(copy).toBeFocused()
    await copy.press('Enter')
    await expect(sheet.getByText(/couldn’t link to this line/)).toBeVisible()
    await expect(copy).toBeFocused()
    expect(
      (await account()).calls.filter((c) => c.name === 'shares:create')
    ).toHaveLength(1)
  })

  test('published sentence keeps a manual copy and retry only while the edition is current', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async () => {
            throw new DOMException('Denied', 'NotAllowedError')
          },
        },
      })
      // The browser with neither clipboard permission nor legacy copy.
      document.execCommand = () => false
    })
    await readyDraft(page, 'The rain stopped. It was quiet. The rain stopped.')
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    await press(
      page,
      sheet.getByRole('button', { name: 'Publish', exact: true })
    )
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible()
    const copy = sheet.getByRole('button', { name: 'Copy line link' })
    await press(page, copy)
    const field = sheet.getByRole('textbox', { name: 'Copy this link' })
    await expect(field).toHaveValue(/qtabcdea/)
    const [article] = (await account()).articles
    if (!article?.published) throw new Error('Publication failed')
    const newer = await fetch(`${BASE}/__seed?run=${encodeURIComponent(run)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...article, contentVersion: 2 }),
    })
    expect(newer.ok).toBe(true)
    await expect(sheet.getByText(/Check this line again/)).toBeVisible()
    await expect(copy).toBeFocused()
    await expect(field).toHaveCount(0)
    await press(page, copy)
    await expect(sheet.getByText(/couldn’t link to this line/)).toBeVisible()
    await expect(field).toHaveCount(0)
    // The writer reaches a newer edition than the one the sheet displayed.
    await press(page, sheet.getByRole('button', { name: 'Go to your article' }))
    const live = page.getByRole('region', { name: 'It’s live' })
    await expect(live).toBeVisible()
    await expect(live.getByLabel('The line card')).toHaveCount(0)
    await expect(
      live.getByRole('button', { name: 'Copy line link' })
    ).toHaveCount(0)
  })

  test('published sentence retries a delayed share in the next gesture without a second request', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await page.addInitScript(() => {
      let first = true
      Object.defineProperty(navigator, 'canShare', {
        configurable: true,
        value: () => true,
      })
      Object.defineProperty(navigator, 'share', {
        configurable: true,
        value: async (data: ShareData) => {
          if (first) {
            first = false
            throw new DOMException('Gesture expired', 'NotAllowedError')
          }
          document.documentElement.dataset.shared = JSON.stringify(data)
        },
      })
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async () => {
            throw new DOMException('Gesture expired', 'NotAllowedError')
          },
        },
      })
    })
    await readyDraft(page)
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    await press(
      page,
      sheet.getByRole('button', { name: 'Publish', exact: true })
    )
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible()
    await control('/__delay?name=shares:resolve&ms=1600')
    const share = sheet.getByRole('button', { name: 'Share the line' })
    await press(page, share)
    await expect(sheet.getByText(/Your line link is ready/)).toBeVisible()
    await press(page, share)
    await expect(page.locator('html')).toHaveAttribute(
      'data-shared',
      /qtabcdea/
    )
    expect(
      (await account()).calls.filter((c) => c.name === 'shares:create')
    ).toHaveLength(1)
  })

  test('a first article asks for a name and a link, then goes live with separate line and article links', async ({
    browserName,
    context,
    page,
  }) => {
    // WebKit lets a press write to the clipboard and knows no such grant.
    if (browserName === 'chromium')
      await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await signIn(context, 'u3')
    await readyDraft(page)
    await page.getByRole('button', { name: 'Read it' }).click()
    await page
      .getByRole('document', { name: 'Your article as a reader sees it' })
      .getByText('Oak, put up')
      .click()
    await page.getByRole('button', { name: 'Edit' }).click()
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    await expect(
      sheet.getByText('Your first article. Readers will see this name')
    ).toBeVisible()
    await expect(sheet.getByLabel('The line card')).toContainText(
      'Oak, put up by someone who meant it.'
    )
    await sheet.getByLabel('Name').fill('Noor Haddad')
    // The link follows the name until the writer types one, with the same
    // check; nothing is taken before Publish.
    await expect(sheet.getByLabel('Your link')).toHaveValue('noor_haddad')
    await expect(sheet.getByText('That link is free.')).toBeVisible()
    expect(
      (await account()).calls.some((c) => c.name === 'handles:changeHandle')
    ).toBe(false)
    await sheet.getByLabel('Your link').fill('noor_writes')
    await sheet.getByLabel('Name').fill('Noor A. Haddad')
    await expect(sheet.getByLabel('Your link')).toHaveValue('noor_writes')
    await expect(sheet.getByText('That link is free.')).toBeVisible()
    // Enter in a field never publishes: only the button does.
    await sheet.getByLabel('Your link').press('Enter')
    await sheet.getByLabel('Name').press('Enter')
    await page.waitForTimeout(500)
    expect((await account()).articles[0]!.published).toBe(false)
    expect(
      (await account()).calls.some((c) => c.name === 'write:publish')
    ).toBe(false)
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible()
    // The article's address, the line card, Share the line (where the
    // browser has a share sheet) and two links, the tips, and last the way
    // to the article.
    await expect(
      sheet.getByText(`${new URL(BASE).host}/noor_writes/the-shelf`)
    ).toBeVisible()
    await expect(sheet.getByLabel('The line card')).toContainText(
      'Oak, put up by someone who meant it.'
    )
    const order = await sheet
      .getByRole('button')
      .evaluateAll((buttons) =>
        buttons.map((b) => (b.textContent ?? '').trim()).filter(Boolean)
      )
    const shares = await page.evaluate(() => typeof navigator.share)
    expect(order.includes('Share the line')).toBe(shares === 'function')
    if (shares === 'function')
      expect(order.indexOf('Share the line')).toBeLessThan(
        order.indexOf('Copy line link')
      )
    expect(order.indexOf('Copy line link')).toBeLessThan(
      order.indexOf('Turn on tips')
    )
    expect(order.at(-1)).toBe('Go to your article')
    expect(order.indexOf('Copy article link')).toBeGreaterThan(
      order.indexOf('Copy line link')
    )
    await press(page, sheet.getByRole('button', { name: 'Copy article link' }))
    await expect(
      sheet.getByRole('button', { name: 'Article link copied', exact: true })
    ).toBeVisible()
    expect(
      (await account()).calls.filter((c) => c.name === 'shares:create')
    ).toHaveLength(0)
    await press(page, sheet.getByRole('button', { name: 'Go to your article' }))
    await expect(page).toHaveURL(/\/noor_writes\/the-shelf$/)
    await expect(page.getByText('It’s live')).toBeVisible()
    // The article's own card and Copy link (the closing sheet has both).
    const live = page.getByRole('region', { name: 'It’s live' })
    const card = live.getByLabel('The line card')
    await expect(card).toContainText('Oak, put up by someone who meant it.')
    // Off the site, the writer's link names the host the page is on: the
    // site's address would lead to another deployment.
    await expect(card).toContainText(`${new URL(BASE).host}/noor_writes`)
    await expect(card).not.toContainText('quilltip.me')
    await press(page, live.getByRole('button', { name: 'Copy line link' }))
    await expect(
      page
        .getByRole('button', { name: 'Line link copied', exact: true })
        .or(live.getByLabel('Copy this link'))
    ).toBeVisible()
    const requests = (await account()).calls.filter(
      (c) => c.name === 'shares:create'
    )
    expect(requests).toHaveLength(1)
    expect(requests[0]!.args).toMatchObject({
      passage: { startOffset: 21, endOffset: 57 },
    })
    await page.keyboard.press('Escape')
    await expect(page.getByText('It’s live')).toHaveCount(0)
    await page.reload()
    // The article first: before it is drawn there is no card either.
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.getByText('It’s live')).toHaveCount(0)
    const { articles, users } = (await account()) as unknown as {
      articles: Article[]
      users: { _id: string; name: string; username: string }[]
    }
    expect(articles[0]!.published).toBe(true)
    // The name as typed last; the link as the writer typed it.
    expect(users.find((u) => u._id === 'u3')).toMatchObject({
      name: 'Noor A. Haddad',
      username: 'noor_writes',
    })
  })

  for (const remove of [false, true])
    test(`a draft from the earlier editor: its cover and its tags are shown, and ${remove ? 'removed' : 'kept'}`, async ({
      context,
      page,
    }) => {
      await signIn(context, 'u1')
      const seeded = await fetch(
        `${BASE}/__seed?run=${encodeURIComponent(run)}`,
        {
          method: 'POST',
          body: JSON.stringify({
            title: 'The shelf',
            authorId: 'u1',
            authorUsername: 'kim',
            coverImage: '/images/shelf.png',
            tags: ['Wood'],
            content: {
              type: 'doc',
              content: [
                {
                  type: 'paragraph',
                  content: [
                    { type: 'text', text: 'It was a good shelf. Oak.' },
                  ],
                },
              ],
            },
          }),
        }
      )
      const { id } = (await seeded.json()) as { id: string }
      await page.goto(`/write/${id}`)
      await expect(body(page)).toContainText('It was a good shelf.')
      await page.getByRole('button', { name: 'Publish' }).click()
      const sheet = page.getByRole('dialog', { name: 'Publish' })
      const cover = sheet.locator('.qt-write-publish__cover')
      await expect(cover).toContainText('Cover image')
      await expect(cover.locator('img')).toHaveAttribute(
        'src',
        '/images/shelf.png'
      )
      const tags = sheet.locator('.qt-write-publish__tags')
      await expect(tags).toContainText('Tags')
      await expect(tags).toContainText('Wood')
      if (remove) {
        await press(
          page,
          cover.getByRole('button', { name: 'Remove cover image' })
        )
        await expect(cover).toHaveCount(0)
        await press(page, tags.getByRole('button', { name: 'Remove tags' }))
        await expect(tags).toHaveCount(0)
      }
      await press(page, sheet.getByRole('button', { name: 'Publish' }))
      await expect(sheet.getByText('Published', { exact: true })).toBeVisible()
      const published = (await account()).articles.find((a) => a._id === id) as
        | (Article & { coverImage?: string; tags?: string[] })
        | undefined
      expect(published?.tags).toEqual(remove ? [] : ['Wood'])
      expect(published?.coverImage).toBe(
        remove ? undefined : '/images/shelf.png'
      )
    })

  test('many tags: the first six, the rest behind a count the writer opens, and only tags shown are published', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    const many = Array.from({ length: 40 }, (_, i) => `Tag number ${i + 1}`)
    // A blank tag is not a tag: not shown, not published.
    const stored = [...many.slice(0, 3), '  ', ...many.slice(3)]
    const seeded = await fetch(
      `${BASE}/__seed?run=${encodeURIComponent(run)}`,
      {
        method: 'POST',
        body: JSON.stringify({
          title: 'The shelf',
          authorId: 'u1',
          authorUsername: 'kim',
          tags: stored,
          content: {
            type: 'doc',
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: 'It was a good shelf. Oak.' }],
              },
            ],
          },
        }),
      }
    )
    const { id } = (await seeded.json()) as { id: string }
    await page.goto(`/write/${id}`)
    await expect(body(page)).toContainText('It was a good shelf.')
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    const list = sheet.locator('.qt-write-publish__tags-list')
    await expect(list).toBeVisible()
    await expect(list).toHaveText(`${many.slice(0, 6).join(', ')} and 34 more`)
    await press(page, sheet.getByRole('button', { name: 'Show all 40 tags' }))
    // Every tag, whole: nothing is cut off.
    await expect(list).toHaveText(many.join(', '))
    expect(
      await list.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)
    ).toBe(true)
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible()
    const published = (await account()).articles.find((a) => a._id === id) as
      | (Article & { tags?: string[] })
      | undefined
    expect(published?.tags).toEqual(many)
  })

  test('a cover the article page would not draw: no picture, the line says so, no Publish until it is removed', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    const seeded = await fetch(
      `${BASE}/__seed?run=${encodeURIComponent(run)}`,
      {
        method: 'POST',
        body: JSON.stringify({
          title: 'The shelf',
          authorId: 'u1',
          authorUsername: 'kim',
          coverImage: 'https://elsewhere.example/cover.png',
          content: {
            type: 'doc',
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: 'It was a good shelf. Oak.' }],
              },
            ],
          },
        }),
      }
    )
    const { id } = (await seeded.json()) as { id: string }
    await page.goto(`/write/${id}`)
    await expect(body(page)).toContainText('It was a good shelf.')
    await page.getByRole('button', { name: 'Publish' }).click()
    const cover = page
      .getByRole('dialog', { name: 'Publish' })
      .locator('.qt-write-publish__cover')
    await expect(cover).toContainText('Cover image')
    await expect(cover).toContainText('This image cannot be shown on Quilltip.')
    await expect(cover.locator('img')).toHaveCount(0)
    await expect(
      cover.getByRole('button', { name: 'Remove cover image' })
    ).toBeVisible()
    // A cover that cannot be shown is never published: said, no button.
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    await expect(
      sheet.getByText(
        'The cover image cannot be shown on Quilltip. Remove it, then publish.'
      )
    ).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Publish' })).toHaveCount(0)
    await press(page, cover.getByRole('button', { name: 'Remove cover image' }))
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible()
    const published = (await account()).articles.find((a) => a._id === id) as
      | (Article & { coverImage?: string })
      | undefined
    expect(published?.published).toBe(true)
    expect(published?.coverImage).toBeUndefined()
  })

  test('a draft whose time moved without an edit (a mint, a tip) still publishes: never “changed” for a change the writer did not make', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await startDraft(page)
    await title(page).fill('The shelf')
    await typeInBody(page, 'It was a good shelf. Oak.')
    await expect(status(page)).toHaveText('Saved')
    const id = (await account()).articles[0]!._id
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    await expect(
      sheet.getByText('Off until you turn them on, right after publishing')
    ).toBeVisible()
    // The account's time moves just before the press, and the editor hears
    // the account's copy late, so the first ask is refused as changed.
    await control('/__delay?name=articles:getArticleById&ms=1500')
    await control(`/__touch?id=${id}`)
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible()
    const [article] = (await account()).articles
    expect(article!.published).toBe(true)
    expect(words(article!.content)).toBe('It was a good shelf. Oak.')
    await expect(sheet.getByText(/changed somewhere else/)).toHaveCount(0)
    // Asked twice: refused at the old time, published at the account's.
    expect(
      (await account()).calls.filter((c) => c.name === 'write:publish')
    ).toHaveLength(2)
  })

  test('the link’s answer arrives as the writer reaches for Publish: nothing under it moves, and the press lands', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u3')
    await readyDraft(page)
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    await sheet.getByLabel('Name').fill('Noor Haddad')
    const publish = sheet.getByRole('button', { name: 'Publish' })
    await sheet.getByLabel('Your link').fill('noor_writes')
    await expect(sheet.getByText('That link is free.')).toBeVisible()
    const before = await settledBox(publish)
    // A link already taken: its answer comes from the account a moment
    // after typing, in the hint's place.
    await control('/__delay?name=handles:checkHandle&ms=600')
    await sheet.getByLabel('Your link').fill('kim')
    await expect(sheet.getByText('Checking…')).toBeVisible()
    expect(await publish.boundingBox()).toEqual(before)
    await expect(
      sheet.locator('.qt-field__error', {
        hasText: 'That link is taken. Try another.',
      })
    ).toBeVisible()
    expect(await publish.boundingBox()).toEqual(before)
    // The press reaches the button it was aimed at.
    await page.evaluate(() => {
      const w = window as unknown as { __publishPresses: number }
      w.__publishPresses = 0
      const button = [...document.querySelectorAll('dialog button')].find(
        (b) => b.textContent?.trim() === 'Publish'
      )
      button?.addEventListener('click', () => (w.__publishPresses += 1))
    })
    await settle(page)
    await page.mouse.click(
      before!.x + before!.width / 2,
      before!.y + before!.height / 2
    )
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { __publishPresses: number }).__publishPresses
      )
    ).toBe(1)
    // A taken link: Publish is not pressable, and says why under it.
    await expect(publish).toHaveAttribute('aria-disabled', 'true')
    await expect(publish).toHaveAccessibleDescription(
      'That link is taken. Try another.'
    )
    expect((await account()).articles[0]!.published).toBe(false)
    expect(
      (await account()).calls.some((c) => c.name === 'write:publish')
    ).toBe(false)
    // A free link again: pressable once checked.
    await control('/__delay?name=handles:checkHandle&ms=0')
    await sheet.getByLabel('Your link').fill('noor_writes')
    await expect(publish).not.toHaveAttribute('aria-disabled', 'true')
  })

  test('an existing writer is never asked for a name or a link', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await readyDraft(page)
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    await expect(sheet.getByLabel('The line card')).toContainText(
      'It was a good shelf.'
    )
    await expect(sheet.getByLabel('Name')).toHaveCount(0)
    await expect(sheet.getByLabel('Your link')).toHaveCount(0)
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    await press(page, sheet.getByRole('button', { name: 'Go to your article' }))
    await expect(page).toHaveURL(/\/kim\/the-shelf$/)
    const { users } = (await account()) as unknown as {
      users: { _id: string; username: string }[]
    }
    expect(users.find((u) => u._id === 'u1')!.username).toBe('kim')
  })

  test('a double tap on Publish publishes once, and its second tap presses nothing; a tap once the sheet settles works', async ({
    context,
    page,
  }) => {
    await page.clock.install()
    await signIn(context, 'u1')
    await readyDraft(page)
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    const publish = sheet.getByRole('button', { name: 'Publish' })
    await expect(publish).toBeVisible()
    await page.waitForTimeout(500)
    await countPresses(page)
    const at = await centre(publish)
    // The page's clock stands still between the presses but for 150 ms: a
    // double tap, however long the browser takes to make the second one.
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
    await page.mouse.click(at.x, at.y)
    await changed(
      page,
      `document.querySelector('dialog[open] .qt-write-live__title') !== null`
    )
    await page.clock.runFor(150)
    await page.mouse.click(at.x, at.y)
    await page.clock.resume()
    await page.waitForTimeout(600)
    expect(await presses(page)).toBe(1)
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible()
    await expect(
      page.getByRole('dialog', { name: 'Choose your wallet' })
    ).toHaveCount(0)
    const { calls } = await account()
    expect(calls.filter((c) => c.name === 'write:publish')).toHaveLength(1)
    expect(
      calls.some((c) => c.name === 'chain/articles:prepareRegistration')
    ).toBe(false)
    await press(page, sheet.getByRole('button', { name: 'Turn on tips' }))
    await expect(
      page.getByRole('dialog', { name: 'Choose your wallet' })
    ).toBeVisible()
  })

  // Two buttons come with the answer to a slow publish, by themselves. The
  // sheet's guard against a double tap holds neither by then. Turn on tips
  // asks a wallet, so it takes no tap in its first 400 ms, however long the
  // wait was: a tap that lands with it was on its way before anyone could
  // read it. Go to your article asks for nothing, so it is never held.
  test('after a slow publish, a tap on Turn on tips as soon as it shows asks no wallet; a tap once 400 ms have passed opens the wallets', async ({
    context,
    page,
  }) => {
    await page.clock.install()
    await signIn(context, 'u1')
    await readyDraft(page)
    await control('/__hold?name=write:publish&on=1')
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    const publish = sheet.getByRole('button', { name: 'Publish' })
    const wallets = page.getByRole('dialog', { name: 'Choose your wallet' })
    await expect(publish).toBeVisible()
    await page.waitForTimeout(500)
    await countPresses(page)
    const at = await centre(publish)
    // From here the page's clock moves only when told: the tap lands at its
    // time, however busy the machine is.
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
    await page.mouse.click(at.x, at.y)
    // The account answers the publish 900 ms after the press.
    await page.clock.runFor(900)
    await control('/__hold?name=write:publish&on=0')
    // The step is whole: the button, and the address its request would name.
    const turnOn = sheet.getByRole('button', { name: 'Turn on tips' })
    const address = sheet.getByText(/^They go to your receiving address /)
    await expect(async () => {
      await page.clock.runFor(16)
      await expect(address).toBeVisible({ timeout: 100 })
      await expect(turnOn).toBeVisible({ timeout: 100 })
    }).toPass({ timeout: 10_000 })
    await page.clock.runFor(150)
    const there = await centre(turnOn)
    await watchTouches(page, 'Turn on tips')
    await page.mouse.click(there.x, there.y)
    // Past the 400 ms, and time for a request to reach the account.
    await page.clock.runFor(300)
    await page.waitForTimeout(600)
    // The finger was on the button, and its press never reached the page.
    expect(
      await page.evaluate(() =>
        (window as unknown as { __touches: Touch[] }).__touches.map((t) => t.on)
      )
    ).toEqual(['Turn on tips'])
    expect(await presses(page)).toBe(1)
    await expect(wallets).toHaveCount(0)
    expect(
      (await account()).calls.some(
        (c) => c.name === 'chain/articles:prepareRegistration'
      )
    ).toBe(false)
    // The same tap again, now that the button can have been read.
    await page.mouse.click(there.x, there.y)
    await page.clock.resume()
    await expect(wallets).toBeVisible()
    expect(await presses(page)).toBe(2)
  })

  test('after a slow publish, a tap on Go to your article as soon as it shows works', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await readyDraft(page)
    // The account answers the publish 900 ms after the press.
    await control('/__delay?name=write:publish&ms=900')
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    const publish = sheet.getByRole('button', { name: 'Publish' })
    await expect(publish).toBeVisible()
    await page.waitForTimeout(500)
    await countPresses(page)
    const at = await centre(publish)
    await page.mouse.click(at.x, at.y)
    await changed(
      page,
      `document.querySelector('dialog[open] .qt-write-live__title') !== null`
    )
    // A tap aimed at what the publish brought, as soon as a person can
    // make it: no part of a double tap, so it is never held.
    await page.waitForTimeout(150)
    const there = await centre(
      sheet.getByRole('button', { name: 'Go to your article' })
    )
    await page.mouse.click(there.x, there.y)
    await expect(page).toHaveURL(/\/kim\/the-shelf$/)
    expect(await presses(page)).toBe(2)
  })

  test('a double tap on Close closes the sheet once, and its second tap never reaches the editor; a tap 500 ms on works', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await readyDraft(page)
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    await expect(sheet.getByRole('button', { name: 'Publish' })).toBeVisible()
    await page.waitForTimeout(500)
    await countPresses(page)
    const at = await centre(sheet.getByRole('button', { name: 'Close' }))
    const closing = await watchFor(page, 'dialog[data-closing]')
    await page.mouse.click(at.x, at.y)
    await closing()
    await page.mouse.click(at.x, at.y)
    await expect(sheet).toHaveCount(0)
    await page.waitForTimeout(500)
    expect(await presses(page)).toBe(1)
    expect(
      (await account()).calls.some((c) => c.name === 'write:publish')
    ).toBe(false)
    await page.getByRole('button', { name: 'Publish' }).click()
    await expect(sheet.getByRole('button', { name: 'Publish' })).toBeVisible()
  })

  test('the place changes under Publish: the sheet closes, a tap right then is held; 500 ms on, taps work', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await readyDraft(page)
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    await expect(sheet.getByLabel('The line card')).toBeVisible()
    await settle(page)
    await countPresses(page)
    const closing = await watchFor(page, 'dialog[data-closing]')
    await moveTo(page, '/write')
    await closing()
    await page.mouse.click(195, 420)
    await expect(sheet).toHaveCount(0)
    expect(await presses(page)).toBe(0)
    await page.waitForTimeout(500)
    await page.mouse.click(195, 420)
    expect(await presses(page)).toBe(1)
  })

  test('the route changes while Publish is saving the writer’s name: the sheet closes and nothing is published', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u3')
    await readyDraft(page)
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    await sheet.getByLabel('Name').fill('Noor Haddad')
    await sheet.getByLabel('Your link').fill('noor_writes')
    await expect(sheet.getByText('That link is free.')).toBeVisible()
    await control('/__delay?name=users:updateProfile&ms=3000')
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    await moveTo(page, '/write')
    await expect(page.getByRole('dialog', { name: 'Publish' })).toHaveCount(0)
    await page.waitForTimeout(5_000)
    await control('/__delay?name=users:updateProfile&ms=0')
    const { articles, calls } = await account()
    expect(calls.some((c) => c.name === 'write:publish')).toBe(false)
    expect(articles.every((a) => !a.published)).toBe(true)
  })

  test('publishing sends the saved revision and leaves the permanent copy off by default', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await control('/__permanent?on=1')
    await readyDraft(page)
    const saved = (await account()).articles[0] as unknown as Article & {
      updatedAt: number
    }
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    await expect(
      sheet.getByRole('switch', { name: 'Keep a permanent copy' })
    ).toHaveAttribute('aria-checked', 'false')
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible()
    const { articles, calls } = await account()
    const publish = calls.find((c) => c.name === 'write:publish')!
    expect(publish.args).toMatchObject({
      baseUpdatedAt: saved.updatedAt,
      permanentCopy: false,
    })
    expect(articles[0]).toMatchObject({ published: true })
    expect(articles[0]).not.toHaveProperty('arweaveStatus')
  })

  test('permanent copy is a choice for eligible editions and updates in Article details', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await control('/__permanent?on=1')
    await readyDraft(page)
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    const choice = sheet.getByRole('switch', { name: 'Keep a permanent copy' })
    await expect(choice).toHaveAccessibleDescription(
      'The copy is public, and nobody can remove it.'
    )
    await choice.focus()
    await choice.press('Space')
    await expect(choice).toHaveAttribute('aria-checked', 'true')
    // A press can select the option, but only Publish commits it.
    expect(
      (await account()).calls.some((call) => call.name === 'write:publish')
    ).toBe(false)
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    await expect(
      sheet.getByText('Your permanent copy is being stored.')
    ).toBeVisible()
    const { articles, calls } = await account()
    expect(
      calls.find((call) => call.name === 'write:publish')?.args
    ).toMatchObject({
      permanentCopy: true,
    })
    const article = articles[0]!
    expect(article.arweaveStatus).toBe('pending')

    await page.goto('/write')
    await page.getByRole('button', { name: 'Details for The shelf' }).click()
    const details = page.getByRole('dialog', { name: 'Article details' })
    const status = details
      .getByRole('status')
      .filter({ hasText: 'permanent copy' })
    await expect(status).toHaveText('Your permanent copy is being stored.')
    await control(`/__permanent-status?id=${article._id}&status=uploaded`)
    await expect(status).toHaveText('Your permanent copy is being stored.')
    // Quilltip has not read the copy back: the row says what it did, and the
    // writer can open the copy. Nothing is loaded from Arweave by itself.
    const asked: string[] = []
    page.on('request', (r) => {
      if (new URL(r.url()).hostname.endsWith('arweave.net')) asked.push(r.url())
    })
    const link = details.getByRole('link', { name: 'Open the copy on Arweave' })
    await expect(link).toHaveCount(0)
    await control(`/__permanent-status?id=${article._id}&status=verified`)
    await expect(status).toHaveText('We sent your permanent copy to Arweave.')
    await expect(link).toHaveCount(0)
    const tx = 'aB3_-'.repeat(8) + 'xyz'
    const copy = (hash: string) =>
      control(
        `/__permanent-status?id=${article._id}&status=verified&tx=${tx}&hash=${hash}`
      )
    await copy('ab'.repeat(32))
    await expect(link).toHaveAttribute('href', `https://arweave.net/${tx}`)
    await expect(link).toHaveAttribute('target', '_blank')
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    await expect(status).toHaveText('We sent your permanent copy to Arweave.')
    await copy('cd'.repeat(32))
    await expect(status).toHaveText(
      'We sent your permanent copy to Arweave. It may differ from your article as it is now.'
    )
    await expect(link).toBeVisible()
    expect(asked).toEqual([])
    await expect(
      details.getByRole('link', { name: 'Read more' })
    ).toHaveAttribute('href', /\/kim\//)
    await details.getByRole('button', { name: 'Close' }).click()
    await expect(
      page.getByRole('button', { name: 'Details for The shelf' })
    ).toBeFocused()
    await control(`/__permanent-status?id=${article._id}&status=failed`)
    await page
      .getByRole('button', { name: 'Details for The shelf' })
      .press('Enter')
    await expect(status).toHaveText('We couldn’t confirm your permanent copy.')
  })

  test('a disabled or unreadable storage gate never offers a permanent copy', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await readyDraft(page)
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    const choice = sheet.getByRole('switch', { name: 'Keep a permanent copy' })
    await expect(sheet.getByRole('button', { name: 'Publish' })).toBeVisible()
    await expect(choice).toHaveCount(0)
    await control('/__permanent?on=1')
    await expect(choice).toBeVisible()
    await choice.press('Space')
    await expect(choice).toHaveAttribute('aria-checked', 'true')
    await control('/__fail?name=permanentStorage:isEnabled&on=1')
    await expect(choice).toHaveCount(0)
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible()
    const { articles, calls } = await account()
    expect(
      calls.find((call) => call.name === 'write:publish')?.args
    ).toMatchObject({
      permanentCopy: false,
    })
    expect(articles[0]).not.toHaveProperty('arweaveStatus')
  })

  const unknownHolder =
    'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4'
  const namedHolder = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'

  const ownHolder = WRITER.publicKey()

  type CollectibleSeed = {
    title?: string
    /** What `nftAutoMintStore.deskStatus` answers. */
    progress?: DeskStatus
    /** What `nftsV2.getMintProgress` answers, if not what `holder` makes it. */
    indexed?: MintProgress
    /** Who holds it. An address of null: the record names nobody. */
    holder?: {
      address: string | null
      name?: string
      /** The address of the profile with that name, if another. */
      profile?: string
    }
  }

  /** The writer's published article, with its collectible where it is. */
  async function putCollectible(
    {
      title = 'The shelf',
      progress = desk.off(),
      holder,
      indexed = holder
        ? index.minted(holder.address)
        : index.notMinted(progress.coreTotal ?? '0'),
    }: CollectibleSeed,
    id?: string
  ) {
    const response = await fetch(
      `${BASE}/__seed?run=${encodeURIComponent(run)}`,
      {
        method: 'POST',
        body: JSON.stringify({
          _id: id,
          title,
          authorId: 'u1',
          authorUsername: 'kim',
          slug: 'the-shelf',
          published: true,
          publishedAt: Date.now(),
          content: { type: 'doc', content: [] },
          mintProgress: indexed,
          nftRecord: holder
            ? record.minted(
                holder.profile ?? holder.address,
                holder.name ?? null
              )
            : record.notMinted(),
          deskStatus: progress,
        }),
      }
    )
    expect(response.ok, await response.clone().text()).toBe(true)
    return ((await response.json()) as { id: string }).id
  }

  test('a recorded collectible holder with your verified address says Held by you', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await page.setViewportSize({ width: 375, height: 812 })
    const ownAddress = WRITER.publicKey()
    const id = await putCollectible({})
    const reads: unknown[] = []
    page.on('request', (request) => {
      if (!request.url().endsWith('/api/call')) return
      const call = request.postDataJSON() as { name: string; args: unknown }
      if (call.name === 'nftsV2:getMintProgress') reads.push(call.args)
    })
    await page.goto('/write')
    const detailsButton = page.getByRole('button', {
      name: 'Details for The shelf',
    })
    await expect(detailsButton).toBeVisible()
    expect(reads).toEqual([])
    await detailsButton.click()
    const details = page.getByRole('dialog', { name: 'Article details' })
    await expect(
      details.getByText('No collectible yet.', { exact: true })
    ).toBeVisible()
    expect(reads[0]).toEqual({ articleId: id })
    await putCollectible({ holder: { address: ownAddress } }, id)
    const holder = details.getByText('Held by you', { exact: true })
    await expect(holder).toBeVisible()
    await expect(holder).toHaveAttribute('title', ownAddress)
    await expect(holder).toHaveCSS('user-select', 'text')
    await expect(
      details.getByText('on Stellar testnet', { exact: true })
    ).toBeVisible()
    await expect(details.getByText(ownAddress, { exact: true })).toHaveCount(0)
    await expect(
      details.getByRole('button', { name: /mint|transfer|copy/i })
    ).toHaveCount(0)
  })

  test('another recorded collectible holder uses the verified profile or exact address ends', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await page.setViewportSize({ width: 320, height: 812 })
    const id = await putCollectible({
      holder: { address: namedHolder, name: 'Ama Mensah' },
    })
    await page.goto('/write')
    await page.getByRole('button', { name: 'Details for The shelf' }).click()
    const details = page.getByRole('dialog', { name: 'Article details' })
    const named = details.getByText('Held by Ama Mensah', { exact: true })
    await expect(named).toHaveAttribute('title', namedHolder)
    // The former holder's profile must never name the new address.
    await putCollectible(
      {
        holder: {
          address: unknownHolder,
          name: 'Ama Mensah',
          profile: namedHolder,
        },
      },
      id
    )
    const shortened = details.getByText('Held by CAAA…BSC4', { exact: true })
    await expect(shortened).toBeVisible()
    await expect(shortened).toHaveAttribute('title', unknownHolder)
    await expect(details.getByText('Held by you', { exact: true })).toHaveCount(
      0
    )
    await expect(named).toHaveCount(0)
    await expect(details.getByText(unknownHolder, { exact: true })).toHaveCount(
      0
    )
    const overflow = await horizontalOverflow(page)
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.width)
    expect(overflow.offenders).toEqual([])
    await putCollectible({ holder: { address: null } }, id)
    await expect(details.getByText('Created', { exact: true })).toBeVisible()
  })

  const DESK_STATUS = 'nftAutoMintStore:deskStatus'
  const MINT_PROGRESS = 'nftsV2:getMintProgress'
  const holdRead = (name: string, on: boolean) =>
    control(`/__hold?name=${name}&on=${on ? 1 : 0}`)

  // As long as a name may be.
  const LONG_NAME = 'Wolfeschlegelsteinhausenbergerdorff von Hohenstauf'

  /** The open sheet, and the collectible's row in it. */
  async function openCollectible(page: Page, title = 'The shelf') {
    await page.goto('/write')
    await page.getByRole('button', { name: `Details for ${title}` }).click()
    const details = page.getByRole('dialog', { name: 'Article details' })
    const note = details
      .locator('.qt-write-publish__row')
      .filter({ hasText: 'Collectible' })
      .locator('.qt-write-publish__note')
      .filter({ visible: true })
    return { details, note }
  }

  /** The sheet's height, and that of its content. */
  const sheetSize = (details: Locator) =>
    details.locator('.qt-modal__panel').evaluate((panel) => {
      const body = panel.querySelector('.qt-modal__body')!
      return {
        height: Math.round(panel.getBoundingClientRect().height * 10) / 10,
        content: body.scrollHeight,
        scrolls: body.scrollHeight > body.clientHeight,
      }
    })

  /** Each height the sheet takes from here on, between the checks too. */
  const watchHeight = (details: Locator) =>
    details.locator('.qt-modal__panel').evaluateHandle((panel) => {
      const seen: number[] = []
      new ResizeObserver(() => {
        const height =
          Math.round(panel.getBoundingClientRect().height * 10) / 10
        if (height !== seen.at(-1)) seen.push(height)
      }).observe(panel)
      return seen
    })

  /** The row's words, line by line. */
  const collectibleStates: readonly [string, CollectibleSeed, string[]][] = [
    ['off', { progress: desk.off() }, ['No collectible yet.']],
    [
      'counting without totals',
      { progress: desk.countingUnknown() },
      ['No collectible yet.', 'It creates itself when tips reach its goal.'],
    ],
    [
      'counting from zero',
      { progress: desk.countingDirect('0') },
      ['No collectible yet.', 'It creates itself when tips reach its goal.'],
    ],
    [
      'counting under 1%',
      { progress: desk.countingDirect('1') },
      ['Less than 1% of the tips it needs', 'It creates itself at 100%.'],
    ],
    [
      'counting',
      { progress: desk.counting('429999999') },
      ['42% of the tips it needs', 'It creates itself at 100%.'],
    ],
    [
      'one unit short',
      { progress: desk.counting('999999999') },
      ['99% of the tips it needs', 'It creates itself at 100%.'],
    ],
    [
      'at the threshold',
      { progress: desk.counting(GOAL) },
      ['100% of the tips it needs', 'It will be created soon.'],
    ],
    [
      'creating',
      { progress: desk.creating() },
      [
        'It is being created on Stellar testnet.',
        'There is nothing for you to do.',
      ],
    ],
    [
      'held',
      { progress: desk.held() },
      ['Waiting on a check.', 'Your tips are not affected.'],
    ],
    [
      'created, no holder named',
      { progress: desk.created(), holder: { address: null } },
      ['Created', 'on Stellar testnet'],
    ],
    [
      'created, yours',
      { progress: desk.created(), holder: { address: ownHolder } },
      ['Held by you', 'on Stellar testnet'],
    ],
    [
      'created, a named reader',
      {
        progress: desk.created(),
        holder: { address: namedHolder, name: 'Ama Mensah' },
      },
      ['Held by Ama Mensah', 'on Stellar testnet'],
    ],
    [
      'created, an address',
      { progress: desk.created(), holder: { address: unknownHolder } },
      ['Held by CAAA…BSC4', 'on Stellar testnet'],
    ],
    [
      'created, the longest name',
      {
        progress: desk.created(),
        holder: { address: namedHolder, name: LONG_NAME },
      },
      [`Held by ${LONG_NAME}`, 'on Stellar testnet'],
    ],
  ]

  for (const [text, wide, width] of ['100%', '200%'].flatMap((text) =>
    [false, true].flatMap((wide) =>
      [320, 360].map((width) => [text, wide, width] as const)
    )
  ))
    test(`the collectible says where it is, and no state moves the sheet, at ${text} text${wide ? ' in a wide font' : ''}, ${width} px wide`, async ({
      context,
      page,
    }) => {
      await signIn(context, 'u1')
      await page.setViewportSize({ width, height: 568 })
      await holdRead(DESK_STATUS, true)
      await holdRead(MINT_PROGRESS, true)
      const id = await putCollectible({})
      const { details, note } = await openCollectible(page)
      if (wide) await useWideType(page)
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = size
      }, text)
      // Nothing known yet: the room, and not a word that could be wrong.
      await expect(note).toBeVisible()
      await expect(note).toHaveText('')
      const size = await sheetSize(details)
      if (text === '100%') expect(size.scrolls).toBe(false)
      const heights = await watchHeight(details)
      await holdRead(DESK_STATUS, false)
      await holdRead(MINT_PROGRESS, false)
      for (const [state, seed, lines] of collectibleStates) {
        await putCollectible(seed, id)
        await expect(note.locator('p'), state).toHaveText(lines)
        expect(await sheetSize(details), state).toEqual(size)
        // Every line inside the sheet, and only the holder's cut short.
        expect(
          await note.evaluate((row) => {
            const sheet = row
              .closest('.qt-modal__panel')!
              .getBoundingClientRect()
            return [...row.querySelectorAll('p')]
              .filter((line) => {
                const box = line.getBoundingClientRect()
                const cut =
                  line.scrollWidth > line.clientWidth + 1 &&
                  !line.classList.contains('qt-write-details__holder')
                return cut || box.left < sheet.left || box.right > sheet.right
              })
              .map((line) => line.textContent)
          }),
          state
        ).toEqual([])
      }
      const page320 = await horizontalOverflow(page)
      expect(page320.scrollWidth).toBeLessThanOrEqual(page320.width)
      expect(await heights.jsonValue()).toEqual([size.height])
      // The longest name is cut on its one line; the address stays whole.
      const holder = note.locator('p').first()
      expect(LONG_NAME).toHaveLength(50)
      expect(
        await holder.evaluate((line) => ({
          cut: line.scrollWidth > line.clientWidth,
          ellipsis: getComputedStyle(line).textOverflow,
        }))
      ).toEqual({ cut: true, ellipsis: 'ellipsis' })
      await expect(holder).toHaveAttribute('title', namedHolder)
      // Nothing to press but the sheet's own way out and the article.
      await expect(details.getByRole('button')).toHaveCount(1)
      await expect(details.getByRole('link')).toHaveText(['Read more'])
      // Off, and no collectibles here at all: nothing to say, and no row.
      await putCollectible(
        { progress: desk.off(), indexed: index.none('DISABLED') },
        id
      )
      await expect(
        details.getByText('Collectible', { exact: true })
      ).toHaveCount(0)
      await expect(note).toHaveCount(0)
      expect((await sheetSize(details)).content).toBeLessThan(size.content)
    })

  // What the row says of the record alone, when the progress adds nothing.
  for (const [name, alone, indexed, path] of [
    ['not minted', ['No collectible yet.'], index.notMinted('420000000'), null],
    [
      'not registered',
      ['No collectible yet.'],
      index.none('NOT_REGISTERED'),
      null,
    ],
    ['switched off', [], index.none('DISABLED'), null],
    ['not found', [], index.none('NOT_FOUND'), null],
    ['refused', [], undefined, `/__fail?name=${MINT_PROGRESS}&on=1`],
    ['null', [], undefined, `/__null?name=${MINT_PROGRESS}&on=1`],
  ] as const)
    test(`the collectible row waits for its progress after a record that is ${name}`, async ({
      context,
      page,
    }) => {
      await signIn(context, 'u1')
      await page.setViewportSize({ width: 320, height: 568 })
      if (path) await control(path)
      const id = await putCollectible({ indexed })
      for (const [progress, lines] of [
        [desk.created(), ['Created', 'on Stellar testnet']],
        [
          desk.counting('420000000'),
          ['42% of the tips it needs', 'It creates itself at 100%.'],
        ],
        [desk.off(), alone],
        ['refused', alone],
      ] as const) {
        await holdRead(DESK_STATUS, true)
        await holdRead(MINT_PROGRESS, true)
        if (progress === 'refused')
          await control(`/__fail?name=${DESK_STATUS}&on=1`)
        else await putCollectible({ progress, indexed }, id)
        const { details, note } = await openCollectible(page)
        const live = details.getByRole('status', { name: 'Collectible' })
        await expect(live).toHaveText('')
        const region = (await live.elementHandle())!
        const size = await sheetSize(details)
        const heights = await watchHeight(details)
        const answered = page.waitForResponse(
          (response) =>
            response.url().endsWith('/api/call') &&
            response.request().postDataJSON().name === MINT_PROGRESS
        )
        await holdRead(MINT_PROGRESS, false)
        await answered
        // Long enough for the row to speak or to leave, if it did.
        await page.waitForTimeout(300)
        expect(await region.evaluate((first) => first.isConnected)).toBe(true)
        await expect(note).toHaveText('')
        expect(await sheetSize(details)).toEqual(size)
        await holdRead(DESK_STATUS, false)
        if (lines.length === 0) {
          await expect(note).toHaveCount(0)
          const { height } = await sheetSize(details)
          expect(height).toBeLessThan(size.height)
          await expect
            .poll(() => heights.jsonValue())
            .toEqual([size.height, height])
          continue
        }
        await expect(note.locator('p')).toHaveText([...lines])
        expect(await live.evaluate((now, first) => now === first, region)).toBe(
          true
        )
        expect(await sheetSize(details)).toEqual(size)
        expect(await heights.jsonValue()).toEqual([size.height])
      }
    })

  test('each state of the collectible is said once, in one live region, and a change of the count is not', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await holdRead(DESK_STATUS, true)
    await holdRead(MINT_PROGRESS, true)
    const id = await putCollectible({ progress: desk.countingDirect('0') })
    const { details, note } = await openCollectible(page)
    const live = details.getByRole('status', { name: 'Collectible' })
    await expect(live).toHaveCount(1)
    await expect(live).toHaveText('')
    const region = (await live.elementHandle())!
    // Everything the region says from before its first words on, one entry
    // for each time it changes.
    const said = await region.evaluateHandle((element) => {
      const heard: string[] = []
      new MutationObserver(() =>
        heard.push(
          [...element.children].map((line) => line.textContent).join(' ')
        )
      ).observe(element, {
        childList: true,
        characterData: true,
        subtree: true,
      })
      return heard
    })
    const reach = async (seed: CollectibleSeed, shown: string) => {
      await putCollectible(seed, id)
      await expect(note.getByText(shown, { exact: true })).toBeVisible()
      expect(
        await live.evaluate((now, first) => now === first, region),
        `${shown}: the same element`
      ).toBe(true)
    }
    // The record stays unanswered until the collectible is created.
    await holdRead(DESK_STATUS, false)
    await reach(
      { progress: desk.countingDirect('0') },
      'It creates itself when tips reach its goal.'
    )
    for (const [counted, shown] of [
      ['10000000', '1%'],
      ['420000000', '42%'],
      ['430000000', '43%'],
      [GOAL, '100%'],
    ] as const)
      await reach(
        { progress: desk.counting(counted) },
        `${shown} of the tips it needs`
      )
    await reach({ progress: desk.held() }, 'Your tips are not affected.')
    await reach(
      { progress: desk.creating() },
      'There is nothing for you to do.'
    )
    await reach({ progress: desk.created() }, 'Created')
    const held = { address: namedHolder, name: 'Ama Mensah' }
    await putCollectible({ progress: desk.created(), holder: held }, id)
    await holdRead(MINT_PROGRESS, false)
    await reach(
      { progress: desk.created(), holder: held },
      'Held by Ama Mensah'
    )
    expect(await said.jsonValue()).toEqual([
      'No collectible yet. It creates itself when tips reach its goal.',
      'It creates itself at 100%.',
      'It will be created soon.',
      'Waiting on a check. Your tips are not affected.',
      'It is being created on Stellar testnet. There is nothing for you to do.',
      'Created on Stellar testnet',
      // The address at once, then the name, when the profile has answered.
      'Held by GAAA…AWHF on Stellar testnet',
      'Held by Ama Mensah on Stellar testnet',
    ])
  })

  for (const [name, path, lines] of [
    ['refused', `/__fail?name=${DESK_STATUS}&on=1`, ['No collectible yet.']],
    // Nothing certain to say, and the sheet is whole around it.
    ['never answered', `/__hold?name=${DESK_STATUS}&on=1`, []],
  ] as const)
    test(`collectible progress that is ${name} leaves the sheet and the holder as they are`, async ({
      context,
      page,
    }) => {
      await signIn(context, 'u1')
      await control(path)
      const id = await putCollectible({
        progress: desk.counting('420000000'),
      })
      const asked = page.waitForRequest(
        (request) =>
          request.url().endsWith('/api/call') &&
          request.postDataJSON().name === 'nftAutoMintStore:deskStatus'
      )
      const { details, note } = await openCollectible(page)
      await asked
      await expect(note).toBeVisible()
      await expect(note.locator('p')).toHaveText([...lines])
      // Long enough for a late answer or a second try to show.
      await page.waitForTimeout(1500)
      await expect(note).toBeVisible()
      await expect(note.locator('p')).toHaveText([...lines])
      await expect(details.getByRole('heading', { level: 3 })).toHaveText(
        'The shelf'
      )
      await expect(
        details.getByRole('link', { name: 'Read more' })
      ).toBeVisible()
      // The holder never depends on it.
      await putCollectible({ holder: { address: ownHolder } }, id)
      await expect(note.locator('p')).toHaveText([
        'Held by you',
        'on Stellar testnet',
      ])
    })

  test('the collectible row holds long words at 320 px and at 200% text', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await page.setViewportSize({ width: 320, height: 568 })
    const title = `${'Pneumonoultramicroscopicsilicovolcanoconiosis'.repeat(3)} and the shelf`
    const name = 'Wolfeschlegelstein'.repeat(6)
    const seeds: [CollectibleSeed, string][] = [
      [
        { progress: desk.countingDirect('1') },
        'Less than 1% of the tips it needs',
      ],
      [{ progress: desk.creating() }, 'There is nothing for you to do.'],
      [
        {
          progress: desk.created(),
          holder: { address: namedHolder, name },
        },
        `Held by ${name}`,
      ],
    ]
    const id = await putCollectible({ title })
    const { details, note } = await openCollectible(page, title)
    await expect(note.locator('p')).toHaveText(['No collectible yet.'])
    for (const size of ['100%', '200%']) {
      await page.evaluate((fontSize) => {
        document.documentElement.style.fontSize = fontSize
      }, size)
      for (const [seed, shown] of seeds) {
        await putCollectible({ ...seed, title }, id)
        await expect(note.getByText(shown, { exact: true })).toBeVisible()
        // The title above it and every part of the rows.
        const wide = await details.evaluate((dialog) =>
          [
            ...dialog.querySelectorAll(
              '.qt-write-publish, .qt-write-details__title, .qt-write-publish__row, .qt-write-publish__row *'
            ),
          ]
            .filter((part) => part.scrollWidth > part.clientWidth + 1)
            .filter((part) => getComputedStyle(part).display !== 'inline')
            // The holder's line is cut at its end on purpose.
            .filter((part) => getComputedStyle(part).textOverflow === 'clip')
            .map((part) => part.className || part.tagName)
        )
        expect(wide, `${shown} at ${size}`).toEqual([])
        const page320 = await horizontalOverflow(page)
        expect(page320.scrollWidth).toBeLessThanOrEqual(page320.width)
      }
    }
  })

  test('published from another tab meanwhile: said so, with the way to the article', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await readyDraft(page)
    const other = await context.newPage()
    await other.goto(new URL(page.url()).pathname)
    await expect(status(other)).toHaveText('Saved')
    // This tab opens the sheet; it has not heard yet when the other tab
    // publishes (the account's copy takes a while to arrive).
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    await expect(sheet.getByRole('button', { name: 'Publish' })).toBeVisible()
    await control('/__delay?name=articles:getArticleById&ms=3000')
    await other.getByRole('button', { name: 'Publish' }).click()
    const otherSheet = other.getByRole('dialog', { name: 'Publish' })
    await press(other, otherSheet.getByRole('button', { name: 'Publish' }))
    await expect(
      otherSheet.getByText('Published', { exact: true })
    ).toBeVisible()
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    await expect(
      sheet.getByText('This article is already published.')
    ).toBeVisible()
    await expect(
      sheet.getByRole('link', { name: 'Go to your article' })
    ).toHaveAttribute('href', '/kim/the-shelf', { timeout: 10_000 })
    await expect(sheet.getByRole('button', { name: 'Publish' })).toHaveCount(0)
    await control('/__delay?name=articles:getArticleById&ms=0')
    const { articles } = await account()
    expect(articles.filter((a) => a.published)).toHaveLength(1)
  })

  test('each reason the account would refuse is said before the tap, with no button', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await readyDraft(page)
    // No title.
    await title(page).fill('')
    await expect(title(page)).toHaveValue('')
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    await expect(
      sheet.getByText('Add a title.', { exact: false })
    ).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Publish' })).toHaveCount(0)
    const { calls } = await account()
    expect(calls.some((c) => c.name === 'write:publish')).toBe(false)
  })

  test('signed out, Publish asks to sign in, then the sheet opens again; nothing is published by signing in', async ({
    page,
  }) => {
    await startDraft(page)
    await title(page).fill('The shelf')
    await typeInBody(page, 'Written signed out. Then published.')
    await expect(status(page)).toHaveText('On this device')
    // Where the words are, and who can see them.
    await expect(
      page.getByText(
        'Only on this device. Anyone who uses this browser can open it.'
      )
    ).toBeVisible()
    await page.getByRole('button', { name: 'Publish' }).click()
    // Signed out, the Publish sheet comes first; an existing writer
    // signs in from it.
    await press(
      page,
      page
        .getByRole('dialog', { name: 'Publish' })
        .getByRole('button', { name: 'I have an account' })
    )
    // The sheet is told it is for publishing this draft, in the sign-in
    // package's own shape.
    await expect(
      page.getByRole('button', { name: 'Sign in as Kim' })
    ).toBeVisible()
    expect(
      await page.evaluate(
        () => (window as unknown as { __signInProps: unknown }).__signInProps
      )
    ).toEqual({
      intent: {
        kind: 'publish',
        path: new URL(page.url()).pathname,
        draftId: new URL(page.url()).pathname.split('/').pop(),
      },
      // "I have an account" opens on signing in, not on a new account.
      mode: 'sign-in',
    })
    await expect(
      page.getByRole('button', { name: 'Create an account' })
    ).toHaveCount(0)
    await page.getByRole('button', { name: 'Sign in as Kim' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    await expect(sheet.getByRole('button', { name: 'Publish' })).toBeVisible({
      timeout: 10_000,
    })
    const before = await account()
    expect(before.articles).toHaveLength(1)
    expect(before.articles[0]!.published).toBe(false)
    expect(before.calls.some((c) => c.name === 'write:publish')).toBe(false)
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible()
    expect((await account()).articles[0]!.published).toBe(true)
  })

  test('published from a device address: Back from the article and a reload show it published, never an empty draft', async ({
    page,
  }) => {
    await startDraft(page)
    await title(page).fill('The shelf')
    await typeInBody(page, 'Written signed out. Then published.')
    await expect(status(page)).toHaveText('On this device')
    const draftAddress = new URL(page.url()).pathname
    await page.getByRole('button', { name: 'Publish' }).click()
    // Signed out, the Publish sheet comes first; an existing writer
    // signs in from it.
    await press(
      page,
      page
        .getByRole('dialog', { name: 'Publish' })
        .getByRole('button', { name: 'I have an account' })
    )
    await page.getByRole('button', { name: 'Sign in as Kim' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible()
    const { articles } = await account()
    const id = articles[0]!._id
    // The address followed the account under the sheet.
    expect(new URL(page.url()).pathname).toBe(`/write/${id}`)
    await press(page, sheet.getByRole('button', { name: 'Go to your article' }))
    await expect(page).toHaveURL(/\/kim\/the-shelf/)
    // Back reaches the article's own address, even where this browser
    // keeps no note of the published draft.
    const note = await page.evaluate(() => {
      const value = localStorage.getItem('quilltip:published-drafts:v1')
      localStorage.removeItem('quilltip:published-drafts:v1')
      return value
    })
    expect(note).not.toBeNull()
    await page.goBack()
    await expect(page).toHaveURL(new RegExp(`/write/${id}$`))
    await expect(page.getByText('This article is published.')).toBeVisible()
    await expect(page.getByText('Untitled')).toHaveCount(0)
    // The device address itself, as a reload or an old tab opens it.
    await page.evaluate(
      (value) => localStorage.setItem('quilltip:published-drafts:v1', value),
      note!
    )
    await page.goto(draftAddress)
    await expect(page.getByText('This article is published.')).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`/write/${id}$`))
    await page.reload()
    await expect(page.getByText('This article is published.')).toBeVisible()
    expect((await account()).articles).toHaveLength(1)
  })

  test('the account takes the draft while Publish is open: the address follows at once, and the sheet stays', async ({
    page,
  }) => {
    await startDraft(page)
    await title(page).fill('The shelf')
    await typeInBody(page, 'Written signed out. Then published.')
    await expect(status(page)).toHaveText('On this device')
    await page.getByRole('button', { name: 'Publish' }).click()
    // Signed out, the Publish sheet comes first; an existing writer
    // signs in from it.
    await press(
      page,
      page
        .getByRole('dialog', { name: 'Publish' })
        .getByRole('button', { name: 'I have an account' })
    )
    // The sheet is told it is for publishing this draft, in the sign-in
    // package's own shape.
    await expect(
      page.getByRole('button', { name: 'Sign in as Kim' })
    ).toBeVisible()
    expect(
      await page.evaluate(
        () => (window as unknown as { __signInProps: unknown }).__signInProps
      )
    ).toEqual({
      intent: {
        kind: 'publish',
        path: new URL(page.url()).pathname,
        draftId: new URL(page.url()).pathname.split('/').pop(),
      },
      // "I have an account" opens on signing in, not on a new account.
      mode: 'sign-in',
    })
    await expect(
      page.getByRole('button', { name: 'Create an account' })
    ).toHaveCount(0)
    await page.getByRole('button', { name: 'Sign in as Kim' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    await expect(sheet.getByRole('button', { name: 'Publish' })).toBeVisible({
      timeout: 10_000,
    })
    await expect.poll(async () => (await account()).articles.length).toBe(1)
    const { articles } = await account()
    // The address is the article's now, as the same page view: the sheet
    // stays open over it.
    await expect(page).toHaveURL(new RegExp(`/write/${articles[0]!._id}$`))
    await expect(sheet.getByRole('button', { name: 'Publish' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
    expect((await account()).articles[0]!.published).toBe(false)
  })

  test('a late reading face: the editor keeps its face while the address changes, and a change of page upgrades it', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await context.addCookies([
      { name: 'qt_faces', value: '1', url: BASE },
      { name: 'qt_font_delay', value: '1500', url: BASE },
    ])
    const lead = () =>
      page.evaluate(() =>
        getComputedStyle(document.documentElement)
          .getPropertyValue('--qt-face-read')
          .split(',')[0]!
          .trim()
          .replace(/["']/g, '')
      )
    await startDraft(page)
    // The page started before the face arrived; the face loads later under
    // its second name, ready for the next change of page.
    await expect(page.locator('html')).toHaveAttribute(
      'data-reading-faces-loaded',
      /\blatin\b/,
      { timeout: 15_000 }
    )
    expect(await lead()).toBe('Literata Fixture')
    const face = () =>
      body(page).evaluate((el) => getComputedStyle(el).fontFamily)
    const before = await face()
    await title(page).fill('The shelf')
    await typeInBody(page, 'Words while the face is late.')
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    await expect(sheet).toBeVisible()
    // The account takes the draft: the address changes in the same view.
    await expect(page).toHaveURL(/\/write\/k[0-9a-z]+$/, { timeout: 10_000 })
    await expect(sheet).toBeVisible()
    expect(await lead()).toBe('Literata Fixture')
    expect(await face()).toBe(before)
    const drawn = (await sheet.elementHandle())!
    await page.keyboard.press('Escape')
    // Faces switch only at a change of page with no sheet on screen. A sheet
    // counts until its element has left the page: a moment longer than it is
    // seen to slide away.
    await expect
      .poll(() => drawn.evaluate((dialog) => dialog.isConnected))
      .toBe(false)
    // A real change of page upgrades the face, as everywhere else.
    await moveTo(page, '/write')
    await expect.poll(lead).toBe('Literata Fixture Next')
  })
})

test.describe('turning tips on after publishing', () => {
  async function publishAs(
    context: BrowserContext,
    page: Page,
    cookies: Record<string, string> = {}
  ) {
    await signIn(context, 'u1')
    await context.addCookies(
      Object.entries(cookies).map(([name, value]) => ({
        name,
        value,
        url: BASE,
      }))
    )
    await startDraft(page)
    await title(page).fill('The shelf')
    await typeInBody(page, 'It was a good shelf. Oak.')
    await expect(status(page)).toHaveText('Saved')
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    await expect(
      sheet.getByText('Off until you turn them on, right after publishing')
    ).toBeVisible()
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible()
    await expect(
      sheet.getByText('Tips are off for this article until you turn them on.')
    ).toBeVisible()
    // What the writer keeps, then the one testnet line, under the action.
    await expect(
      sheet.getByText(
        'Tips are off for this article until you turn them on. You keep 97.5% of every tip.'
      )
    ).toBeVisible()
    await expect(
      sheet.getByText('Stellar testnet. No cash value.')
    ).toBeVisible()
    // The sheet holds the tips step: the page under it draws no second one.
    await expect(
      page.getByText('Tips are off for this article until you turn them on.')
    ).toHaveCount(1)
    await settle(page)
    return sheet
  }
  const kitKeys = (page: Page) =>
    page.evaluate(() =>
      Object.keys(localStorage).filter((k) =>
        k.startsWith('@StellarWalletsKit/')
      )
    )
  const chainOf = async () =>
    Object.values(
      (
        (await account()) as unknown as {
          chain: Record<
            string,
            {
              registration: { status: string } | null
              submissions: { status: string }[]
            }
          >
        }
      ).chain
    )[0]

  test('with the wallet: chosen by keyboard, approved, checking, then on; nothing of the kit left after sign-out', async ({
    context,
    page,
  }) => {
    // Long enough to be read: a look comes up to a second after the last one.
    await control('/__chain?confirmMs=5000')
    const sheet = await publishAs(context, page)
    await press(page, sheet.getByRole('button', { name: 'Turn on tips' }))
    const picker = page.getByRole('dialog', { name: 'Choose your wallet' })
    // Opens on the first wallet usable here, never an install link.
    await expect(
      picker.getByRole('button', { name: /Freighter/ })
    ).toBeFocused()
    // A wallet to install opens its own site, where one can be installed:
    // never on a phone.
    if (
      await page.evaluate(
        () => !matchMedia('(hover: none) and (pointer: coarse)').matches
      )
    )
      await expect(
        picker.getByRole('link', { name: /Install LOBSTR.*Leaves Quilltip/ })
      ).toHaveAttribute('target', '_blank')
    else
      await expect(
        picker.getByRole('link', { name: /Install LOBSTR/ })
      ).toHaveCount(0)
    // A wallet that cannot work on this page is not offered.
    await expect(picker.getByText('Hana')).toHaveCount(0)
    // The wallet's row has the focus before a slow page has drawn it, and
    // takes no key until then.
    await drawn(page)
    await page.keyboard.press('Enter')
    await expect(sheet.getByText('Checking that tips are on.')).toBeVisible()
    await expect(
      sheet.getByText('On. You keep 97.5% of every tip.')
    ).toBeVisible({
      timeout: 10_000,
    })
    expect((await chainOf())!.registration?.status).toBe('REGISTERED')
    expect((await chainOf())!.submissions.map((x) => x.status)).toEqual([
      'CONFIRMED',
    ])
    await page.evaluate(() =>
      (
        window as unknown as { __fixtureSignIn: (u: string | null) => void }
      ).__fixtureSignIn(null)
    )
    await expect.poll(() => kitKeys(page)).toEqual([])
  })

  test('the wallet refuses: published, tips off, said so, and the action again', async ({
    context,
    page,
  }) => {
    const sheet = await publishAs(context, page, { qt_wallet: 'refuse' })
    await press(page, sheet.getByRole('button', { name: 'Turn on tips' }))
    await chooseFreighter(page)
    await expect(
      sheet.getByText(/Your article is published; tips are off./)
    ).toBeVisible()
    await expect(
      sheet.getByRole('button', { name: 'Try again: turn on tips' })
    ).toBeVisible()
    expect((await chainOf())!.registration).toBeNull()
    expect((await chainOf())!.submissions.map((x) => x.status)).toEqual([
      'FAILED',
    ])
  })

  test('the picker closed: nothing signed, focus back, nothing of the kit left', async ({
    context,
    page,
  }) => {
    const sheet = await publishAs(context, page)
    const turnOn = sheet.getByRole('button', { name: 'Turn on tips' })
    await turnOn.focus()
    await drawn(page)
    await page.keyboard.press('Enter')
    await expect(
      page.getByRole('dialog', { name: 'Choose your wallet' })
    ).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(
      sheet.getByText(
        'Nothing was signed. Your article is published; tips are off.'
      )
    ).toBeVisible()
    await expect(
      sheet.getByRole('button', { name: /turn on tips/ })
    ).toBeFocused()
    expect(await kitKeys(page)).toEqual([])
  })

  test('the sheet closed: the page offers the tips step, once', async ({
    context,
    page,
  }) => {
    const sheet = await publishAs(context, page)
    await press(page, sheet.getByRole('button', { name: 'Close' }))
    await expect(sheet).toHaveCount(0)
    await expect(
      page.getByText('Tips are off for this article until you turn them on.')
    ).toHaveCount(1)
    await expect(
      page.getByRole('button', { name: 'Turn on tips' })
    ).toBeVisible()
    // The desk says the same of the published article.
    await page.goto('/write')
    await expect(
      page.getByText(/^Published .* · Tips not on yet$/)
    ).toBeVisible()
  })

  test('a wallet on another account: a plain refusal, nothing sent', async ({
    context,
    page,
  }) => {
    const sheet = await publishAs(context, page, { qt_wallet: 'other-account' })
    await press(page, sheet.getByRole('button', { name: 'Turn on tips' }))
    await chooseFreighter(page)
    await expect(sheet.getByText(/Switch your wallet to/)).toBeVisible()
    await expect(sheet.getByText(/Nothing was signed/)).toBeVisible()
    expect((await chainOf())!.submissions.map((x) => x.status)).toEqual([
      'FAILED',
    ])
  })

  test('the network refuses: published, tips off, said so', async ({
    context,
    page,
  }) => {
    const sheet = await publishAs(context, page, { qt_rpc: 'refuse' })
    await press(page, sheet.getByRole('button', { name: 'Turn on tips' }))
    await chooseFreighter(page)
    await expect(
      sheet.getByText(/did not accept the transaction/)
    ).toBeVisible()
    await expect(
      sheet.getByText(/Your article is published; tips are off./)
    ).toBeVisible()
  })

  test('a reload while checking: the account’s record says checking, then on; no second request', async ({
    context,
    page,
  }) => {
    await control('/__chain?confirmMs=5000')
    const sheet = await publishAs(context, page)
    await press(page, sheet.getByRole('button', { name: 'Turn on tips' }))
    await chooseFreighter(page)
    await expect(sheet.getByText('Checking that tips are on.')).toBeVisible()
    await page.reload()
    await expect(page.getByText('This article is published.')).toBeVisible()
    await expect(page.getByText('Checking that tips are on.')).toBeVisible()
    await expect(
      page.getByRole('button', { name: /turn on tips/i })
    ).toHaveCount(0)
    await expect(
      page.getByText('On. You keep 97.5% of every tip.')
    ).toBeVisible({
      timeout: 10_000,
    })
    expect((await chainOf())!.submissions).toHaveLength(1)
  })

  async function chooseFreighter(page: Page) {
    const row = page
      .getByRole('dialog', { name: 'Choose your wallet' })
      .getByRole('button', { name: /Freighter/ })
    await expect(row).toBeVisible()
    await settle(page)
    await row.click()
  }

  for (const outcome of ['failed', 'expired'] as const)
    test(`sent, then the network ${outcome === 'failed' ? 'fails it' : 'lets it expire'}: tips off, said so, and the action again`, async ({
      context,
      page,
    }) => {
      await control(`/__chain?outcome=${outcome}&confirmMs=5000`)
      const sheet = await publishAs(context, page)
      await press(page, sheet.getByRole('button', { name: 'Turn on tips' }))
      await chooseFreighter(page)
      await expect(sheet.getByText('Checking that tips are on.')).toBeVisible()
      await expect(
        sheet.getByText('Tips are off: the request was sent but not confirmed.')
      ).toBeVisible({ timeout: 10_000 })
      await expect(
        sheet.getByRole('button', { name: 'Try again: turn on tips' })
      ).toBeVisible()
      await expect(sheet.getByText('On. You keep')).toHaveCount(0)
    })

  test('the wallet sheet closed before its body loads: nothing chosen, the article always reachable', async ({
    context,
    page,
  }) => {
    const sheet = await publishAs(context, page)
    // Every script loaded from here on is slow.
    await page.route(/\.js(\?|$)/, async (route) => {
      await new Promise((r) => setTimeout(r, 2_500))
      await route.continue()
    })
    await press(page, sheet.getByRole('button', { name: 'Turn on tips' }))
    await expect(
      sheet.getByRole('button', { name: 'Go to your article' })
    ).toBeEnabled()
    await expect(
      page.getByRole('dialog', { name: 'Choose your wallet' })
    ).toBeVisible({ timeout: 10_000 })
    await page.keyboard.press('Escape')
    await expect(
      sheet.getByText(
        'Nothing was signed. Your article is published; tips are off.'
      )
    ).toBeVisible({ timeout: 10_000 })
    await expect(
      sheet.getByRole('button', { name: 'Go to your article' })
    ).toBeEnabled()
    await page.unroute(/\.js(\?|$)/)
  })

  test('a wallet on another account, then Try again: the picker opens again, and the right wallet turns tips on', async ({
    context,
    page,
  }) => {
    const sheet = await publishAs(context, page, { qt_wallet: 'other-account' })
    await press(page, sheet.getByRole('button', { name: 'Turn on tips' }))
    await chooseFreighter(page)
    await expect(sheet.getByText(/Switch your wallet to/)).toBeVisible()
    expect(await kitKeys(page)).toEqual([])
    await context.addCookies([
      { name: 'qt_wallet', value: 'approve', url: BASE },
    ])
    await press(
      page,
      sheet.getByRole('button', { name: 'Try again: turn on tips' })
    )
    await expect(
      page.getByRole('dialog', { name: 'Choose your wallet' })
    ).toBeVisible()
    await chooseFreighter(page)
    await expect(
      sheet.getByText('On. You keep 97.5% of every tip.')
    ).toBeVisible({ timeout: 10_000 })
  })

  test('a wallet on another network: refused, nothing signed, and Try again asks for the wallet again', async ({
    context,
    page,
  }) => {
    const sheet = await publishAs(context, page, { qt_wallet: 'other-network' })
    await press(page, sheet.getByRole('button', { name: 'Turn on tips' }))
    await chooseFreighter(page)
    await expect(sheet.getByText(/Switch your wallet to/)).toBeVisible()
    await expect(
      sheet.getByText(/Your article is published; tips are off./)
    ).toBeVisible()
    expect((await chainOf())!.registration).toBeNull()
    await press(
      page,
      sheet.getByRole('button', { name: 'Try again: turn on tips' })
    )
    await expect(
      page.getByRole('dialog', { name: 'Choose your wallet' })
    ).toBeVisible()
    await page.keyboard.press('Escape')
  })

  test('the network fee is said before the wallet approves, and a fee past the ceiling is refused', async ({
    context,
    page,
  }) => {
    const sheet = await publishAs(context, page, {
      qt_wallet: 'slow',
      qt_fee: '120000',
    })
    await press(page, sheet.getByRole('button', { name: 'Turn on tips' }))
    await chooseFreighter(page)
    await expect(
      sheet.getByText(/Network fee: 0\.01201 XLM on Stellar testnet\./)
    ).toBeVisible()
    await expect(
      sheet.getByText('On. You keep 97.5% of every tip.')
    ).toBeVisible({ timeout: 10_000 })
    // Another article; the network asks too much.
    await page.keyboard.press('Escape')
    await context.addCookies([{ name: 'qt_fee', value: '20000000', url: BASE }])
    const second = await publishAs(context, page)
    // Every text the step draws from the press on.
    await page.evaluate(() => {
      const seen: string[] = []
      ;(window as unknown as { __drawn: string[] }).__drawn = seen
      new MutationObserver(() => seen.push(document.body.innerText)).observe(
        document.body,
        { subtree: true, childList: true, characterData: true }
      )
    })
    await press(page, second.getByRole('button', { name: 'Turn on tips' }))
    await chooseFreighter(page)
    await expect(
      second.getByText('The network fee is far above normal')
    ).toBeVisible()
    await expect(
      second.getByText(
        'The Stellar testnet fee for turning on tips for this article is 2.01 XLM right now. Nothing was sent. Try again later.',
        { exact: false }
      )
    ).toBeVisible()
    // Stopped before the step asked for the wallet's approval: never drawn.
    expect(
      await page.evaluate(() =>
        (window as unknown as { __drawn: string[] }).__drawn.some((text) =>
          text.includes('Approve in your wallet')
        )
      )
    ).toBe(false)
    await expect(
      second.getByRole('button', { name: 'Try again: turn on tips' })
    ).toBeVisible()
  })

  /** Tips on, then the writer's confirmed wallet changes: paused. */
  async function pausedAs(
    context: BrowserContext,
    page: Page,
    cookies: Record<string, string> = {}
  ) {
    const sheet = await publishAs(context, page, cookies)
    await press(page, sheet.getByRole('button', { name: 'Turn on tips' }))
    await chooseFreighter(page)
    await expect(
      sheet.getByText('On. You keep 97.5% of every tip.')
    ).toBeVisible({ timeout: 10_000 })
    await control('/__chain?payoutOutdated=1')
    await expect(
      sheet.getByText(/^Tips for this article are paused\. They go to /)
    ).toBeVisible({ timeout: 5_000 })
    return sheet
  }
  const ADDRESS = '[A-Z2-7]{4}…[A-Z2-7]{4}'
  const wallet = (context: BrowserContext, value: string) =>
    context.addCookies([{ name: 'qt_wallet', value, url: BASE }])
  const ledger = (context: BrowserContext, value: number) =>
    context.addCookies([{ name: 'qt_ledger', value: String(value), url: BASE }])
  const accepting = new RegExp(
    `^${ADDRESS} confirmed the move\. Accept it with ${ADDRESS} to resume tips for this article\.$`
  )
  /** The picker opens only when no wallet on the signing address is
   * connected yet (the one that turned tips on may still be). */
  async function chooseIfAsked(page: Page, next: Locator) {
    const row = page
      .getByRole('dialog', { name: 'Choose your wallet' })
      .getByRole('button', { name: /Freighter/ })
    await expect(row.or(next).first()).toBeVisible({ timeout: 10_000 })
    if (await row.isVisible()) {
      await settle(page)
      await row.click()
    }
  }
  async function propose(page: Page, sheet: Locator) {
    await press(
      page,
      sheet.getByRole('button', { name: 'Move tips to your wallet' })
    )
    await chooseIfAsked(page, sheet.getByText(accepting))
    await expect(sheet.getByText(accepting)).toBeVisible({ timeout: 10_000 })
  }

  test('paused for a wallet no longer confirmed: the move takes the old wallet, then the new, and says what holds without the old one', async ({
    context,
    page,
  }) => {
    const sheet = await pausedAs(context, page)
    await expect(
      sheet.getByText(/^Tips for this article are paused\. They go to /)
    ).toHaveText(
      new RegExp(
        `^Tips for this article are paused\. They go to ${ADDRESS}, which is no longer your wallet for earnings\. To move them to ${ADDRESS}, ${ADDRESS} confirms the move first, then ${ADDRESS} accepts it\. Each asks your wallet once and costs a network fee on Stellar testnet\.$`
      )
    )
    await expect(
      sheet.getByText(
        new RegExp(
          `^If you no longer have ${ADDRESS}, tips for this article cannot move\.$`
        )
      )
    ).toBeVisible()
    await expect(sheet.getByRole('link', { name: 'Get help' })).toBeVisible()
    await expect(
      sheet.getByRole('button', { name: 'Move tips to your wallet' })
    ).toBeVisible()
    await expect(
      sheet.getByRole('button', {
        name: /turn on tips|Confirm your earnings wallet/i,
      })
    ).toHaveCount(0)
  })

  for (const wide of [false, true])
    test(`in large text on a phone${wide ? ' and a wide font' : ''}, its long button says all its words and stays on the page`, async ({
      context,
      page,
    }, info) => {
      test.skip(!/-390$/.test(info.project.name), 'widths set here')
      const sheet = await pausedAs(context, page)
      const move = sheet.getByRole('button', {
        name: 'Move tips to your wallet',
      })
      if (wide) await useWideType(page)
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%'
      })
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 })
        const at = `${width} px`
        expect(await unreadableWords(move), at).toEqual([])
        const box = (await move.boundingBox())!
        expect(box.x, at).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width, at).toBeLessThanOrEqual(width)
        await page.screenshot({ path: info.outputPath(`move-${width}.png`) })
      }
    })

  test('the move in two steps with a reload between them: the old wallet proposes, the new one accepts, and tips resume', async ({
    context,
    page,
  }) => {
    const sheet = await pausedAs(context, page)
    await propose(page, sheet)
    await page.reload()
    await expect(page.getByText(accepting)).toBeVisible({ timeout: 10_000 })
    await wallet(context, 'moved')
    await press(page, page.getByRole('button', { name: 'Accept the move' }))
    await chooseFreighter(page)
    await expect(
      page.getByText('On. You keep 97.5% of every tip.')
    ).toBeVisible({ timeout: 10_000 })
    const kinds = (
      (await chainOf())!.submissions as unknown as {
        status: string
        prepared: { kind: string }
      }[]
    ).map((x) => `${x.prepared.kind} ${x.status}`)
    expect(kinds).toEqual([
      'register CONFIRMED',
      'author_propose CONFIRMED',
      'author_accept CONFIRMED',
    ])
  })

  test('a ledger read that never answers: the step waits to its time bound, then offers the acceptance as it does when the read fails', async ({
    context,
    page,
  }) => {
    const sheet = await pausedAs(context, page)
    await propose(page, sheet)
    // A connection that stalls: the network's latest ledger has no answer.
    await context.addCookies([{ name: 'qt_ledger', value: 'never', url: BASE }])
    await page.reload()
    await expect(
      page.getByText(
        new RegExp(
          `^${ADDRESS} confirmed the move\. Checking that it can still be accepted\.$`
        )
      )
    ).toBeVisible({ timeout: 10_000 })
    await expect(
      page.getByRole('button', { name: 'Accept the move' })
    ).toHaveCount(0)
    // The read's bound is ten seconds.
    await expect(page.getByText(accepting)).toBeVisible({ timeout: 20_000 })
    // The acceptance reads the ledger again before anything is signed.
    await ledger(context, 100)
    await wallet(context, 'moved')
    await press(page, page.getByRole('button', { name: 'Accept the move' }))
    await chooseFreighter(page)
    await expect(
      page.getByText('On. You keep 97.5% of every tip.')
    ).toBeVisible({ timeout: 10_000 })
  })

  test('declined in the wallet, or accepted with the old wallet: nothing signed, said so, and tips stay paused', async ({
    context,
    page,
  }) => {
    const sheet = await pausedAs(context, page)
    await wallet(context, 'refuse')
    await press(
      page,
      sheet.getByRole('button', { name: 'Move tips to your wallet' })
    )
    const refused = sheet.getByText(/Tips for this article stay paused\.$/)
    await chooseIfAsked(page, refused)
    await expect(refused).toBeVisible({ timeout: 10_000 })
    await expect(
      sheet.getByRole('button', { name: 'Move tips to your wallet' })
    ).toBeVisible()
    await wallet(context, 'approve')
    await propose(page, sheet)
    // The old wallet cannot accept: it names the wallet that can.
    await press(page, sheet.getByRole('button', { name: 'Accept the move' }))
    await chooseFreighter(page)
    await expect(
      sheet.getByText(new RegExp(`^Switch your wallet to ${ADDRESS}$`))
    ).toBeVisible({ timeout: 10_000 })
    await expect(
      sheet.getByRole('button', { name: 'Accept the move' })
    ).toBeVisible()
    expect(
      (
        (await chainOf())!.submissions as unknown as {
          prepared: { kind: string }
          status: string
        }[]
      ).filter(
        (x) => x.prepared.kind === 'author_accept' && x.status === 'CONFIRMED'
      )
    ).toEqual([])
  })

  test('a proposal past its last ledger while the indexer is behind: no acceptance offered, and a new proposal is taken', async ({
    context,
    page,
  }) => {
    const sheet = await pausedAs(context, page)
    await propose(page, sheet)
    // The network is past the proposal's last ledger (100 + 7 days); the
    // account's indexer still reads ledger 100.
    await ledger(context, 100 + 7 * 17_280 + 1)
    await page.reload()
    await expect(
      page.getByText(
        new RegExp(
          `^The last move was not accepted in time, so it starts again\. If you no longer have ${ADDRESS}, tips for this article cannot move\.$`
        )
      )
    ).toBeVisible({ timeout: 10_000 })
    await expect(
      page.getByRole('button', { name: 'Accept the move' })
    ).toHaveCount(0)
    await press(
      page,
      page.getByRole('button', { name: 'Move tips to your wallet' })
    )
    await chooseIfAsked(page, page.getByText(accepting))
    await expect(page.getByText(accepting)).toBeVisible({ timeout: 10_000 })
    await wallet(context, 'moved')
    await press(page, page.getByRole('button', { name: 'Accept the move' }))
    await chooseFreighter(page)
    await expect(
      page.getByText('On. You keep 97.5% of every tip.')
    ).toBeVisible({ timeout: 10_000 })
  })

  test('an acceptance pressed after the move closed: refused before any wallet, and the move starts again', async ({
    context,
    page,
  }) => {
    const sheet = await pausedAs(context, page)
    await propose(page, sheet)
    // The page read the network while the move was open; it closes now.
    await ledger(context, 100 + 7 * 17_280 + 1)
    await wallet(context, 'moved')
    await press(page, sheet.getByRole('button', { name: 'Accept the move' }))
    await expect(sheet.getByText('This move is no longer open')).toBeVisible({
      timeout: 10_000,
    })
    await expect(
      sheet.getByText(
        new RegExp(`^Start it again with ${ADDRESS}\. Nothing was signed\.$`)
      )
    ).toBeVisible()
    await expect(
      page.getByRole('dialog', { name: 'Choose your wallet' })
    ).toHaveCount(0)
    await expect(
      sheet.getByRole('button', { name: 'Move tips to your wallet' })
    ).toBeVisible()
    await expect(sheet.getByText(/expired/)).toHaveCount(0)
  })

  test('a wallet for earnings changed on another device: the move is refused before anything is saved, says so, and starts again at once', async ({
    context,
    page,
  }) => {
    const sheet = await pausedAs(context, page)
    await control('/__chain?walletChangedElsewhere=1')
    await press(
      page,
      sheet.getByRole('button', { name: 'Move tips to your wallet' })
    )
    const changed = sheet.getByText('Your wallet for earnings changed', {
      exact: true,
    })
    await chooseIfAsked(page, changed)
    await expect(changed).toBeVisible({ timeout: 10_000 })
    await expect(
      sheet.getByText(
        'Reload this page to see your current wallet, then try again. Nothing was sent. Tips for this article stay paused.',
        { exact: true }
      )
    ).toBeVisible()
    await expect(sheet).not.toContainText('Check your connection')
    await expect(sheet).not.toContainText('A new request can start after')
    await control('/__chain?walletChangedElsewhere=0')
    await propose(page, sheet)
  })

  test('while Core is paused: nothing is asked of a wallet, and it says why', async ({
    context,
    page,
  }) => {
    const sheet = await pausedAs(context, page)
    await control('/__chain?corePaused=1')
    await expect(
      sheet.getByText(
        new RegExp(
          `^Tips for this article are paused\. They go to ${ADDRESS}, which is no longer your wallet for earnings\. Moving them to ${ADDRESS} is on hold while tipping is paused on Stellar testnet\. Nothing is asked of your wallet until it resumes\.$`
        )
      )
    ).toBeVisible({ timeout: 10_000 })
    await expect(
      sheet.getByRole('button', {
        name: /Move tips|Accept the move|turn on tips/i,
      })
    ).toHaveCount(0)
    await expect(sheet.getByRole('link', { name: 'Get help' })).toBeVisible()
    await control('/__chain?corePaused=0')
    await expect(
      sheet.getByRole('button', { name: 'Move tips to your wallet' })
    ).toBeVisible({ timeout: 10_000 })
  })

  test('a reload before signing: the wallet step was not finished; pressing too soon says when to try', async ({
    context,
    page,
  }) => {
    const sheet = await publishAs(context, page)
    await press(page, sheet.getByRole('button', { name: 'Turn on tips' }))
    await expect(
      page.getByRole('dialog', { name: 'Choose your wallet' })
    ).toBeVisible()
    await page.reload()
    await expect(page.getByText('This article is published.')).toBeVisible()
    await expect(
      page.getByText(/^The wallet step was not finished/)
    ).toBeVisible()
    await expect(page.getByText('Checking that tips are on.')).toHaveCount(0)
    // The button came by itself with the page, so its first 400 ms take no tap.
    await press(
      page,
      page.getByRole('button', { name: 'Try again: turn on tips' })
    )
    await expect(
      page.getByText(
        /The request from before is still open\. Try again after \d\d:\d\d\./
      )
    ).toBeVisible()
  })

  test('the route changes while the request is prepared: the sheet closes, no wallet is asked, nothing is sent', async ({
    context,
    page,
  }) => {
    const sheet = await publishAs(context, page)
    await control('/__delay?name=chain/articles:prepareRegistration&ms=2500')
    await press(page, sheet.getByRole('button', { name: 'Turn on tips' }))
    await moveTo(page, '/write')
    await expect(page.getByRole('dialog', { name: 'Publish' })).toHaveCount(0)
    await page.waitForTimeout(4_000)
    await control('/__delay?name=chain/articles:prepareRegistration&ms=0')
    await expect(
      page.getByRole('dialog', { name: 'Choose your wallet' })
    ).toHaveCount(0)
    const submissions = (await chainOf())?.submissions ?? []
    expect(submissions.every((x) => x.status !== 'SUBMITTED')).toBe(true)
    expect((await chainOf())?.registration ?? null).toBeNull()
  })

  test('a double tap on Turn on tips asks once, and its second tap never chooses a wallet; a tap once the picker settles works', async ({
    context,
    page,
  }, info) => {
    const phone = !!info.project.use.hasTouch
    const sheet = await publishAs(context, page)
    // On a phone the rows come under the finger. There the picker comes with
    // no slide, so a row is there within a frame or two on any machine.
    if (phone) await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.waitForTimeout(500)
    await countPresses(page)
    const at = await centre(sheet.getByRole('button', { name: 'Turn on tips' }))
    await tapAgainAsDrawn(
      page,
      '[aria-label="Wallets you can use"] button',
      phone ? 'row' : 'scrim',
      at
    )
    await page.mouse.click(at.x, at.y)
    // On a wide screen the page around the picker is under the finger, and a
    // tap on it closes the picker.
    const on = await secondTapInTime(page)
    expect(on).toMatch(phone ? /Installed$|new window$/ : /^DIALOG$/)
    await page.waitForTimeout(600)
    expect(await presses(page)).toBe(1)
    const picker = page.getByRole('dialog', { name: 'Choose your wallet' })
    await expect(picker).toBeVisible()
    const { calls } = await account()
    expect(
      calls.filter((c) => c.name === 'chain/articles:prepareRegistration')
    ).toHaveLength(1)
    // Prepared once; nothing signed or sent.
    expect(((await chainOf())?.submissions ?? []).map((x) => x.status)).toEqual(
      ['PREPARED']
    )
    await chooseFreighter(page)
    await expect(
      sheet.getByText('On. You keep 97.5% of every tip.')
    ).toBeVisible({ timeout: 10_000 })
  })

  test('a double tap on a wallet chooses it once, and its second tap never presses the sheet under the picker; a tap 500 ms on works', async ({
    context,
    page,
  }) => {
    const sheet = await publishAs(context, page)
    await press(page, sheet.getByRole('button', { name: 'Turn on tips' }))
    const row = page
      .getByRole('dialog', { name: 'Choose your wallet' })
      .getByRole('button', { name: /Freighter/ })
    await expect(row).toBeVisible()
    await page.waitForTimeout(500)
    await countPresses(page)
    const at = await centre(row)
    const closing = await watchFor(page, 'dialog[data-closing]')
    await page.mouse.click(at.x, at.y)
    await closing()
    await page.mouse.click(at.x, at.y)
    await expect(
      page.getByRole('dialog', { name: 'Choose your wallet' })
    ).toHaveCount(0)
    await page.waitForTimeout(500)
    expect(await presses(page)).toBe(1)
    await expect(page).toHaveURL(/\/write\//)
    await expect(
      sheet.getByText('On. You keep 97.5% of every tip.')
    ).toBeVisible({ timeout: 10_000 })
    expect((await chainOf())!.submissions).toHaveLength(1)
    await page.waitForTimeout(500)
    await press(page, sheet.getByRole('button', { name: 'Go to your article' }))
    await expect(page).toHaveURL(/\/kim\/the-shelf/)
  })

  test('a wallet that connects late: the picker closes itself on the result, and a tap under it right then is held; 500 ms on, it works', async ({
    context,
    page,
  }) => {
    await page.clock.install()
    const sheet = await publishAs(context, page, { qt_wallet: 'slow-connect' })
    // The request does not end here, so nothing else changes in the sheet
    // under the picker and holds a tap of its own.
    await control('/__hold?name=chain/submissions:recordSubmitted&on=1')
    await press(page, sheet.getByRole('button', { name: 'Turn on tips' }))
    const picker = page.getByRole('dialog', { name: 'Choose your wallet' })
    const row = picker.getByRole('button', { name: /Freighter/ })
    await expect(row).toBeVisible()
    await settle(page)
    // The page's clock stands still from here. The close is timed in the page,
    // by that clock: a slow test run sees the picker gone later than that, and
    // cannot move it.
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000)
    await page.evaluate(() => {
      const closing = [...document.querySelectorAll('dialog[open]')].find((d) =>
        d.textContent?.includes('Choose your wallet')
      )!
      new MutationObserver((_, observer) => {
        if (!closing.hasAttribute('data-closing')) return
        observer.disconnect()
        document.body.dataset.closedAt = String(performance.now())
      }).observe(closing, { attributes: true })
    })
    const sinceClose = () =>
      page.evaluate(() => {
        const at = document.body.dataset.closedAt
        return at === undefined ? null : performance.now() - Number(at)
      })
    await row.click()
    await countPresses(page)
    // The wallet takes 700 ms to answer. Small steps, so the close is seen
    // within a few milliseconds of it.
    const end = Date.now() + 15_000
    while ((await sinceClose()) === null && Date.now() < end)
      await page.clock.runFor(10)
    expect(await sinceClose(), 'the picker closed').not.toBeNull()
    const afterClose = async (ms: number) => {
      await page.clock.runFor(ms - (await sinceClose())!)
      expect(await sinceClose()).toBe(ms)
    }
    const go = sheet.getByRole('button', { name: 'Go to your article' })
    // The picker is gone 200 ms after it began to close: the first moment a
    // tap can reach the sheet under it. Then shortly before the hold ends.
    for (const ms of [200, 340]) {
      await afterClose(ms)
      await expect(picker).toHaveCount(0)
      await go.scrollIntoViewIfNeeded()
      const at = await centre(go)
      await page.mouse.click(at.x, at.y)
      expect(await presses(page), `a tap ${ms} ms after`).toBe(0)
    }
    await expect(page).toHaveURL(/\/write\//)
    await afterClose(500)
    await go.click()
    await page.clock.resume()
    await expect(page).toHaveURL(/\/kim\/the-shelf/)
    // That tap alone reached the page.
    expect(await presses(page)).toBe(1)
  })

  test('a double tap on Go to your article goes once, and its second tap presses nothing on the article', async ({
    context,
    page,
  }) => {
    await page.clock.install()
    const sheet = await publishAs(context, page)
    // Let the Publish sheet settle, then keep the gap between the two
    // presses at 150 ms on the page, even on a busy browser runner.
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
    const at = await centre(
      sheet.getByRole('button', { name: 'Go to your article' })
    )
    await page.mouse.click(at.x, at.y)
    await expect(page).toHaveURL(/\/kim\/the-shelf$/)
    await page.clock.runFor(150)
    await page.mouse.click(at.x, at.y)
    await page.clock.resume()
    await expect(page).toHaveURL(/\/kim\/the-shelf$/)
    await expect(page.getByText('It’s live')).toBeVisible()
    await page.waitForTimeout(800)
    await expect(page.getByText('It’s live')).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Line link copied', exact: true })
    ).toHaveCount(0)
    const { calls } = await account()
    expect(calls.filter((c) => c.name === 'shares:create')).toHaveLength(0)
    expect(calls.filter((c) => c.name === 'write:publish')).toHaveLength(1)
  })

  test('a held Enter: Publish publishes once, and on Turn on tips it opens the picker and never chooses a wallet', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await startDraft(page)
    await title(page).fill('The shelf')
    await typeInBody(page, 'It was a good shelf. Oak.')
    await expect(status(page)).toHaveText('Saved')
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    const publish = sheet.getByRole('button', { name: 'Publish' })
    await expect(publish).toBeVisible()
    await publish.focus()
    await page.keyboard.down('Enter')
    for (let i = 0; i < 5; i++) await page.keyboard.down('Enter')
    await page.keyboard.up('Enter')
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible()
    expect(
      (await account()).calls.filter((c) => c.name === 'write:publish')
    ).toHaveLength(1)
    const turnOn = sheet.getByRole('button', { name: 'Turn on tips' })
    await turnOn.focus()
    await drawn(page)
    await page.keyboard.down('Enter')
    const row = page
      .getByRole('dialog', { name: 'Choose your wallet' })
      .getByRole('button', { name: /Freighter/ })
    await expect(row).toBeFocused()
    for (let i = 0; i < 5; i++) await page.keyboard.down('Enter')
    await page.keyboard.up('Enter')
    await page.waitForTimeout(800)
    await expect(
      page.getByRole('dialog', { name: 'Choose your wallet' })
    ).toBeVisible()
    expect(((await chainOf())?.submissions ?? []).map((x) => x.status)).toEqual(
      ['PREPARED']
    )
    // A fresh press chooses it.
    await page.keyboard.press('Enter')
    await expect(
      sheet.getByText('On. You keep 97.5% of every tip.')
    ).toBeVisible({ timeout: 10_000 })
  })

  test('where tips cannot be turned on, the sheet says so and offers nothing', async ({
    context,
    page,
  }) => {
    await control('/__chain?v2=0')
    await signIn(context, 'u1')
    await startDraft(page)
    await title(page).fill('The shelf')
    await typeInBody(page, 'It was a good shelf.')
    await expect(status(page)).toHaveText('Saved')
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    // Before publishing: what is true, nothing promised.
    await expect(sheet.getByText('Not available right now')).toBeVisible()
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    // After publishing: what readers can do, and no share promised for a
    // tip that cannot happen.
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible()
    await expect(
      sheet.getByText(
        'Readers can read this article and keep its lines. Tips are not available on Quilltip right now.'
      )
    ).toBeVisible()
    await expect(sheet.getByText(/97\.5%|when they are/i)).toHaveCount(0)
    await expect(
      sheet.getByRole('button', { name: /turn on tips/i })
    ).toHaveCount(0)
    await expect(
      sheet.getByRole('button', { name: 'Go to your article' })
    ).toBeVisible()
  })

  test('an email writer with no wallet publishes, and the tips step offers Set up tips before Turn on tips', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u4')
    await startDraft(page)
    await title(page).fill('The shelf')
    await typeInBody(page, 'It was a good shelf.')
    await expect(status(page)).toHaveText('Saved')
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    await expect(sheet.getByText('Set up after publishing')).toBeVisible()
    await expect(sheet.getByText(/wallet/i)).toHaveCount(0)
    await expect(sheet.getByText('Not ready to publish')).toHaveCount(0)
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible()
    await expect(
      sheet.getByText(
        'Your article is published. Tips are off until you set them up.'
      )
    ).toBeVisible()
    await expect(sheet.getByText(/wallet/i)).toHaveCount(0)
    await expect(sheet.getByText(/Stellar|address/)).toHaveCount(0)
    // The way on is the Pocket's earnings wallet sheet, over this step;
    // never the earlier pages, and no Turn on tips before a wallet.
    await expect(
      sheet.getByRole('button', { name: 'Set up tips' })
    ).toBeVisible()
    await expect(sheet.locator('a[href^="/dashboard"]')).toHaveCount(0)
    await expect(
      sheet.getByRole('button', { name: /turn on tips/i })
    ).toHaveCount(0)
    expect((await account()).articles[0]!.published).toBe(true)
    // At 360 px and at 200% text: both sentences wrap whole, and the
    // button stays a full target.
    await page.setViewportSize({ width: 360, height: 640 })
    const words = sheet.getByText(
      'Your article is published. Tips are off until you set them up.'
    )
    const setUp = sheet.getByRole('button', { name: 'Set up tips' })
    for (const size of ['100%', '200%']) {
      await page.evaluate((fontSize) => {
        document.documentElement.style.fontSize = fontSize
      }, size)
      await expect(words).toBeVisible()
      expect(
        await words.evaluate((p) => p.scrollWidth <= p.clientWidth + 1),
        `the words at ${size}`
      ).toBe(true)
      const box = (await setUp.boundingBox())!
      expect(
        Math.round(box.height),
        `the button at ${size}`
      ).toBeGreaterThanOrEqual(44)
      expect(box.x + box.width, `the button at ${size}`).toBeLessThanOrEqual(
        360
      )
      const wide = await horizontalOverflow(page)
      expect(wide.scrollWidth, `the page at ${size}`).toBeLessThanOrEqual(
        wide.width
      )
    }
  })

  test('no wallet works on this page: one sentence, Not now, and the step says so with only the way to the article; a wallet that cannot work is never listed', async ({
    context,
    page,
  }) => {
    const sheet = await publishAs(context, page, { qt_wallets: 'none' })
    await press(page, sheet.getByRole('button', { name: 'Turn on tips' }))
    const picker = page.getByRole('dialog', { name: 'Choose your wallet' })
    await expect(
      picker.getByText(
        /^No wallet that can turn tips on works in this browser\./
      )
    ).toBeVisible()
    await expect(picker.getByText('Hana')).toHaveCount(0)
    const touch = await page.evaluate(
      () => matchMedia('(hover: none) and (pointer: coarse)').matches
    )
    // A browser extension cannot be installed on a phone.
    await expect(
      picker.getByRole('link', { name: /Install LOBSTR/ })
    ).toHaveCount(touch ? 0 : 1)
    await press(page, picker.getByRole('button', { name: 'Not now' }))
    await expect(picker).toHaveCount(0)
    await expect(
      sheet.getByText(
        'Tips are off. No wallet that can turn them on works in this browser.'
      )
    ).toBeVisible()
    await expect(
      sheet.getByRole('button', { name: /turn on tips/i })
    ).toHaveCount(0)
    await expect(
      sheet.getByRole('button', { name: 'Go to your article' })
    ).toBeVisible()
  })
})

test.describe('the system rules', () => {
  test('contrast, hit areas and no sideways scroll on the desk and the editor', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await startDraft(page)
    await title(page).fill('Audit')
    await typeInBody(page, 'Words to audit.')
    await expect(status(page)).toHaveText('Saved')
    // Until the page shows the draft, on the desk or in the editor. Before
    // that an audit has nothing to find.
    const draftShown = (path: string) =>
      path === '/write'
        ? expect(page.getByText('Audit', { exact: true })).toBeVisible()
        : expect(body(page)).toHaveText('Words to audit.')
    for (const path of ['/write', page.url()]) {
      await page.goto(path)
      await draftShown(path)
      await page.waitForTimeout(800)
      expect(await auditTextContrast(page), path).toEqual([])
      expect(await auditControlContrast(page), path).toEqual([])
      expect(await auditHitAreas(page), path).toEqual([])
      expect(await pastTheEdge(page), path).toEqual([])
    }
    // No sideways scroll on the narrowest phones either.
    for (const width of [360, 375]) {
      await page.setViewportSize({ width, height: 800 })
      for (const path of ['/write', page.url()]) {
        await page.goto(path)
        await draftShown(path)
        await page.waitForTimeout(500)
        expect(await pastTheEdge(page), `${path} at ${width}`).toEqual([])
      }
    }
  })

  test('long words, a long title and a right-to-left title stay inside the page, whole', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    const address =
      'https://web.archive.org/web/20190301000000/northwind-industries-holdings.example.com/press/2019/annual-report-final-v12.pdf'
    const paragraph = (text: string) => ({
      type: 'paragraph',
      content: [{ type: 'text', text }],
    })
    const seed = async (article: object) => {
      const response = await fetch(
        `${BASE}/__seed?run=${encodeURIComponent(run)}`,
        {
          method: 'POST',
          body: JSON.stringify({
            authorId: 'u1',
            authorUsername: 'kim',
            ...article,
          }),
        }
      )
      return ((await response.json()) as { id: string }).id
    }
    const long = 'Notes from three winters by the river, '
      .repeat(6)
      .slice(0, 200)
    const now = Date.now()
    const addressed = await seed({
      title: long,
      updatedAt: now,
      content: {
        type: 'doc',
        content: [
          paragraph(`${address} was the only copy left.`),
          ...Array.from({ length: 300 }, (_, i) =>
            paragraph(
              `${i + 1}. The river rose in the night and still she wrote.`
            )
          ),
        ],
      },
    })
    const rtl = await seed({
      title: 'ملاحظات عن المد والجزر في الخليج',
      updatedAt: now - 1000,
      content: {
        type: 'doc',
        content: [paragraph('كتبت هذه الملاحظات في الصيف.')],
      },
    })
    await seed({
      title: long,
      slug: 'notes',
      published: true,
      publishedAt: now - 86_400_000,
      updatedAt: now - 86_400_000,
      content: { type: 'doc', content: [paragraph('Published words.')] },
    })
    // The title field is as tall as its lines: none is cut off.
    const titleCut = () =>
      title(page).evaluate((el) => {
        const field = el as HTMLElement
        return Math.max(0, field.scrollHeight - field.clientHeight)
      })
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 844 })
      await page.goto('/write')
      await expect(page.locator('.qt-write-desk__current')).toBeVisible()
      await expect(page.getByText('Published', { exact: true })).toBeVisible()
      let overflow = await horizontalOverflow(page)
      expect(overflow.scrollWidth, `desk at ${width}`).toBeLessThanOrEqual(
        overflow.width
      )

      await page.goto(`/write/${addressed}`)
      await expect(body(page)).toContainText('was the only copy left')
      overflow = await horizontalOverflow(page)
      expect(overflow.scrollWidth, `editor at ${width}`).toBeLessThanOrEqual(
        overflow.width
      )
      await expect.poll(titleCut).toBeLessThanOrEqual(1)
      // The minutes give way first. Where the count has no room either, as
      // beside a scrollbar, it is not drawn; it is never cut.
      await expect(page.locator('.qt-write__count')).toContainText(
        /^[\d,]+ words/
      )
      expect((await wordCount(page)).cut).toBe(false)
      await page.getByRole('button', { name: 'Read it' }).click()
      overflow = await horizontalOverflow(page)
      expect(overflow.scrollWidth, `Read it at ${width}`).toBeLessThanOrEqual(
        overflow.width
      )

      // A right-to-left title and paragraph start at the right.
      await page.goto(`/write/${rtl}`)
      await expect(body(page)).toContainText('كتبت')
      await expect.poll(titleCut).toBeLessThanOrEqual(1)
      const gaps = await body(page)
        .locator('p')
        .first()
        .evaluate((p) => {
          const range = document.createRange()
          range.selectNodeContents(p)
          const text = range.getBoundingClientRect()
          const box = p.getBoundingClientRect()
          return { start: box.right - text.right, end: text.left - box.left }
        })
      expect(gaps.start).toBeLessThan(2)
      expect(gaps.end).toBeGreaterThan(20)
    }
  })
})

test.describe('a newcomer publishes with one press', () => {
  const users = async () =>
    (
      (await (
        await fetch(`${BASE}/__state?run=${encodeURIComponent(run)}`)
      ).json()) as { users: { _id: string; name: string; username: string }[] }
    ).users
  /** A signed-out draft and the Publish sheet over it. */
  async function signedOutSheet(page: Page) {
    await startDraft(page)
    await title(page).fill('The shelf')
    await typeInBody(page, 'Written signed out. Then published.')
    await expect(status(page)).toHaveText('On this device')
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish', exact: true })
    await expect(sheet.getByLabel('Name')).toBeVisible()
    return sheet
  }
  const publishes = async () =>
    (await account()).calls.filter((c) => c.name === 'write:publish').length
  /** How often this page read a query from the fixture account, by name. */
  function readsOf(page: Page) {
    const reads: string[] = []
    page.on('request', (request) => {
      if (!request.url().endsWith('/api/call')) return
      const sent = request.postDataJSON() as {
        kind?: string
        name?: string
      } | null
      if (sent?.kind === 'query' && sent.name) reads.push(sent.name)
    })
    return (name: string) => reads.filter((n) => n === name).length
  }
  /** The account's own queries: its user, its wallet link, its passkey. */
  const OWN_READS = [
    'users:getCurrentUser',
    'walletLink:getMyWalletLink',
    'passkeys:myPasskey',
  ]

  test('from signed out: name and link, one press, an account made, Published', async ({
    page,
  }) => {
    const reads = readsOf(page)
    const sheet = await signedOutSheet(page)
    // Signed out, the link follows the name and the site checks it;
    // Publish waits for a name.
    await expect(
      sheet.getByRole('button', { name: 'Publish' })
    ).toHaveAttribute('aria-disabled', 'true')
    await sheet.getByLabel('Name').fill('Noor Haddad')
    await expect(sheet.getByLabel('Your link')).toHaveValue('noor_haddad')
    await expect(sheet.getByText('That link is free.')).toBeVisible()
    // Signed out, the sheet reads nothing of an account: there is none to
    // read, and a read that fails would stop the sheet.
    expect(OWN_READS.map((name) => [name, reads(name)])).toEqual(
      OWN_READS.map((name) => [name, 0])
    )
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    // The press goes with the intent: the name and the link.
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { __signInProps: { intent: unknown } })
            .__signInProps.intent
      )
    ).toMatchObject({
      kind: 'publish',
      name: 'Noor Haddad',
      handle: 'noor_haddad',
    })
    // A newcomer's Publish opens on making an account.
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { __signInProps: { mode?: string } })
            .__signInProps.mode
      )
    ).toBe('create')
    await page.getByRole('button', { name: 'Create an account' }).click()
    // No second press: Published.
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible({
      timeout: 15_000,
    })
    expect(await publishes()).toBe(1)
    expect((await account()).articles[0]!.published).toBe(true)
    // Signed up, the sheet reads the account it made.
    for (const name of OWN_READS) expect(reads(name), name).toBeGreaterThan(0)
    const me = (await users()).find((u) => u._id === 'u5')!
    expect(me.name).toBe('Noor Haddad')
    expect(me.username).toBe('noor_haddad')
  })

  for (const [cause, trouble, over] of [
    [
      'the account fails',
      '/__fail?name=write:saveDraft&on=1',
      '/__fail?name=write:saveDraft&on=0',
    ],
    // The suite's limit is 3 s: the account has the draft, the answer is
    // lost.
    [
      'the answer is lost',
      '/__delay?name=write:saveDraft&ms=5000',
      '/__delay?name=write:saveDraft&ms=0',
    ],
  ] as const)
    test(`signed up for Publish, and ${cause}: not published is said, the words stay, and Publish works again`, async ({
      page,
    }) => {
      await control(trouble)
      const sheet = await signedOutSheet(page)
      await sheet.getByLabel('Name').fill('Noor Haddad')
      await expect(sheet.getByText('That link is free.')).toBeVisible()
      await press(page, sheet.getByRole('button', { name: 'Publish' }))
      await page.getByRole('button', { name: 'Create an account' }).click()
      const said = page.getByRole('alert').filter({ hasText: 'Not published' })
      await expect(said).toBeInViewport({ ratio: 1, timeout: 15_000 })
      await expect(said).toContainText('Press Publish to try again.')
      // At 200% text on the smallest phone no word of it is cut in two.
      const usual = page.viewportSize()!
      await page.setViewportSize({ width: 320, height: 568 })
      const root = page.locator('html')
      await root.evaluate((html) => (html.style.fontSize = '200%'))
      expect(
        await said.evaluate((notice) => {
          const cut: string[] = []
          const texts = document.createTreeWalker(notice, NodeFilter.SHOW_TEXT)
          while (texts.nextNode()) {
            const text = texts.currentNode as Text
            for (const { 0: word, index } of text.data.matchAll(/\S+/g)) {
              const range = document.createRange()
              range.setStart(text, index)
              range.setEnd(text, index + word.length)
              if (range.getClientRects().length > 1) cut.push(word)
            }
          }
          return cut
        })
      ).toEqual([])
      await root.evaluate((html) => (html.style.fontSize = ''))
      await page.setViewportSize(usual)
      await expect(sheet).toBeHidden()
      await expect(title(page)).toHaveValue('The shelf')
      await expect(body(page)).toHaveText('Written signed out. Then published.')
      expect(await publishes()).toBe(0)

      await control(over)
      const again = page.getByRole('button', { name: 'Publish' })
      await press(page, again)
      await expect(said).toBeHidden()
      await expect(sheet).toBeVisible()
      await sheet.getByLabel('Name').fill('Noor Haddad')
      await expect(sheet.getByText('That link is free.')).toBeVisible()
      await press(page, sheet.getByRole('button', { name: 'Publish' }))
      await expect(sheet.getByText('Published', { exact: true })).toBeVisible({
        timeout: 15_000,
      })
      expect(await publishes()).toBe(1)
      const { articles } = await account()
      expect(articles).toHaveLength(1)
      expect(words(articles[0]!.content)).toBe(
        'Written signed out. Then published.'
      )
    })

  test('first publish offers the permanent copy after sign-up and waits for a choice', async ({
    page,
  }) => {
    await control('/__permanent?on=1')
    const sheet = await signedOutSheet(page)
    const choice = sheet.getByRole('switch', { name: 'Keep a permanent copy' })
    await expect(choice).toHaveCount(0)
    await sheet.getByLabel('Name').fill('Noor Haddad')
    await expect(sheet.getByText('That link is free.')).toBeVisible()
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    await page.getByRole('button', { name: 'Create an account' }).click()
    await expect(choice).toHaveAttribute('aria-checked', 'false', {
      timeout: 15_000,
    })
    await expect(sheet.getByLabel('Name')).toHaveValue('Noor Haddad')
    await expect(sheet.getByLabel('Your link')).toHaveValue('noor_haddad')
    await expect(sheet.getByText('That link is free.')).toBeVisible()
    await choice.press('Space')
    await expect(choice).toHaveAttribute('aria-checked', 'true')
    expect(await publishes()).toBe(0)
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible()
    expect((await account()).articles[0]).toMatchObject({
      published: true,
      arweaveStatus: 'pending',
    })
  })

  test('where passkeys can be made: the passkey leads, and Use email instead is the same email sign-up', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 })
    // The page sees WebAuthn on every engine and host; no ceremony runs.
    await page.addInitScript(passkeysOffered)
    await control('/__passkey?registration=1')
    // Passkey writers can turn tips on here.
    await page
      .context()
      .addCookies([{ name: 'qt_passkey_tips', value: 'on', url: BASE }])
    const sheet = await signedOutSheet(page)
    const primary = sheet.getByRole('button', {
      name: 'Create a passkey and publish',
      exact: true,
    })
    await expect(primary).toHaveAttribute('data-variant', 'primary')
    // One primary; Publish itself is not offered beside it.
    await expect(sheet.locator('[data-variant="primary"]')).toHaveCount(1)
    await expect(
      sheet.getByRole('button', { name: 'Publish', exact: true })
    ).toHaveCount(0)
    await expect(
      sheet.getByText(
        'A passkey is your face, fingerprint or screen lock. No password.'
      )
    ).toBeVisible()
    // Passkey writers can turn tips on here (the fixture's availability),
    // and the sheet leads with the passkey: the share is true, so it is said.
    await expect(
      sheet.getByText(
        'You keep 97.5% of every tip. Stellar testnet. No cash value.',
        { exact: true }
      )
    ).toBeVisible()
    // The passkey first, then I have an account, then email, quiet.
    expect(
      await sheet
        .getByRole('button')
        .evaluateAll((buttons) =>
          buttons
            .map((b) => b.textContent?.trim() ?? '')
            .filter((t) =>
              [
                'Create a passkey and publish',
                'I have an account',
                'Use email instead',
              ].includes(t)
            )
        )
    ).toEqual([
      'Create a passkey and publish',
      'I have an account',
      'Use email instead',
    ])
    // What email gives up, said next to it.
    await expect(
      sheet.getByText(
        'With email, your article publishes without tips for now.',
        { exact: true }
      )
    ).toBeVisible()
    await expect(
      sheet.getByRole('button', { name: 'Use email instead', exact: true })
    ).toHaveAttribute('data-variant', 'quiet')
    // The line card carries no wordmark.
    await expect(sheet.getByLabel('The line card')).not.toContainText(
      'Quilltip'
    )
    // Both wait for a name.
    const email = sheet.getByRole('button', {
      name: 'Use email instead',
      exact: true,
    })
    await expect(primary).toHaveAttribute('aria-disabled', 'true')
    await expect(email).toHaveAttribute('aria-disabled', 'true')
    await sheet.getByLabel('Name').fill('Noor Haddad')
    await expect(sheet.getByText('That link is free.')).toBeVisible()
    const overflow = await horizontalOverflow(page)
    expect(overflow.offenders).toEqual([])
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.width)
    for (const button of [primary, email]) {
      const box = (await button.boundingBox())!
      expect(box.height).toBeGreaterThanOrEqual(44)
    }
    await press(page, email)
    expect(
      await page.evaluate(
        () =>
          (
            window as unknown as {
              __signInProps: { intent: unknown; mode?: string }
            }
          ).__signInProps
      )
    ).toMatchObject({
      intent: { kind: 'publish', name: 'Noor Haddad', handle: 'noor_haddad' },
      mode: 'create',
    })
    await page.getByRole('button', { name: 'Create an account' }).click()
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible({
      timeout: 15_000,
    })
    expect(await publishes()).toBe(1)
  })

  test('a build that cannot sign for a passkey account: the passkey leads, and no share is said', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 })
    await page.addInitScript(passkeysOffered)
    await control('/__passkey?registration=1')
    // Passkey writers can turn tips on on this deployment, but this build
    // names no verifier, or another than the account's own.
    await page.context().addCookies([
      { name: 'qt_passkey_tips', value: 'on', url: BASE },
      { name: 'qt_passkey_closed', value: '1', url: BASE },
    ])
    const sheet = await signedOutSheet(page)
    await expect(
      sheet.getByRole('button', {
        name: 'Create a passkey and publish',
        exact: true,
      })
    ).toBeVisible()
    await expect(sheet.getByText('Shown once you are signed in')).toBeVisible()
    await expect(sheet).not.toContainText('97.5%')
  })

  test('after a reload with a passkey whose answer was lost: no tap here makes another, I have an account leads', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 })
    await page.addInitScript(passkeysOffered)
    // This tab kept a passkey whose answer was lost before the reload.
    await page.addInitScript(() => {
      const at = Date.now()
      sessionStorage.setItem(
        'quilltip:passkey:lost',
        JSON.stringify({
          id: 'a'.repeat(22),
          until: at + 5 * 60_000,
          at,
          c: null,
        })
      )
    })
    await control('/__passkey?registration=1')
    const sheet = await signedOutSheet(page)
    await expect(
      sheet.getByText(
        'Your passkey was saved, but its answer did not arrive, so nothing was published. Tap I have an account and choose that passkey.'
      )
    ).toBeVisible()
    await expect(
      sheet.getByRole('button', {
        name: 'Create a passkey and publish',
        exact: true,
      })
    ).toHaveCount(0)
    await expect(
      sheet.getByRole('button', {
        name: 'Try again with the same passkey',
        exact: true,
      })
    ).toHaveCount(0)
    await expect(
      sheet.getByRole('button', { name: 'I have an account', exact: true })
    ).toHaveAttribute('data-variant', 'primary')
    await expect(sheet.locator('[data-variant="primary"]')).toHaveCount(1)
  })

  test('until the switch answers open, the sheet is the email one with Publish ready', async ({
    page,
  }) => {
    await page.addInitScript(passkeysOffered)
    await control('/__passkey?registration=1')
    await control('/__delay?name=passkeys:registrationIsOpen&ms=4000')
    const sheet = await signedOutSheet(page)
    const publish = sheet.getByRole('button', { name: 'Publish', exact: true })
    await expect(publish).toBeVisible()
    await expect(publish).not.toHaveAttribute('data-loading')
    await expect(sheet.getByRole('button', { name: /passkey/i })).toHaveCount(0)
    // The switch answers open: the passkey leads.
    await expect(
      sheet.getByRole('button', {
        name: 'Create a passkey and publish',
        exact: true,
      })
    ).toBeVisible({ timeout: 10_000 })
    await expect(
      sheet.getByRole('button', { name: 'Use email instead', exact: true })
    ).toBeVisible()
  })

  for (const gap of [120, 300, 450, 800] as const)
    test(`${gap < HELD_MS ? 'a double tap' : 'a second press'} (${gap} ms) on Create a passkey and publish after a refusal never presses I have an account`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.addInitScript(passkeysOffered)
      await page.addInitScript(() => {
        const w = window as unknown as { __createCalls?: number }
        w.__createCalls = 0
        const no = () => {
          w.__createCalls = (w.__createCalls ?? 0) + 1
          return Promise.reject(new DOMException('refused', 'NotAllowedError'))
        }
        Object.defineProperty(navigator, 'credentials', {
          configurable: true,
          value: { create: no, get: no },
        })
      })
      await page.route('**/api/passkey/registration', (route) =>
        route.fulfill({
          json: {
            ok: true,
            begun: {
              challengeId: `c-${Date.now()}`,
              expiresAt: Date.now() + 300_000,
              options: {
                challenge: 'AAAA',
                rp: { name: 'Quilltip' },
                user: { id: 'AAAA', name: 'reader', displayName: 'reader' },
                pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
              },
            },
          },
        })
      )
      await control('/__passkey?registration=1')
      await page
        .context()
        .addCookies([{ name: 'qt_passkey_tips', value: 'on', url: BASE }])
      const sheet = await signedOutSheet(page)
      await sheet.getByLabel('Name').fill('Noor Haddad')
      await expect(sheet.getByText('That link is free.')).toBeVisible()
      const button = sheet.getByRole('button', {
        name: 'Create a passkey and publish',
        exact: true,
      })
      await expect(button).not.toHaveAttribute('aria-disabled', 'true')
      await expect(button).not.toHaveAttribute('data-loading')
      const tapAt = async (x: number, y: number) => {
        if (info.project.use.hasTouch) await page.touchscreen.tap(x, y)
        else await page.mouse.click(x, y)
      }
      // First try shows the cancelled note above the button.
      await settle(page)
      await button.scrollIntoViewIfNeeded()
      const first = await centre(button)
      await tapAt(first.x, first.y)
      const note = sheet.getByText(
        'No account was made. Nothing was published. Your draft is still here.'
      )
      await expect(note).toBeVisible()
      await expect(button).not.toHaveAttribute('data-loading')
      await settle(page)
      // On the second try the note's room stays during the 500 ms press so the
      // button does not move up and "I have an account" never slides under the
      // finger, even past the 400 ms settling guard.
      await button.scrollIntoViewIfNeeded()
      const at = await centre(button)
      await countPresses(page)
      await watchTouches(page, 'Create a passkey and publish')
      await tapAt(at.x, at.y)
      await page.waitForTimeout(gap)
      await tapAt(at.x, at.y)
      const second = await twoTouches(page, gap)
      expect(second.on).toBe('Create a passkey and publish')
      expect(Math.abs(second.moved)).toBeLessThanOrEqual(1)
      // A double tap asks for the passkey once, and a later press asks again.
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as unknown as { __createCalls?: number }).__createCalls
          )
        )
        .toBe(gap < HELD_MS ? 2 : 3)
      await expect(note).toBeVisible()
      await expect(button).not.toHaveAttribute('data-loading')
      if (second.gap < 400) expect(await presses(page)).toBe(1)
      expect(
        await page.evaluate(
          () => (window as unknown as { __createCalls?: number }).__createCalls
        )
      ).toBe(gap < HELD_MS ? 2 : 3)
      await expect(sheet).toBeVisible()
      await expect(
        page.getByRole('button', { name: 'Create an account' })
      ).toHaveCount(0)
    })

  test('when the first passkey challenge fails to load, the sheet says so before any press and retrying keeps the button in place', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.addInitScript(passkeysOffered)
    await page.addInitScript(() => {
      const w = window as unknown as { __createCalls?: number }
      w.__createCalls = 0
      const no = () => {
        w.__createCalls = (w.__createCalls ?? 0) + 1
        return Promise.reject(new DOMException('refused', 'NotAllowedError'))
      }
      Object.defineProperty(navigator, 'credentials', {
        configurable: true,
        value: { create: no, get: no },
      })
    })
    let requests = 0
    let releaseRetry!: () => void
    const retryHeld = new Promise<void>((resolve) => {
      releaseRetry = resolve
    })
    await page.route('**/api/passkey/registration', async (route) => {
      requests += 1
      if (requests === 1) {
        await route.abort('failed')
        return
      }
      if (requests === 2) await retryHeld
      await route.fulfill({
        json: {
          ok: true,
          begun: {
            challengeId: `c-${Date.now()}`,
            expiresAt: Date.now() + 300_000,
            options: {
              challenge: 'AAAA',
              rp: { name: 'Quilltip' },
              user: { id: 'AAAA', name: 'reader', displayName: 'reader' },
              pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
            },
          },
        },
      })
    })
    await control('/__passkey?registration=1')
    const sheet = await signedOutSheet(page)
    const button = sheet.getByRole('button', {
      name: 'Create a passkey and publish',
      exact: true,
    })
    const note = sheet.getByText(
      'Passkeys did not load. Tap to try again, or use email instead.'
    )
    // Shown before any press, while the button is no longer busy.
    await expect(note).toBeVisible()
    await expect(button).not.toHaveAttribute('data-loading')
    await expect(button).toHaveAttribute(
      'aria-describedby',
      /\bwrite-publish-passkey-note\b/
    )
    expect(requests).toBe(1)

    await sheet.getByLabel('Name').fill('Noor Haddad')
    await expect(sheet.getByText('That link is free.')).toBeVisible()
    await settle(page)
    await button.scrollIntoViewIfNeeded()
    const beforeBox = await button.boundingBox()

    // Tap once to retry loading: button becomes busy, keeps its exact y
    // position (room held for the note), and opens no system sheet yet.
    await button.click()
    await expect.poll(() => requests).toBe(2)
    await expect(button).toHaveAttribute('data-loading', 'true')
    const duringBox = await button.boundingBox()
    expect(
      Math.abs((duringBox?.y ?? 0) - (beforeBox?.y ?? 0))
    ).toBeLessThanOrEqual(1)
    expect(
      await page.evaluate(
        () => (window as unknown as { __createCalls?: number }).__createCalls
      )
    ).toBe(0)

    // Once the retry challenge lands, the note clears, the button is ready,
    // and the next tap opens the passkey prompt.
    releaseRetry()
    await expect(note).toHaveCount(0)
    await expect(button).not.toHaveAttribute('data-loading')
    await settle(page)
    await button.click()
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as { __createCalls?: number }).__createCalls
        )
      )
      .toBe(1)
  })

  test('in a browser that cannot make passkeys, the sheet is the email one, also with the switch open', async ({
    page,
  }) => {
    await page.addInitScript(() =>
      Object.defineProperty(window, 'PublicKeyCredential', {
        configurable: true,
        writable: true,
        value: undefined,
      })
    )
    await control('/__passkey?registration=1')
    const sheet = await signedOutSheet(page)
    await expect(
      sheet.getByRole('button', { name: 'Publish', exact: true })
    ).toBeVisible()
    await expect(sheet.getByRole('button', { name: /passkey/i })).toHaveCount(0)
    await expect(
      sheet.getByRole('button', { name: 'Use email instead' })
    ).toHaveCount(0)
  })

  test('where passkeys cannot be made, the sheet is the email one', async ({
    page,
  }) => {
    const sheet = await signedOutSheet(page)
    await expect(
      sheet.getByRole('button', { name: 'Publish', exact: true })
    ).toBeVisible()
    await expect(sheet.getByRole('button', { name: /passkey/i })).toHaveCount(0)
    await expect(
      sheet.getByRole('button', { name: 'Use email instead' })
    ).toHaveCount(0)
  })

  test('a link already taken: stops with the nearest free one filled in, and one press publishes', async ({
    page,
  }) => {
    // The site's check has no answer, so the link is checked at publish:
    // it is taken by the time there is an account.
    await control('/__fail?name=handles:checkHandleSignedOut&on=1')
    const sheet = await signedOutSheet(page)
    await sheet.getByLabel('Name').fill('Kim Again')
    await sheet.getByLabel('Your link').fill('kim')
    await expect(sheet.getByText('Checked when you publish.')).toBeVisible()
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    await page.getByRole('button', { name: 'Create an account' }).click()
    await expect(
      sheet.getByText(
        'kim is taken. kim_2 is free and filled in; change it if you like, then publish.'
      )
    ).toBeVisible({ timeout: 15_000 })
    await expect(sheet.getByLabel('Your link')).toHaveValue('kim_2')
    await expect(sheet.getByLabel('Your link')).toBeFocused()
    // Nothing published under a link the writer did not choose.
    expect(await publishes()).toBe(0)
    expect((await account()).articles[0]!.published).toBe(false)
    await expect(sheet.getByText('That link is free.')).toBeVisible()
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible()
    expect((await users()).find((u) => u._id === 'u5')!.username).toBe('kim_2')
  })

  test('signed out, a taken link is said before anything else, and Publish is held', async ({
    page,
  }) => {
    const sheet = await signedOutSheet(page)
    await sheet.getByLabel('Name').fill('Kim Again')
    await sheet.getByLabel('Your link').fill('kim')
    // Said by the field (the held button carries it too, unseen).
    await expect(
      sheet
        .locator('.qt-field__error')
        .getByText('That link is taken. Try another.')
    ).toBeVisible()
    await expect(
      sheet.getByRole('button', { name: 'Publish' })
    ).toHaveAttribute('aria-disabled', 'true')
    await sheet.getByLabel('Your link').fill('kim_writes')
    await expect(sheet.getByText('That link is free.')).toBeVisible()
    await expect(
      sheet.getByRole('button', { name: 'Publish' })
    ).not.toHaveAttribute('aria-disabled', 'true')
  })

  test('an existing account signing in takes none of the name and link typed before, and publishes only on its own press', async ({
    page,
  }) => {
    const sheet = await signedOutSheet(page)
    await sheet.getByLabel('Name').fill('Noor Haddad')
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    await page.getByRole('button', { name: 'Sign in as Kim' }).click()
    // Kim's account has a name and a link: no form, and nothing published
    // until Kim presses.
    await expect(sheet.getByRole('button', { name: 'Publish' })).toBeVisible({
      timeout: 15_000,
    })
    await expect(sheet.getByLabel('Name')).toHaveCount(0)
    await page.waitForTimeout(1_000)
    expect(await publishes()).toBe(0)
    const kim = (await users()).find((u) => u._id === 'u1')!
    expect(kim.name).toBe('Kim Moreau')
    expect(kim.username).toBe('kim')
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible()
    expect((await users()).find((u) => u._id === 'u1')!.username).toBe('kim')
  })

  test('an existing account with no link yet, signing in, takes none of the name and link typed before', async ({
    page,
  }) => {
    const sheet = await signedOutSheet(page)
    await sheet.getByLabel('Name').fill('Noor Haddad')
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    // Signing in, not making an account: the same account as a newcomer's
    // (no name, no chosen link), but not made by this sign-in.
    await page.getByRole('button', { name: 'Sign in with no link yet' }).click()
    await expect(sheet.getByLabel('Name')).toBeVisible({ timeout: 15_000 })
    await expect(sheet.getByLabel('Name')).toHaveValue('')
    await expect(sheet.getByLabel('Your link')).toHaveValue('')
    await page.waitForTimeout(1_000)
    const calls = (await account()).calls.map((c) => c.name)
    expect(calls).not.toContain('write:publish')
    expect(calls).not.toContain('users:updateProfile')
    expect(calls).not.toContain('handles:changeHandle')
    expect((await account()).articles[0]!.published).toBe(false)
  })
})

test.describe('a refusal that names a part', () => {
  test('at 360 px a long quoted word wraps, and nothing is wider than the screen', async ({
    context,
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 780 })
    await signIn(context, 'u1')
    await startDraft(page)
    await title(page).fill('The shelf')
    await typeInBody(page, 'It was a good shelf. Oak.')
    await expect(status(page)).toHaveText('Saved')
    const word = 'Unbrokenwordwithnospacesatallanywhere12…'
    const part = `the highlight on “${word}”`
    await control(
      `/__refuse?name=write:publish&code=document-not-readable&part=${encodeURIComponent(part)}`
    )
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish', exact: true })
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    await expect(
      sheet.getByText(
        `Readers would not see ${part}. Remove it, then publish. Open Read it to see what they would get. Nothing was published.`
      )
    ).toBeVisible()
    const overflow = await horizontalOverflow(page)
    expect(overflow.offenders).toEqual([])
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.width)
    await control('/__refuse?name=write:publish')
  })
})

test.describe('a passkey writer turns tips on', () => {
  /** Publishes as Kim, whose account the fixture plays as a passkey
   * account at `stage`; returns the Published sheet. */
  async function publishWithPasskey(
    context: BrowserContext,
    page: Page,
    stage: 'setting-up' | 'ready' | 'failed',
    tips: 'on' | 'off' = 'on'
  ) {
    await signIn(context, 'u1')
    await context.addCookies([
      { name: 'qt_passkey_tips', value: tips, url: BASE },
    ])
    await control(`/__passkey?user=u1&stage=${stage}`)
    await startDraft(page)
    await title(page).fill('The shelf')
    await typeInBody(page, 'It was a good shelf. Oak.')
    await expect(status(page)).toHaveText('Saved')
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    // Before publishing, the Tips row promises the share only where this
    // passkey writer can turn tips on here.
    const row = sheet.locator('.qt-write-publish__row-text')
    if (tips === 'off') {
      await expect(row).toHaveText('Not on for passkey accounts yet')
      await expect(sheet.getByText(/97\.5%/)).toHaveCount(0)
    } else
      await expect(row).toHaveText(
        'Off until you turn them on, right after publishing. You keep 97.5% of every tip. Stellar testnet. No cash value.'
      )
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible()
    return sheet
  }
  const turnOn = (sheet: Locator) =>
    sheet.getByRole('button', {
      name: /^(Turn on tips|Preparing…|Approve with passkey)$/,
    })
  const store = (page: Page) =>
    page.evaluate(
      () =>
        (
          window as unknown as {
            __turnOnTips: { runs: number; retries: number; state: string }
          }
        ).__turnOnTips
    )
  const setTips = (page: Page, state: string) =>
    page.evaluate(
      (state) =>
        (
          window as unknown as { __setTurnOnTips: (s: string) => void }
        ).__setTurnOnTips(state),
      state
    )

  test('where passkey writers cannot turn tips on yet: one line, no button, no wallet', async ({
    context,
    page,
  }) => {
    const sheet = await publishWithPasskey(context, page, 'ready', 'off')
    await expect(
      sheet.getByText('Tips are not on for passkey accounts yet.', {
        exact: true,
      })
    ).toBeVisible()
    // No share is promised where tips cannot be turned on.
    await expect(sheet.getByText(/97\.5%/)).toHaveCount(0)
    await expect(turnOn(sheet)).toHaveCount(0)
    await expect(sheet.getByText(/wallet|receiving address/i)).toHaveCount(0)
    await expect(
      sheet.getByRole('button', { name: 'Go to your article' })
    ).toBeVisible()
  })

  test('the account opening: the button waits and a tap opens nothing', async ({
    context,
    page,
  }) => {
    const sheet = await publishWithPasskey(context, page, 'setting-up')
    await expect(
      sheet.getByText(
        'Your account is opening. Tips can be turned on in a moment.'
      )
    ).toBeVisible()
    await expect(turnOn(sheet)).toHaveAttribute('aria-disabled', 'true')
    await settle(page)
    // A finger can still tap it: nothing opens.
    const waiting = await centre(turnOn(sheet))
    await page.mouse.click(waiting.x, waiting.y)
    expect((await store(page)).runs).toBe(0)
    // The account opens: the same button becomes usable.
    await control('/__passkey?user=u1&stage=ready')
    await expect(turnOn(sheet)).not.toHaveAttribute('aria-disabled', 'true')
  })

  test('Turn on tips asks for the request; a tap while preparing opens nothing; then one approval, checking, On, with the network', async ({
    context,
    page,
  }) => {
    const sheet = await publishWithPasskey(context, page, 'ready')
    // Showing the block asks for nothing: the first press does.
    await expect(turnOn(sheet)).toHaveText('Turn on tips')
    expect(await store(page)).toMatchObject({
      state: 'idle',
      runs: 0,
      retries: 0,
    })
    // The offer says the network it is on.
    await expect(
      sheet.getByText('Stellar testnet. No cash value.', { exact: true })
    ).toBeVisible()
    await settle(page)
    await turnOn(sheet).click()
    expect((await store(page)).retries).toBe(1)
    await expect(turnOn(sheet)).toHaveText('Preparing…')
    await expect(
      sheet.getByText('Preparing the request for your passkey.')
    ).toBeVisible()
    await settle(page)
    const checking = await centre(turnOn(sheet))
    await page.mouse.click(checking.x, checking.y)
    expect((await store(page)).runs).toBe(0)
    await setTips(page, 'ready')
    await expect(
      sheet.getByText(
        'Ready. Your passkey approves one thing: register “The shelf” for tips. Stellar testnet. No money moves.'
      )
    ).toBeVisible()
    await expect(turnOn(sheet)).toHaveText('Approve with passkey')
    await settle(page)
    await turnOn(sheet).click()
    expect((await store(page)).runs).toBe(1)
    await expect(
      sheet.getByText(
        'Turning on tips. Your passkey approves one thing: register “The shelf” for tips. Stellar testnet. No money moves.'
      )
    ).toBeVisible()
    await setTips(page, 'confirming')
    await expect(
      sheet.getByText('Checking that tips are on. This can take a minute.')
    ).toBeVisible()
    await setTips(page, 'on')
    await expect(
      sheet.getByText('Tips: On. You keep 97.5% of every tip.')
    ).toBeVisible()
    // The share, with the network it is on.
    await expect(
      sheet.getByText('Stellar testnet. No cash value.', { exact: true })
    ).toBeVisible()
    await expect(turnOn(sheet)).toHaveCount(0)
    await expect(sheet.getByText(/wallet/i)).toHaveCount(0)
  })

  test('no connection after the press: said plainly, no button; the block comes back by itself', async ({
    context,
    page,
  }) => {
    await context.addCookies([
      { name: 'qt_passkey_offline', value: '1', url: BASE },
    ])
    const sheet = await publishWithPasskey(context, page, 'ready')
    // Reached without a press: nothing is said of a request.
    await expect(
      sheet.getByText('Tips are off for this article until you turn them on.')
    ).toBeVisible()
    await settle(page)
    await turnOn(sheet).click()
    await expect(turnOn(sheet)).toHaveText('Preparing…')
    // No answer within the bound, and no connection.
    await expect(
      sheet.getByText(
        'No connection right now. Tips can be turned on when it is back. Your article stays published.'
      )
    ).toBeVisible({ timeout: 12_000 })
    await expect(turnOn(sheet)).toHaveCount(0)
    expect((await store(page)).runs).toBe(0)
    // The connection is back and the answer arrives: the block goes on.
    await context.clearCookies({ name: 'qt_passkey_offline' })
    await setTips(page, 'ready')
    await expect(turnOn(sheet)).toHaveText('Approve with passkey')
    await expect(sheet.getByText(/No connection/)).toHaveCount(0)
  })

  test('a reload while the network confirms: checking at once, never tips off or a usable button, then On', async ({
    context,
    page,
  }) => {
    await publishWithPasskey(context, page, 'ready')
    const articleId = (await account()).articles[0]!._id
    // Approved and sent before the reload; the network confirms 4 s later.
    await control(`/__chain?confirmMs=4000&sent=${articleId}`)
    // Everything the Tips row says, and whether a usable Turn on tips is
    // there, from the first paint after the reload.
    await page.addInitScript(() => {
      const seen = { words: [] as string[], usable: false }
      ;(window as unknown as { __tipsSeen: typeof seen }).__tipsSeen = seen
      const look = () => {
        for (const row of document.querySelectorAll(
          '.qt-write-publish__row-text'
        ))
          if (row.textContent && !seen.words.includes(row.textContent))
            seen.words.push(row.textContent)
        for (const button of document.querySelectorAll('button'))
          if (
            button.textContent?.trim() === 'Turn on tips' &&
            button.getAttribute('aria-disabled') !== 'true'
          )
            seen.usable = true
      }
      new MutationObserver(look).observe(document, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
      })
    })
    await page.reload()
    await expect(page.getByText('This article is published.')).toBeVisible()
    await expect(
      page.getByText('Checking that tips are on. This can take a minute.')
    ).toBeVisible()
    await expect(
      page.getByText('Tips: On. You keep 97.5% of every tip.')
    ).toBeVisible({ timeout: 10_000 })
    const seen = await page.evaluate(
      () =>
        (
          window as unknown as {
            __tipsSeen: { words: string[]; usable: boolean }
          }
        ).__tipsSeen
    )
    expect(seen.words).toEqual([
      'Checking that tips are on. This can take a minute.',
      'Tips: On. You keep 97.5% of every tip.',
    ])
    expect(seen.usable).toBe(false)
    // Nothing was asked again.
    expect(await store(page)).toMatchObject({ runs: 0, retries: 0 })
  })

  test('a passkey prompt that ended unused, opened by itself or by the writer: one line says so, and one press opens it again', async ({
    context,
    page,
  }) => {
    const sheet = await publishWithPasskey(context, page, 'ready')
    const unused = sheet.getByText(
      'The passkey was not used, so nothing was sent. Your passkey approves one thing: register “The shelf” for tips. Stellar testnet. No money moves.'
    )
    await settle(page)
    await turnOn(sheet).click()
    // The request is prepared, and its prompt opens from the same press.
    await setTips(page, 'approving')
    // It ends unused: the request is held again.
    await setTips(page, 'ready')
    await expect(unused).toBeVisible()
    await expect(turnOn(sheet)).toHaveText('Approve with passkey')
    // The writer's own press opens it; it ends unused again: the same.
    await settle(page)
    await turnOn(sheet).click()
    expect((await store(page)).runs).toBe(1)
    await expect(
      sheet.getByText(/^Turning on tips\. Your passkey approves one thing/)
    ).toBeVisible()
    await expect(unused).toHaveCount(0)
    await setTips(page, 'ready')
    await expect(unused).toBeVisible()
    // One press opens it again; no new request is asked for.
    await settle(page)
    await turnOn(sheet).click()
    expect(await store(page)).toMatchObject({ runs: 2, retries: 1 })
    await expect(
      sheet.getByText(/^Turning on tips\. Your passkey approves one thing/)
    ).toBeVisible()
    await expect(unused).toHaveCount(0)
  })

  for (const gap of [120, 300, 450] as const)
    test(`a double tap (${gap} ms) on Approve with passkey after a refusal never presses Go to your article`, async ({
      context,
      page,
    }, info) => {
      await page.setViewportSize({ width: 320, height: 568 })
      await page.addInitScript(() => {
        const set = () => {
          document.documentElement.style.fontSize = '200%'
        }
        if (document.documentElement) set()
        addEventListener('DOMContentLoaded', set)
      })
      const sheet = await publishWithPasskey(context, page, 'ready')
      await page.evaluate(() => {
        const w = window as unknown as { __setTurnOnTips: (s: string) => void }
        const set = w.__setTurnOnTips
        // Mirror approvePasskeyRequest's 500 ms hold on an instant refusal.
        w.__setTurnOnTips = (s) => {
          set(s)
          if (s === 'approving') setTimeout(() => set('ready'), 500)
        }
        set('ready')
      })
      const button = sheet.getByRole('button', {
        name: 'Approve with passkey',
        exact: true,
      })
      await expect(button).toBeVisible()
      const tapAt = async (x: number, y: number) => {
        if (info.project.use.hasTouch) await page.touchscreen.tap(x, y)
        else await page.mouse.click(x, y)
      }
      // First try puts the longer unused line above the button.
      await settle(page)
      await button.scrollIntoViewIfNeeded()
      const first = await centre(button)
      await tapAt(first.x, first.y)
      const unused = sheet.getByText(/The passkey was not used/)
      await expect(unused).toBeVisible()
      await expect(button).toBeVisible()
      await settle(page)
      // On the second try the row keeps its room during the 500 ms press so
      // "Go to your article" never slides up under the finger, even past the
      // 400 ms settling guard.
      await button.scrollIntoViewIfNeeded()
      const at = await centre(button)
      await countPresses(page)
      await watchTouches(page, 'Go to your article')
      await tapAt(at.x, at.y)
      await page.waitForTimeout(gap)
      await tapAt(at.x, at.y)
      const second = await twoTouches(page, gap)
      expect(second.on).toBe('Approve with passkey')
      expect(second.moved).toBeGreaterThanOrEqual(-1)
      await expect(unused).toBeVisible()
      await expect(button).toBeVisible()
      if (second.gap < 400) expect(await presses(page)).toBe(1)
      expect((await store(page)).runs).toBe(2)
      await expect(page).toHaveURL(/\/write\//)
      await expect(sheet).toBeVisible()
    })

  test('no connection while the approval is being sent: never said to be sent; the block goes on when it is back', async ({
    context,
    page,
  }) => {
    const sheet = await publishWithPasskey(context, page, 'ready')
    await settle(page)
    await turnOn(sheet).click()
    await setTips(page, 'ready')
    await settle(page)
    await turnOn(sheet).click()
    await context.addCookies([
      { name: 'qt_passkey_offline', value: '1', url: BASE },
    ])
    await setTips(page, 'sending')
    await expect(
      sheet.getByText(
        'No connection right now. Whether tips are on shows when it is back. Your article stays published.'
      )
    ).toBeVisible({ timeout: 12_000 })
    await expect(sheet.getByText(/was sent/)).toHaveCount(0)
    await expect(turnOn(sheet)).toHaveAttribute('aria-disabled', 'true')
    await context.clearCookies({ name: 'qt_passkey_offline' })
    await setTips(page, 'confirming')
    await expect(
      sheet.getByText('Checking that tips are on. This can take a minute.')
    ).toBeVisible()
    await expect(sheet.getByText(/No connection/)).toHaveCount(0)
  })

  test('no connection while the network confirms: said plainly with the request still sent; On when it is back', async ({
    context,
    page,
  }) => {
    const sheet = await publishWithPasskey(context, page, 'ready')
    await settle(page)
    await turnOn(sheet).click()
    await setTips(page, 'ready')
    await settle(page)
    await turnOn(sheet).click()
    await context.addCookies([
      { name: 'qt_passkey_offline', value: '1', url: BASE },
    ])
    await setTips(page, 'confirming')
    await expect(
      sheet.getByText('Checking that tips are on. This can take a minute.')
    ).toBeVisible()
    // No answer within the bound, and no connection.
    await expect(
      sheet.getByText(
        'No connection right now. Your request was sent, and whether tips are on shows when it is back. Your article stays published.'
      )
    ).toBeVisible({ timeout: 12_000 })
    // Nothing to press: the request is still with the network.
    await expect(turnOn(sheet)).toHaveAttribute('aria-busy', 'true')
    await expect(turnOn(sheet)).toHaveAttribute('aria-disabled', 'true')
    await expect(sheet.getByRole('button', { name: 'Try again' })).toHaveCount(
      0
    )
    expect((await store(page)).runs).toBe(1)
    // The connection is back and the network answers.
    await context.clearCookies({ name: 'qt_passkey_offline' })
    await setTips(page, 'on')
    await expect(
      sheet.getByText('Tips: On. You keep 97.5% of every tip.')
    ).toBeVisible()
    await expect(sheet.getByText(/No connection/)).toHaveCount(0)
  })

  test('an answer for another article, author or title: nothing is asked, and no button', async ({
    context,
    page,
  }) => {
    await context.addCookies([
      { name: 'qt_passkey_article', value: 'mismatch', url: BASE },
    ])
    const sheet = await publishWithPasskey(context, page, 'ready')
    await expect(
      sheet.getByText(
        'This article could not be checked, so nothing was approved. Your article stays published.'
      )
    ).toBeVisible()
    await expect(turnOn(sheet)).toHaveCount(0)
    expect(await store(page)).toMatchObject({ runs: 0, retries: 0 })
    await context.clearCookies({ name: 'qt_passkey_article' })
  })

  test('the account did not open: Try again; refused, the line says later and the button goes', async ({
    context,
    page,
  }) => {
    const sheet = await publishWithPasskey(context, page, 'failed')
    await expect(
      sheet.getByText(
        'Your account did not open. Your article is live; tips can wait.'
      )
    ).toBeVisible()
    await control('/__passkey?retry=0')
    await press(page, sheet.getByRole('button', { name: 'Try again' }))
    await expect(
      sheet.getByText('Try again later. Your article stays published.')
    ).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Try again' })).toHaveCount(
      0
    )
    expect((await account()).articles[0]!.published).toBe(true)
  })
})

/**
 * Stands in for a phone's on-screen keyboard, which a test browser does not
 * have: the page's visual viewport as iOS Safari reports it, shorter than
 * the layout viewport and moved down by `offsetTop`, with its `resize`
 * event. `keyboard(page, null)` puts it away.
 */
async function fakeKeyboard(page: Page) {
  await page.addInitScript(() => {
    const viewport = new EventTarget()
    const now = {
      height: null as number | null,
      offsetTop: 0,
      scale: 1,
    }
    const height = () => now.height ?? window.innerHeight
    Object.defineProperties(viewport, {
      height: { get: height },
      width: {
        get: () => document.documentElement.clientWidth / now.scale,
      },
      offsetTop: { get: () => now.offsetTop },
      offsetLeft: { get: () => 0 },
      pageTop: { get: () => window.scrollY + now.offsetTop },
      pageLeft: { get: () => window.scrollX },
      scale: { get: () => now.scale },
    })
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      get: () => viewport,
    })
    ;(window as unknown as { __keyboard: unknown }).__keyboard = (
      covers: number | null,
      offsetTop: number,
      scale: number
    ) => {
      now.height = covers === null ? null : window.innerHeight - covers
      now.offsetTop = offsetTop
      now.scale = scale
      viewport.dispatchEvent(new Event('resize'))
    }
  })
}
/** The fake visual viewport: `covers` px of the layout viewport's foot
 * hidden (a keyboard), `offsetTop` its top, `scale` a pinch (the visible
 * part narrower by the same factor). A browser test cannot set the
 * browser's page zoom (a scale above 1 with both widths equal); the units
 * in scripts/write/viewport-fit.test.ts stand in for it. */
const keyboard = (
  page: Page,
  covers: number | null,
  offsetTop = 0,
  scale = 1
) =>
  page.evaluate(
    ([c, o, z]) =>
      (
        window as unknown as {
          __keyboard: (c: number | null, o: number, z: number) => void
        }
      ).__keyboard(c, o, z),
    [covers, offsetTop, scale] as const
  )
/** A box's top and bottom on the screen. */
const span = (target: Locator) =>
  target.evaluate((node) => {
    const { top, bottom } = node.getBoundingClientRect()
    return { top, bottom }
  })
/** The caret's line on the screen. */
const caretSpan = (page: Page) =>
  page.evaluate(() => {
    const range = window.getSelection()!.getRangeAt(0)
    const { top, bottom } =
      range.getClientRects()[0] ?? range.getBoundingClientRect()
    return { top, bottom }
  })
const forty = Array.from({ length: 40 }, (_, i) => `Line ${i + 1}.`)

test.describe('a writer who scrolls away from the caret', () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
    'base64'
  )
  const sixty = Array.from({ length: 60 }, (_, i) => `Row ${i + 1} is here.`)
  /** The caret's line has followed the last key. */
  const followed = (page: Page) =>
    page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done))
        )
    )
  /** The page rests: a wheel and a finger go on for some frames. */
  const rests = async (page: Page) => {
    let was = NaN
    await expect
      .poll(
        async () => {
          const before = was
          was = await page.evaluate(() => window.scrollY)
          return was === before
        },
        { intervals: [150] }
      )
      .toBe(true)
    return was
  }
  /** The page goes up, by a finger where the screen has touch. */
  const up = async (page: Page, touch: boolean) => {
    if (!touch) {
      await page.mouse.move(200, 300)
      return page.mouse.wheel(0, -700)
    }
    // Each step sent by itself: a gesture made by the browser moves nothing in
    // Chromium on Linux. The finger stays inside the screen, and rests at the
    // end, so the page does not glide on.
    const cdp = await page.context().newCDPSession(page)
    const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', y: number) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: type === 'touchEnd' ? [] : [{ x: 195, y }],
      })
    const from = 120
    const to = 700
    await send('touchStart', from)
    for (let y = from + 29; y <= to; y += 29) await send('touchMove', y)
    await page.waitForTimeout(100)
    await send('touchMove', to)
    await send('touchEnd', to)
  }
  const byFinger = (info: { project: { name: string } }) =>
    info.project.name === 'chromium-390'
  /** The caret's line. Beside a picture, or its mark, a caret has no box: the
   * line is its block's. */
  const caretLine = (page: Page) =>
    page.evaluate(() => {
      const selection = getSelection()!
      const box = selection.getRangeAt(0).getClientRects()[0]
      const node = selection.focusNode!
      const block = node instanceof Element ? node : node.parentElement!
      const line = box?.height ? box : block.getBoundingClientRect()
      return { top: line.top, bottom: line.bottom }
    })
  /** Whether the caret's line is in the window at all. */
  const caretInView = async (page: Page) => {
    const { top, bottom } = await caretLine(page)
    return bottom > 0 && top < page.viewportSize()!.height
  }
  const start = async (page: Page) => {
    // Pictures are for a signed-in writer.
    await signIn(page.context(), 'u1')
    await startDraft(page)
    await typeInBody(page, sixty.join('\n'))
    await expect(body(page)).toContainText('Row 60 is here.')
    await followed(page)
    expect(await caretInView(page)).toBe(true)
  }
  const upload = async (page: Page, kind: string) => {
    await control('/__hold?name=uploadIngress:issueTicket&on=1')
    await page.locator('input[type=file]').setInputFiles(
      kind === 'is refused'
        ? {
            name: 'torn.gif',
            mimeType: 'image/gif',
            buffer: Buffer.from('GIF89a, and no more'),
          }
        : { name: 'shelf.png', mimeType: 'image/png', buffer: png }
    )
    await expect(page.getByText(/Adding the picture/)).toHaveCount(1)
    await page.keyboard.type(' And on.')
    await followed(page)
  }

  /** A picture of some height, chosen; it stays on its way until `lands`. */
  const choose = async (page: Page) => {
    await control('/__hold?name=uploadIngress:issueTicket&on=1')
    const url = await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 900
      canvas.height = 600
      canvas.getContext('2d')!.fillRect(0, 0, 900, 600)
      return canvas.toDataURL('image/png')
    })
    await page.locator('input[type=file]').setInputFiles({
      name: 'wall.png',
      mimeType: 'image/png',
      buffer: Buffer.from(url.split(',')[1]!, 'base64'),
    })
    await expect(page.getByText(/Adding the picture/)).toHaveCount(1)
    await followed(page)
  }
  const lands = async (page: Page) => {
    await control('/__hold?name=uploadIngress:issueTicket&on=0')
    const picture = body(page).locator('figure img')
    await expect(picture).toHaveCount(1)
    await expect
      .poll(() => picture.evaluate((node) => node.clientHeight))
      .toBeGreaterThan(100)
    await expect(page.getByText(/Adding the picture/)).toHaveCount(0)
    await page.waitForTimeout(400)
  }
  /** The caret's line stands between the bars. */
  const betweenBars = async (page: Page) => {
    const caret = await caretLine(page)
    return (
      caret.top >= (await span(page.locator('.qt-write__top'))).bottom &&
      caret.bottom <= (await span(page.locator('.qt-write__toolbar'))).top
    )
  }
  /** Row `n` low on the screen, over the tools, and the caret in its words: a
   * picture chosen there parts the row, and the caret's line goes under it. */
  const tapLow = async (page: Page, n: number) => {
    const row = body(page).locator('p').nth(n)
    await row.evaluate((node) => {
      const tools = document.querySelector('.qt-write__toolbar')!
      window.scrollBy(
        0,
        node.getBoundingClientRect().bottom -
          tools.getBoundingClientRect().top +
          16
      )
    })
    await rests(page)
    await row.click()
    for (let i = 0; i < 4; i++)
      await page.keyboard.press('ArrowLeft', { delay: 30 })
    await followed(page)
    expect(await betweenBars(page)).toBe(true)
  }

  for (const place of ['at the end', 'in the middle'])
    test(`who does not: a picture chosen ${place} lands, with no key and no scroll, and the caret’s line is between the bars`, async ({
      page,
    }) => {
      await start(page)
      if (place === 'in the middle') await tapLow(page, 30)
      await choose(page)
      await page.waitForTimeout(400)
      await lands(page)
      expect(await betweenBars(page)).toBe(true)
    })

  for (const then of ['nothing', 'the page to its line'])
    test(`who does not: a tap shakes and moves ${then}, and the picture lands with the caret’s line between the bars`, async ({
      page,
    }) => {
      await start(page)
      await tapLow(page, 30)
      await body(page).evaluate((node, moves) => {
        const send = (type: string) =>
          node.dispatchEvent(new Event(type, { bubbles: true }))
        send('touchmove')
        if (!moves) return
        // As a phone's browser does when its keyboard comes up.
        send('pointerup')
        window.scrollBy(0, 24)
      }, then !== 'nothing')
      await page.waitForTimeout(200)
      await choose(page)
      await lands(page)
      expect(await betweenBars(page)).toBe(true)
    })

  test('and then moves the caret without a key: its line is between the bars', async ({
    page,
  }, info) => {
    await start(page)
    await tapLow(page, 50)
    await up(page, byFinger(info))
    await rests(page)
    expect(await caretInView(page)).toBe(false)
    await page.evaluate(() =>
      getSelection()!.modify('move', 'backward', 'line')
    )
    await followed(page)
    expect(await betweenBars(page)).toBe(true)
  })

  test('a little, with the line still on the screen: the picture lands, and the page stays', async ({
    page,
  }, info) => {
    test.skip(byFinger(info), 'a wheel’s small step')
    await start(page)
    await tapLow(page, 30)
    await choose(page)
    await page.mouse.move(200, 300)
    await page.mouse.wheel(0, -40)
    await rests(page)
    expect(await caretInView(page)).toBe(true)
    await lands(page)
    expect(await caretInView(page)).toBe(false)
  })

  test('who does not, with the on-screen keyboard up: the page keeps to a caret moved without a key, and to its line when a picture lands above', async ({
    page,
  }, info) => {
    test.skip(!info.project.use.hasTouch, 'a phone’s keyboard')
    await fakeKeyboard(page)
    await start(page)
    await body(page).locator('p').nth(20).click()
    await followed(page)
    await choose(page)
    await tapLow(page, 32)
    const before = await page.evaluate(() => window.scrollY)
    await keyboard(page, 336)
    await expect.poll(() => betweenBars(page)).toBe(true)
    // The page follows the keyboard for 700 ms, whatever moves the caret.
    await page.waitForTimeout(800)
    // The page moved by itself, to the line over the keyboard.
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(before)
    for (let line = 0; line < 5; line++) {
      await page.evaluate(() =>
        getSelection()!.modify('move', 'forward', 'line')
      )
      await followed(page)
      expect(await betweenBars(page)).toBe(true)
    }
    await lands(page)
    // Safari does not hold the text still when a picture lands above it. The
    // line can go under the tools there, until the next key.
    if (info.project.name.startsWith('webkit')) {
      await page.keyboard.type('!')
      await followed(page)
    }
    expect(await betweenBars(page)).toBe(true)
  })

  for (const kind of ['is in', 'is refused', 'is stopped'])
    for (const means of ['by hand', 'by another way'])
      test(`${means}, and the picture ${kind}: the page stays, and the next word brings the caret back`, async ({
        page,
      }, info) => {
        await start(page)
        await upload(page, kind)
        if (means === 'by hand') await up(page, byFinger(info))
        // As a scrollbar or a screen reader moves it: no wheel, no finger.
        else await page.evaluate(() => window.scrollBy(0, -700))
        await rests(page)
        expect(await caretInView(page)).toBe(false)
        const pictures = body(page).locator('figure img')
        if (kind === 'is stopped')
          // The press itself moves no page.
          await page
            .getByRole('button', { name: 'Stop' })
            .evaluate((button: HTMLElement) => button.click())
        else await control('/__hold?name=uploadIngress:issueTicket&on=0')
        await expect(page.getByText(/Adding the picture/)).toHaveCount(0)
        await expect(pictures).toHaveCount(kind === 'is in' ? 1 : 0)
        await page.waitForTimeout(400)
        expect(await caretInView(page)).toBe(false)
        await page.keyboard.type('!')
        await expect.poll(() => caretInView(page)).toBe(true)
        await expect(body(page)).toContainText('Row 60 is here. And on.!')
      })

  test('at once after a key, before the page has followed it: the page stays', async ({
    page,
  }, info) => {
    // A busy device: the frames asked for by the page wait.
    await page.addInitScript(() => {
      const real = window.requestAnimationFrame.bind(window)
      const cancel = window.cancelAnimationFrame.bind(window)
      const kept = new Map<number, FrameRequestCallback>()
      let next = -1
      const busy = window as unknown as { __busy: (on: boolean) => void }
      let on = false
      window.requestAnimationFrame = (frame) => {
        if (!on) return real(frame)
        kept.set(next, frame)
        return next--
      }
      window.cancelAnimationFrame = (id) => {
        if (!kept.delete(id)) cancel(id)
      }
      busy.__busy = (now) => {
        on = now
        if (on) return
        for (const frame of kept.values()) real(frame)
        kept.clear()
      }
    })
    const busy = (on: boolean) =>
      page.evaluate(
        (now) =>
          (window as unknown as { __busy: (on: boolean) => void }).__busy(now),
        on
      )
    await start(page)
    await busy(true)
    await page.keyboard.type('!')
    await expect(body(page)).toContainText('Row 60 is here.!')
    await up(page, byFinger(info))
    await rests(page)
    expect(await caretInView(page)).toBe(false)
    await busy(false)
    await followed(page)
    await page.waitForTimeout(400)
    expect(await caretInView(page)).toBe(false)
    // The next arrow key is theirs again.
    await page.keyboard.press('ArrowLeft')
    await expect.poll(() => caretInView(page)).toBe(true)
  })

  test('with the on-screen keyboard up: a scroll is left alone, and each word is typed over the keyboard', async ({
    page,
  }, info) => {
    test.skip(!info.project.use.hasTouch, 'a phone’s keyboard')
    await fakeKeyboard(page)
    await start(page)
    // In the middle of the draft: the page has room to move under the caret.
    await body(page).locator('p').nth(35).click()
    await keyboard(page, 336)
    const root = page.locator('.qt-write')
    await expect(root).toHaveAttribute('data-keyboard', '')
    const toolbar = page.locator('.qt-write__toolbar')
    const clear = async () =>
      (await caretSpan(page)).bottom <= (await span(toolbar)).top
    await expect.poll(clear).toBe(true)
    // Right after the keyboard came, while the page still follows it.
    await up(page, byFinger(info))
    await rests(page)
    await page.waitForTimeout(400)
    expect(await caretInView(page)).toBe(false)
    for (const word of [' Over', ' the', ' keys', ' and', ' on']) {
      await page.keyboard.type(word)
      await followed(page)
      expect(await clear()).toBe(true)
      expect(await caretInView(page)).toBe(true)
    }
  })
})

test.describe('the editor with the on-screen keyboard up', () => {
  test('the top bar and the toolbar stay in the visible part, the toolbar on the keyboard, the caret between them', async ({
    page,
  }, info) => {
    test.skip(!info.project.use.hasTouch, 'a phone’s keyboard')
    await fakeKeyboard(page)
    await startDraft(page)
    const root = page.locator('.qt-write')
    const bar = page.locator('.qt-write__top')
    const toolbar = page.locator('.qt-write__toolbar')
    await typeInBody(page, forty.join('\n'))
    // Without the keyboard both bars are where the styles put them.
    await expect(root).not.toHaveAttribute('data-keyboard')
    const height = page.viewportSize()!.height
    await expect
      .poll(async () => Math.round((await span(toolbar)).bottom))
      .toBeLessThanOrEqual(height)
    const covers = 300
    // The caret near the top of the page, then the keyboard comes up.
    await page.evaluate(() => window.scrollTo(0, 0))
    await body(page).locator('p').nth(2).click()
    await keyboard(page, covers)
    await expect(root).toHaveAttribute('data-keyboard', '')
    // The toolbar sits on the keyboard's edge.
    await expect
      .poll(async () => Math.round((await span(toolbar)).bottom))
      .toBe(height - covers)
    // Typing on: the caret stays between the bars.
    for (let i = 0; i < 14; i++) await page.keyboard.press('Enter')
    await page.keyboard.type('Below.')
    const caret = await caretSpan(page)
    expect(caret.bottom).toBeLessThanOrEqual((await span(toolbar)).top)
    expect(caret.top).toBeGreaterThanOrEqual((await span(bar)).bottom)
    // The page scrolled down: the top bar is still shown, and Close is
    // what a press at its centre reaches.
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
    expect((await span(bar)).top).toBeGreaterThanOrEqual(0)
    const at = (await page
      .getByRole('link', { name: 'Close the editor' })
      .boundingBox())!
    expect(
      await page.evaluate(
        ([x, y]) =>
          document
            .elementFromPoint(x, y)
            ?.closest('a')
            ?.getAttribute('aria-label') ?? null,
        [at.x + at.width / 2, at.y + at.height / 2] as const
      )
    ).toBe('Close the editor')
    // The visible part moved down the page, as iOS does: both bars follow.
    await keyboard(page, covers + 100, 100)
    await expect
      .poll(async () => Math.round((await span(bar)).top))
      .toBeGreaterThanOrEqual(100)
    await expect
      .poll(async () => Math.round((await span(toolbar)).bottom))
      .toBe(height - covers)
    // The keyboard goes: both bars go back.
    await keyboard(page, null)
    await expect(root).not.toHaveAttribute('data-keyboard')
    await expect
      .poll(async () => Math.round((await span(toolbar)).bottom))
      .toBeLessThanOrEqual(height)
    await expect(toolbar).not.toHaveAttribute('style', /translate/)
  })

  for (const moves of [0, 60])
    test(`the keyboard put away ${moves ? 'while the page scrolls itself down' : 'where the page stays'}: the top bar stays, one press on Publish opens its sheet, and a scroll down hides the bar`, async ({
      page,
    }, info) => {
      test.skip(!info.project.use.hasTouch, 'a phone’s keyboard')
      await fakeKeyboard(page)
      await startDraft(page)
      const root = page.locator('.qt-write')
      const header = page.locator('.qt-pushed__header')
      const drawnAt = () =>
        header.evaluate((node) => Math.round(node.getBoundingClientRect().top))
      await typeInBody(page, [...forty, ...forty].join('\n'))
      await page.evaluate(() => window.scrollTo(0, 0))
      await body(page).locator('p').nth(2).tap()
      await keyboard(page, 300)
      await expect(root).toHaveAttribute('data-keyboard', '')
      // Down in the draft, far from its end: the page follows the caret.
      for (let i = 0; i < 24; i++) await page.keyboard.press('ArrowDown')
      await expect(header).toHaveAttribute('data-hidden')
      expect(await drawnAt()).toBeGreaterThanOrEqual(0)
      // Where Publish stands in each frame from here on.
      await page.evaluate(() => {
        const publish = [
          ...document.querySelectorAll('.qt-pushed__header button'),
        ].find((button) => button.textContent === 'Publish')!
        const places: number[] = []
        Object.assign(window, { __places: places })
        const look = () => {
          const { top } = publish.getBoundingClientRect()
          if (places.at(-1) !== Math.round(top)) places.push(Math.round(top))
          requestAnimationFrame(look)
        }
        look()
      })
      // The keyboard's own key: the text loses the focus, the visible part
      // grows back, and the page may move under both.
      await page.evaluate(() => (document.activeElement as HTMLElement).blur())
      await keyboard(page, null)
      await expect(root).not.toHaveAttribute('data-keyboard')
      if (moves)
        await page.evaluate(
          (by) => window.scrollBy({ top: by, behavior: 'instant' }),
          moves
        )
      // Longer than its slide away.
      await page.waitForTimeout(400)
      expect(await drawnAt()).toBeGreaterThanOrEqual(0)
      // No press lands on a button that moved under it.
      expect(
        await page.evaluate(
          () => (window as unknown as { __places: number[] }).__places
        )
      ).toHaveLength(1)
      const publish = (await page
        .getByRole('button', { name: 'Publish' })
        .boundingBox())!
      await page.touchscreen.tap(
        publish.x + publish.width / 2,
        publish.y + publish.height / 2
      )
      const sheet = page.getByRole('dialog', { name: 'Publish' })
      await expect(sheet).toBeVisible()
      await settle(page)
      await page.keyboard.press('Escape')
      await expect(sheet).toHaveCount(0)
      // The sheet gave the focus back to Publish, which keeps the bar too.
      await page.evaluate(() => (document.activeElement as HTMLElement).blur())
      expect(await drawnAt()).toBeGreaterThanOrEqual(0)
      // The writer's own scroll down hides it, as on any page.
      await page.evaluate(() => {
        window.dispatchEvent(new Event('touchmove'))
        window.scrollBy({ top: 120, behavior: 'instant' })
      })
      await expect.poll(drawnAt).toBeLessThan(0)
    })

  test('the keyboard goes while the writer’s flick still glides down: the top bar leaves with it', async ({
    page,
  }, info) => {
    test.skip(!info.project.use.hasTouch, 'a phone’s keyboard')
    await fakeKeyboard(page)
    await startDraft(page)
    const header = page.locator('.qt-pushed__header')
    await typeInBody(page, [...forty, ...forty].join('\n'))
    await page.evaluate(() => window.scrollTo(0, 0))
    await body(page).locator('p').nth(2).tap()
    await keyboard(page, 300)
    await expect(page.locator('.qt-write')).toHaveAttribute('data-keyboard', '')
    const from = await page.evaluate(async () => {
      ;(document.activeElement as HTMLElement).blur()
      window.dispatchEvent(new Event('touchmove'))
      // The glide: it goes on after the keyboard has gone.
      const moved = new Promise((resolve) =>
        window.addEventListener('scroll', resolve, { once: true })
      )
      window.scrollBy({ top: 600, behavior: 'smooth' })
      await moved
      return window.scrollY
    })
    await keyboard(page, null)
    await expect(page.locator('.qt-write')).not.toHaveAttribute('data-keyboard')
    await expect
      .poll(() =>
        header.evaluate((node) => Math.round(node.getBoundingClientRect().top))
      )
      .toBeLessThan(0)
    const now = await page.evaluate(() => ({
      y: window.scrollY,
      end: document.documentElement.scrollHeight - window.innerHeight,
    }))
    // It was the glide, and not the page's end or a scroll before it.
    expect(now.y).toBeGreaterThan(from + 100)
    expect(now.y).toBeLessThan(now.end - 100)
  })

  test('under a status bar the top bar takes its inset once: its controls do not move when it sticks', async ({
    page,
  }, info) => {
    test.skip(!info.project.use.hasTouch, 'a phone’s status bar')
    await startDraft(page)
    // A phone's status bar, as the safe-area inset gives it.
    await page.addStyleTag({
      content: ':root { --qt-safe-top: 47px !important; }',
    })
    const close = page.getByRole('link', { name: 'Close the editor' })
    const bar = page.locator('.qt-write__top')
    // As loaded: the bar at the top, its controls below the status bar.
    await expect.poll(async () => Math.round((await span(bar)).top)).toBe(0)
    const atLoad = (await close.boundingBox())!.y
    expect(atLoad).toBeGreaterThanOrEqual(47)
    await typeInBody(page, forty.join('\n'))
    // The caret's line follows the last key in a later frame: the scroll
    // below is the writer's, after it.
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done))
        )
    )
    // Down the page the bar sticks where it was loaded: its controls, which
    // sit its own inset below its top, stay where they were.
    await page.evaluate(() => window.scrollTo(0, 400))
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(400)
    expect(Math.round((await span(bar)).top)).toBe(0)
  })

  /** A long draft kept on this device, then the desk, its screen's slide
   * made long (a slow phone): the editor mounts while it slides in. */
  async function openFromDesk(page: Page) {
    await startDraft(page)
    await title(page).fill('A long draft')
    await typeInBody(page, forty.join('\n'))
    await expect(status(page)).toHaveText('On this device')
    await page.waitForTimeout(400)
    await page.goto('/write')
    await page.addStyleTag({
      content:
        '.qt-pushed[data-arrived] { animation-duration: 1500ms !important; }',
    })
    // The fixture's links load a whole page; the application's links move
    // inside it, so the editor's screen slides in.
    await page.evaluate(() =>
      document.addEventListener(
        'click',
        (event) => {
          const link = (event.target as Element).closest('a')
          if (!link) return
          event.preventDefault()
          history.pushState({ __NA: true }, '', link.getAttribute('href'))
          window.dispatchEvent(new Event('qt-fixture:arrived'))
        },
        { capture: true, once: true }
      )
    )
    await page
      .getByRole('link', { name: /A long draft/ })
      .first()
      .click()
    await expect(page.locator('.qt-pushed[data-arrived]')).toHaveCount(1)
    await expect(page.locator('.qt-write__toolbar')).toBeVisible()
  }
  const slideDone = (page: Page) =>
    expect
      .poll(() =>
        page.evaluate(
          () =>
            document
              .querySelector('.qt-pushed')
              ?.getAnimations()
              .filter((a) => a.playState === 'running').length ?? 0
        )
      )
      .toBe(0)

  test('a long draft opened from the desk: once its screen has slid in, both bars are where the styles put them', async ({
    page,
  }) => {
    await openFromDesk(page)
    await slideDone(page)
    // No input after the slide: nothing else would correct a stale fit.
    await page.waitForTimeout(300)
    await expect(page.locator('.qt-write')).not.toHaveAttribute('data-keyboard')
    const toolbar = page.locator('.qt-write__toolbar')
    const height = page.viewportSize()!.height
    const box = await span(toolbar)
    expect(Math.round(box.bottom)).toBeLessThanOrEqual(height)
    expect(box.top).toBeGreaterThan(height / 2)
    expect(
      await toolbar.evaluate((node) => (node as HTMLElement).style.transform)
    ).toBe('')
    expect(
      await page
        .locator('.qt-write__top')
        .evaluate((node) => (node as HTMLElement).style.transform)
    ).toBe('')
  })

  test('a long draft opened from the desk, a tap into the text as it slides in, then the keyboard: the bars fit it', async ({
    page,
  }, info) => {
    test.skip(!info.project.use.hasTouch, 'a phone’s keyboard')
    await fakeKeyboard(page)
    await openFromDesk(page)
    // During the slide: the tap, and the keyboard coming up.
    await body(page).locator('p').nth(3).click()
    const covers = 300
    await keyboard(page, covers)
    await slideDone(page)
    const height = page.viewportSize()!.height
    const toolbar = page.locator('.qt-write__toolbar')
    const bar = page.locator('.qt-write__top')
    await expect(page.locator('.qt-write')).toHaveAttribute('data-keyboard', '')
    await expect
      .poll(async () => Math.round((await span(toolbar)).bottom))
      .toBe(height - covers)
    await expect
      .poll(async () => Math.round((await span(bar)).top))
      .toBeGreaterThanOrEqual(0)
    const caret = await caretSpan(page)
    expect(caret.bottom).toBeLessThanOrEqual((await span(toolbar)).top)
    expect(caret.top).toBeGreaterThanOrEqual((await span(bar)).bottom)
  })

  test('320 px wide with the keyboard up: both bars fit the width, every control on the screen', async ({
    browserName,
    page,
  }, info) => {
    test.skip(
      browserName !== 'webkit' || !info.project.use.hasTouch,
      'the narrowest phone, in Safari’s engine'
    )
    await page.setViewportSize({ width: 320, height: 568 })
    await fakeKeyboard(page)
    await startDraft(page)
    await typeInBody(page, forty.slice(0, 12).join('\n'))
    await keyboard(page, 260)
    await expect(page.locator('.qt-write')).toHaveAttribute('data-keyboard', '')
    const toolbar = page.locator('.qt-write__toolbar')
    await expect
      .poll(async () => Math.round((await span(toolbar)).bottom))
      .toBe(568 - 260)
    const controls = [
      page.getByRole('link', { name: 'Close the editor' }),
      page.getByRole('button', { name: 'Read it' }),
      page.getByRole('button', { name: 'Publish' }),
      ...(await toolbar.getByRole('button').all()),
    ]
    // Each control inside the screen above the keyboard, once the top bar
    // has slid back in.
    const inside = async (control: Locator) => {
      const box = (await control.boundingBox())!
      return (
        box.x >= 0 &&
        box.x + box.width <= 320 &&
        box.y >= 0 &&
        box.y + box.height <= 568 - 260
      )
    }
    for (const control of controls)
      await expect.poll(() => inside(control)).toBe(true)
    const overflow = await horizontalOverflow(page)
    expect(overflow.offenders).toEqual([])
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.width)
  })

  test('a phone on its side with the keyboard up: the toolbar goes; the top bar stays pinned only while two lines fit under it; the caret’s line stays in view; both come back with the room', async ({
    page,
  }, info) => {
    test.skip(!info.project.use.hasTouch, 'a phone’s keyboard')
    await fakeKeyboard(page)
    await startDraft(page)
    const root = page.locator('.qt-write')
    const bar = page.locator('.qt-write__top')
    const toolbar = page.locator('.qt-write__toolbar')
    await typeInBody(page, forty.join('\n'))
    await body(page).locator('p').nth(20).click()
    // Upright, the keyboard up: both bars, the toolbar on the keyboard.
    const upright = page.viewportSize()!
    await keyboard(page, 336)
    await expect(root).toHaveAttribute('data-keyboard', '')
    await expect(root).not.toHaveAttribute('data-unpinned')
    await expect(toolbar).toBeVisible()
    await expect
      .poll(async () => Math.round((await span(toolbar)).bottom))
      .toBe(upright.height - 336)
    // Turned on its side.
    await page.setViewportSize({
      width: upright.height,
      height: upright.width,
    })
    const side = upright.width
    // The room the top bar and two lines of the text take, as drawn.
    const least = await root.evaluate((node) => {
      const top = node.querySelector<HTMLElement>('.qt-write__top')!
      const line = parseFloat(
        getComputedStyle(node.querySelector('.qt-write__body p')!).lineHeight
      )
      return Math.ceil(top.offsetHeight + 2 * line + 2 * 8)
    })
    // Room for the top bar and two lines, not for the toolbar too: the
    // toolbar goes, the top bar stays pinned with its controls.
    const roomy = least + 4
    await keyboard(page, side - roomy)
    await expect(root).toHaveAttribute('data-no-tools', '')
    await expect(root).not.toHaveAttribute('data-unpinned')
    await expect(toolbar).toBeHidden()
    await expect
      .poll(async () => Math.round((await span(bar)).top))
      .toBeGreaterThanOrEqual(0)
    await expect(page.getByRole('button', { name: 'Publish' })).toBeVisible()
    for (let i = 0; i < 3; i++) await page.keyboard.press('Enter')
    await page.keyboard.type('Pinned.')
    await expect
      .poll(async () => {
        const caret = await caretSpan(page)
        return caret.top >= (await span(bar)).bottom && caret.bottom <= roomy
      })
      .toBe(true)
    // Safari's address, tab and form bars and the keyboard leave 65: the
    // line the writer types comes first. The top bar is not pinned.
    await keyboard(page, side - 65)
    await expect(root).toHaveAttribute('data-unpinned', '')
    await expect
      .poll(() => bar.evaluate((node) => getComputedStyle(node).position))
      .toBe('relative')
    for (let line = 0; line < 4; line++) {
      await page.keyboard.press('Enter')
      await page.keyboard.type(`Short room ${line}.`)
      // Every line typed is in the 65 that show, with nothing over it.
      await expect
        .poll(async () => {
          const caret = await caretSpan(page)
          const top = await span(bar)
          return (
            caret.top >= 0 &&
            caret.bottom <= 65 &&
            (top.bottom <= caret.top || top.top >= caret.bottom)
          )
        })
        .toBe(true)
    }
    // The keyboard goes: the top bar is pinned again, the toolbar back
    // where the styles put it.
    await keyboard(page, null)
    await expect(root).not.toHaveAttribute('data-keyboard')
    await expect(root).not.toHaveAttribute('data-no-tools')
    await expect(root).not.toHaveAttribute('data-unpinned')
    await expect(toolbar).toBeVisible()
    await expect
      .poll(async () => Math.round((await span(toolbar)).bottom))
      .toBeLessThanOrEqual(side)
    // Upright again with the keyboard: the toolbar is back on it.
    await page.setViewportSize(upright)
    await keyboard(page, 336)
    await expect(root).not.toHaveAttribute('data-no-tools')
    await expect(root).not.toHaveAttribute('data-unpinned')
    await expect(toolbar).toBeVisible()
    await expect
      .poll(async () => Math.round((await span(toolbar)).bottom))
      .toBe(upright.height - 336)
  })

  test('on its side with the keyboard down and the browser’s bars over the page’s top: the top bar is pinned below them', async ({
    page,
  }, info) => {
    test.skip(!info.project.use.hasTouch, 'a phone’s browser bars')
    await fakeKeyboard(page)
    await startDraft(page)
    const bar = page.locator('.qt-write__top')
    await typeInBody(page, forty.join('\n'))
    const upright = page.viewportSize()!
    await page.setViewportSize({ width: upright.height, height: upright.width })
    // The visible part starts 44 below the page's top (Safari's tab bar)
    // and ends 30 above its foot: no keyboard.
    await keyboard(page, 74, 44)
    await page.evaluate(() => window.scrollTo(0, 600))
    await expect.poll(async () => Math.round((await span(bar)).top)).toBe(44)
    await expect(page.locator('.qt-write')).not.toHaveAttribute('data-keyboard')
    // The browser's bars gone: the top bar is back at the top.
    await keyboard(page, null)
    await expect.poll(async () => Math.round((await span(bar)).top)).toBe(0)
  })

  test('the room for two lines is counted in the caret’s block: a heading’s taller lines take the toolbar away first', async ({
    page,
  }, info) => {
    test.skip(!info.project.use.hasTouch, 'a phone’s keyboard')
    await fakeKeyboard(page)
    await startDraft(page)
    const root = page.locator('.qt-write')
    await typeInBody(page, 'A paragraph.\nA heading')
    await page.getByRole('button', { name: 'Text style' }).click()
    await page.getByRole('menuitem', { name: 'Heading', exact: true }).click()
    const heading = body(page).locator('h2')
    await expect(heading).toHaveText('A heading')
    // The design's heading lines are about a paragraph's; a taller one here
    // shows which block the fit reads.
    await page.addStyleTag({
      content: '.qt-write__body h2 { line-height: 4rem; }',
    })
    const room = await root.evaluate((node) => {
      const line = (selector: string) =>
        parseFloat(getComputedStyle(node.querySelector(selector)!).lineHeight)
      const tall = (selector: string) =>
        node.querySelector<HTMLElement>(selector)!.offsetHeight
      return {
        bar: tall('.qt-write__top'),
        toolbar: tall('.qt-write__toolbar'),
        p: line('.qt-write__body p'),
        h2: line('.qt-write__body h2'),
      }
    })
    expect(room.h2).toBeGreaterThan(room.p + 2)
    // Enough for two lines of a paragraph under both bars, not for two of
    // the heading.
    const visible = Math.ceil(room.bar + room.toolbar + 2 * room.p + 16) + 1
    await heading.click()
    await keyboard(page, page.viewportSize()!.height - visible)
    await expect(root).toHaveAttribute('data-no-tools', '')
    await body(page).locator('p').first().click()
    await expect(root).not.toHaveAttribute('data-no-tools')
    await heading.click()
    await expect(root).toHaveAttribute('data-no-tools', '')
  })

  test('with the keyboard up, the first tap on Text style opens it upward and leaves the caret, the keyboard and the page where they are', async ({
    page,
  }, info) => {
    test.skip(!info.project.use.hasTouch, 'a phone’s keyboard')
    await fakeKeyboard(page)
    await startDraft(page)
    await typeInBody(page, forty.join('\n'))
    // The caret in the middle of the text, the keyboard up.
    await body(page).evaluate((node) => {
      const line = node.querySelectorAll('p')[20]!.firstChild!
      getSelection()!.collapse(line, 3)
    })
    await keyboard(page, 336)
    await page.waitForTimeout(300)
    const before = await page.evaluate(() => ({
      y: window.scrollY,
      caret: getSelection()!.focusOffset,
      line: getSelection()!.focusNode!.textContent,
    }))
    const trigger = page.getByRole('button', { name: 'Text style' })
    await trigger.tap()
    const menu = page.getByRole('menu', { name: 'Text style' })
    await expect(menu).toBeVisible()
    // Upward: the whole list above the button.
    const [list, button] = await Promise.all([span(menu), span(trigger)])
    expect(list.bottom).toBeLessThanOrEqual(button.top)
    // The text keeps focus (a phone keeps its keyboard), the caret and the
    // page stay.
    expect(
      await page.evaluate(() =>
        document.activeElement?.classList.contains('ProseMirror')
      )
    ).toBe(true)
    expect(
      await page.evaluate(() => ({
        y: window.scrollY,
        caret: getSelection()!.focusOffset,
        line: getSelection()!.focusNode!.textContent,
      }))
    ).toEqual(before)
    // A style applies where the caret is, and focus stays in the text.
    await page.getByRole('menuitem', { name: 'Heading', exact: true }).tap()
    await expect(menu).toHaveCount(0)
    await expect(body(page).locator('h2')).toHaveText(before.line!)
    expect(
      await page.evaluate(() =>
        document.activeElement?.classList.contains('ProseMirror')
      )
    ).toBe(true)
  })

  test('with the keyboard up and large text, the Text style menu starts inside the visible part and scrolls to every item', async ({
    page,
  }, info) => {
    test.skip(!info.project.use.hasTouch, 'a phone’s keyboard')
    await fakeKeyboard(page)
    await startDraft(page)
    await typeInBody(page, 'Some words.')
    // Items as tall as large text makes them: the list is taller than the
    // room above the toolbar.
    await page.addStyleTag({
      content: '.qt-write__toolbar .qt-menu__item { min-height: 120px; }',
    })
    await keyboard(page, 336)
    const trigger = page.getByRole('button', { name: 'Text style' })
    await trigger.tap()
    const menu = page.getByRole('menu', { name: 'Text style' })
    await expect(menu).toBeVisible()
    const [list, button] = await Promise.all([span(menu), span(trigger)])
    expect(list.top).toBeGreaterThanOrEqual(0)
    expect(list.bottom).toBeLessThanOrEqual(button.top)
    expect(
      await menu.evaluate((node) => node.scrollHeight > node.clientHeight)
    ).toBe(true)
    // Each item can be brought inside the visible part, above the toolbar.
    for (const name of ['Paragraph', 'Numbered list', 'Heading']) {
      const item = menu.getByRole('menuitem', { name, exact: true })
      await item.evaluate((node) => node.scrollIntoView({ block: 'nearest' }))
      const box = await span(item)
      expect(box.top).toBeGreaterThanOrEqual(0)
      expect(box.bottom).toBeLessThanOrEqual(button.top)
    }
    // The text keeps focus, and a style still applies from the list.
    expect(
      await page.evaluate(() =>
        document.activeElement?.classList.contains('ProseMirror')
      )
    ).toBe(true)
    await menu.getByRole('menuitem', { name: 'Heading', exact: true }).tap()
    await expect(menu).toHaveCount(0)
    await expect(body(page).locator('h2')).toHaveText('Some words.')
  })

  test('with large text and the keyboard up, ArrowUp on Text style focuses the last item inside the list, and the page stays', async ({
    page,
  }, info) => {
    test.skip(!info.project.use.hasTouch, 'a phone’s keyboard')
    await fakeKeyboard(page)
    await startDraft(page)
    await typeInBody(page, 'Some words.')
    await page.addStyleTag({
      content: '.qt-write__toolbar .qt-menu__item { min-height: 120px; }',
    })
    await keyboard(page, 336)
    await page.waitForTimeout(300)
    const y = await page.evaluate(() => window.scrollY)
    const trigger = page.getByRole('button', { name: 'Text style' })
    await trigger.focus()
    await page.keyboard.press('ArrowUp')
    const menu = page.getByRole('menu', { name: 'Text style' })
    const last = menu.getByRole('menuitem', { name: 'Numbered list' })
    await expect(last).toBeFocused()
    const [list, item] = await Promise.all([span(menu), span(last)])
    expect(item.top).toBeGreaterThanOrEqual(list.top)
    expect(item.bottom).toBeLessThanOrEqual(list.bottom)
    // A smaller visible part keeps the focused item inside the list.
    await keyboard(page, 336, 80)
    await page.waitForTimeout(100)
    const [list2, item2] = await Promise.all([span(menu), span(last)])
    expect(item2.top).toBeGreaterThanOrEqual(list2.top)
    expect(item2.bottom).toBeLessThanOrEqual(list2.bottom)
    // Arrows move inside the list the same way.
    await page.keyboard.press('Home')
    const first = menu.getByRole('menuitem', { name: 'Paragraph' })
    await expect(first).toBeFocused()
    const [list3, item3] = await Promise.all([span(menu), span(first)])
    expect(item3.top).toBeGreaterThanOrEqual(list3.top)
    expect(await page.evaluate(() => window.scrollY)).toBe(y)
  })

  test('the Text style menu starts at the visible part’s top where the layout viewport’s top is not at 0', async ({
    page,
  }, info) => {
    test.skip(!info.project.use.hasTouch, 'a phone’s keyboard')
    await fakeKeyboard(page)
    await startDraft(page)
    await typeInBody(page, 'Some words.')
    // As iOS reports it with the keyboard up: the layout viewport's top
    // 150 above the screen's, the visible part 150 below it.
    await page.addStyleTag({
      content:
        '.qt-write__toolbar .qt-menu__item { min-height: 120px; } body { transform: translateY(-150px); }',
    })
    await keyboard(page, 336, 150)
    await page.getByRole('button', { name: 'Text style' }).tap()
    const menu = page.getByRole('menu', { name: 'Text style' })
    await expect(menu).toBeVisible()
    const list = await span(menu)
    expect(list.top).toBeGreaterThanOrEqual(0)
    expect(list.top).toBeLessThan(40)
  })

  test('with no room for one item above the toolbar, Text style does not open and leaves nothing to focus', async ({
    page,
  }, info) => {
    test.skip(!info.project.use.hasTouch, 'a phone’s keyboard')
    await fakeKeyboard(page)
    await startDraft(page)
    await typeInBody(page, 'Some words.')
    const trigger = page.getByRole('button', { name: 'Text style' })
    const toolbarTop = (await span(page.locator('.qt-write__toolbar'))).top
    // The visible part starts just above the toolbar.
    await keyboard(page, null, Math.round(toolbarTop) - 20)
    await trigger.tap()
    await page.waitForTimeout(100)
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(page.getByRole('menuitem')).toHaveCount(0)
    await trigger.focus()
    await page.keyboard.press('Enter')
    await page.waitForTimeout(100)
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(trigger).toBeFocused()
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  test('Text style from the keyboard wraps: up from the first item is the last, down from the last is the first', async ({
    page,
  }) => {
    await startDraft(page)
    await typeInBody(page, 'Some words.')
    await page.getByRole('button', { name: 'Text style' }).focus()
    await page.keyboard.press('Enter')
    const menu = page.getByRole('menu', { name: 'Text style' })
    const first = menu.getByRole('menuitem', { name: 'Paragraph' })
    const last = menu.getByRole('menuitem', { name: 'Numbered list' })
    await expect(first).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(last).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(first).toBeFocused()
  })

  test('a pinch changes neither the bars nor the page’s scroll, and a spring back that leaves the height behind for a frame is no keyboard', async ({
    page,
  }, info) => {
    test.skip(!info.project.use.hasTouch, 'a phone’s keyboard')
    await fakeKeyboard(page)
    await startDraft(page)
    await typeInBody(page, forty.join('\n'))
    const root = page.locator('.qt-write')
    const state = () =>
      page.evaluate(() => {
        const node = document.querySelector('.qt-write')!
        return {
          y: window.scrollY,
          keyboard: node.hasAttribute('data-keyboard'),
          unpinned: node.hasAttribute('data-unpinned'),
          tools: !node.hasAttribute('data-no-tools'),
          bar: (document.querySelector('.qt-write__top') as HTMLElement).style
            .transform,
        }
      })
    await page.waitForTimeout(300)
    const before = await state()
    expect(before.keyboard).toBe(false)
    // Pinched in to 3x: a visible part a third of the size, low on the page.
    await keyboard(page, 560, 200, 3)
    await page.waitForTimeout(100)
    // The caret moves (keys or typing): the page does not follow it.
    await body(page).evaluate((node) => {
      const line = node.querySelectorAll('p')[35]!.firstChild!
      getSelection()!.collapse(line, 2)
    })
    await page.waitForTimeout(200)
    expect(await state()).toEqual(before)
    // The spring back: scale 1 with the old height and offset for a frame.
    await page.evaluate(() => {
      const node = document.querySelector('.qt-write')!
      const seen: string[] = []
      new MutationObserver((records) => {
        for (const r of records)
          if (node.hasAttribute(r.attributeName!)) seen.push(r.attributeName!)
      }).observe(node, { attributes: true })
      ;(window as unknown as { __seen: string[] }).__seen = seen
    })
    await page.evaluate(() => {
      const set = (
        window as unknown as {
          __keyboard: (c: number | null, o: number, z: number) => void
        }
      ).__keyboard
      set(560, 200, 1)
      return new Promise((done) =>
        requestAnimationFrame(() => {
          set(null, 0, 1)
          done(null)
        })
      )
    })
    await page.waitForTimeout(300)
    expect(
      await page.evaluate(
        () => (window as unknown as { __seen: string[] }).__seen
      )
    ).not.toContain('data-keyboard')
    await expect(root).not.toHaveAttribute('data-keyboard')
    await expect(root).not.toHaveAttribute('data-unpinned')
  })

  test('Text style from the keyboard opens on its first item, and Escape gives focus back to it', async ({
    page,
  }) => {
    await startDraft(page)
    await typeInBody(page, 'Some words.')
    const trigger = page.getByRole('button', { name: 'Text style' })
    await trigger.focus()
    await page.keyboard.press('Enter')
    const menu = page.getByRole('menu', { name: 'Text style' })
    await expect(menu).toBeVisible()
    await expect(
      menu.getByRole('menuitem', { name: 'Paragraph' })
    ).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(
      menu.getByRole('menuitem', { name: 'Heading', exact: true })
    ).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    await expect(trigger).toBeFocused()
  })

  test('a Publish press made as soon as Publish is drawn opens the sheet, with the page’s later code slow to come', async ({
    page,
  }) => {
    let late = false
    await page.route(/\.js(\?|$)/, async (route) => {
      if (late) await new Promise((done) => setTimeout(done, 2_000))
      await route.continue()
    })
    await page.goto('/write/new', { waitUntil: 'commit' })
    const publish = page.getByRole('button', { name: 'Publish' })
    await publish.waitFor({ state: 'visible' })
    late = true
    await publish.click()
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 10_000 })
  })

  test('the toolbar goes with the Text style menu open: the menu closes with it', async ({
    page,
  }, info) => {
    test.skip(!info.project.use.hasTouch, 'a phone’s keyboard')
    await fakeKeyboard(page)
    await startDraft(page)
    await typeInBody(page, 'Some words.')
    const upright = page.viewportSize()!
    await keyboard(page, 336)
    await page.getByRole('button', { name: 'Text style' }).click()
    const menu = page.getByRole('menu', { name: 'Text style' })
    await expect(menu).toBeVisible()
    await page.setViewportSize({ width: upright.height, height: upright.width })
    await keyboard(page, upright.width - 65)
    await expect(page.locator('.qt-write')).toHaveAttribute('data-no-tools', '')
    // The toolbar comes back with the room: the menu did not stay open in
    // the hidden toolbar, so it is not open now.
    await page.setViewportSize(upright)
    await keyboard(page, 336)
    await expect(page.locator('.qt-write')).not.toHaveAttribute('data-no-tools')
    await expect(
      page.getByRole('button', { name: 'Text style' })
    ).not.toHaveAttribute('aria-expanded', 'true')
    await expect(menu).toHaveCount(0)
  })

  test('typing with a hardware keyboard: the page follows the caret and the top bar stays; away from the text it hides on a scroll down again', async ({
    page,
  }, info) => {
    test.skip(!!info.project.use.hasTouch, 'a hardware keyboard')
    await startDraft(page)
    const header = page.locator('.qt-pushed__header')
    await typeInBody(page, [...forty, ...forty].join('\n'))
    // The caret's line follows the last key in a later frame: the moves
    // below come after it.
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done))
        )
    )
    // Back to the first line, then down by keys: the page follows the caret
    // down, and stays far from its end (where the top bar shows anyway).
    await body(page).evaluate((node) => {
      const first = node.querySelector('p')!.firstChild!
      getSelection()!.collapse(first, 0)
    })
    await page.evaluate(() => window.scrollTo(0, 0))
    for (let i = 0; i < 40; i++) await page.keyboard.press('ArrowDown')
    const place = await page.evaluate(() => ({
      y: window.scrollY,
      end: document.documentElement.scrollHeight - window.innerHeight,
    }))
    expect(place.y).toBeGreaterThan(200)
    expect(place.y).toBeLessThan(place.end - 200)
    const drawn = () =>
      header.evaluate((node) => {
        const { top } = node.getBoundingClientRect()
        const style = getComputedStyle(node)
        return top >= 0 && style.transform === 'none' && style.opacity === '1'
      })
    await expect.poll(drawn).toBe(true)
    await expect(page.getByRole('button', { name: 'Publish' })).toBeVisible()
    // Out of the text: a scroll down hides it, as on any page.
    await page.evaluate(() => (document.activeElement as HTMLElement).blur())
    await page.evaluate(() => window.scrollBy(0, -300))
    await page.evaluate(() => window.scrollBy(0, 200))
    await expect.poll(drawn).toBe(false)
  })

  const twoFrames = (page: Page) =>
    page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done))
        )
    )

  /** A long draft whose top bar loses the text's focus to a press as it does
   * in Safari: the pressed button gets no focus, and the text has lost its own
   * as the press begins. Here as there, in every engine. */
  const startLongDraft = async (page: Page) => {
    await startDraft(page)
    await typeInBody(page, [...forty, ...forty].join('\n'))
    // The caret's line follows the last key in a later frame: the scrolls
    // of a case come after it.
    await twoFrames(page)
    await page.evaluate(() => {
      const onBar = (event: Event) =>
        !!(event.target as Element).closest('.qt-write__top')
      const early = { capture: true }
      window.addEventListener(
        'pointerdown',
        (event) => {
          if (onBar(event))
            (document.activeElement as HTMLElement | null)?.blur()
        },
        early
      )
      window.addEventListener(
        'mousedown',
        (event) => {
          if (onBar(event)) event.preventDefault()
        },
        early
      )
    })
  }

  /** The middle of a button of the top bar, with the caret in the text and
   * the page scrolled down: only the text's focus keeps the bar drawn. */
  const middleInHeldBar = async (page: Page, name: string) => {
    await body(page).evaluate((node) => (node as HTMLElement).focus())
    await twoFrames(page)
    for (const top of [0, 400]) {
      await page.evaluate(
        (top) => window.scrollTo({ top, behavior: 'instant' }),
        top
      )
      await twoFrames(page)
    }
    await expect(page.locator('.qt-pushed__header')).toHaveAttribute(
      'data-hidden',
      ''
    )
    const button = page.getByRole('button', { name, exact: true })
    const { x, y, width, height } = (await settledBox(button))!
    return [x + width / 2, y + height / 2] as const
  }

  test('down a long draft with the caret in the text, one press on Publish opens its sheet, and one on Read it shows the article', async ({
    page,
  }, info) => {
    await startLongDraft(page)
    const pressOnce = async (name: string) => {
      const at = await middleInHeldBar(page, name)
      if (info.project.use.hasTouch) return page.touchscreen.tap(...at)
      // A press as long as a person's: a bar that slides away is gone.
      await page.mouse.move(...at)
      await page.mouse.down()
      await page.waitForTimeout(120)
      await page.mouse.up()
    }
    await pressOnce('Publish')
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    await expect(sheet).toBeVisible()
    await settle(page)
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
    // Write holds a press made on the heels of a sheet closing; a writer's
    // next press comes later.
    await page.waitForTimeout(500)
    await pressOnce('Read it')
    await expect(
      page.getByRole('button', { name: 'Edit', exact: true })
    ).toBeVisible()
  })

  test('a press on Publish still opens its sheet when the page scrolls itself down under the press, as a phone’s keyboard closing can', async ({
    page,
  }) => {
    await startLongDraft(page)
    const at = await middleInHeldBar(page, 'Publish')
    await page.mouse.move(...at)
    await page.mouse.down()
    // The text has lost its focus; now the page moves under the held bar,
    // further than any bar's height.
    await page.evaluate(() =>
      window.scrollBy({ top: 200, behavior: 'instant' })
    )
    await twoFrames(page)
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(500)
    await page.waitForTimeout(120)
    await page.mouse.up()
    await expect(page.getByRole('dialog', { name: 'Publish' })).toBeVisible()
  })

  test('after the Publish sheet, one tap on Close closes the editor, and a keyboard is still back on Publish', async ({
    page,
  }, info) => {
    // From the desk, as a writer comes: Close goes back there.
    await page.goto('/write')
    await press(page, page.getByRole('link', { name: 'New article' }).first())
    await expect(body(page)).toBeVisible()
    await typeInBody(page, forty.join('\n'))
    // Down the page: the top bar has slid away.
    const header = page.locator('.qt-pushed__header')
    await page.evaluate(() => window.scrollTo(0, 400))
    await expect(header).toHaveAttribute('data-hidden', '')
    // By keyboard: Publish opens the sheet, Escape closes it, and focus is
    // back on Publish, which shows the top bar.
    const publish = page.getByRole('button', { name: 'Publish' })
    await publish.focus()
    await page.keyboard.press('Enter')
    const sheet = page.getByRole('dialog')
    await expect(sheet).toBeVisible()
    await settle(page)
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
    await expect(publish).toBeFocused()
    await expect(header).not.toHaveAttribute('data-hidden')
    // Write holds a press made on the heels of a sheet closing; a writer's
    // next tap comes later.
    await page.waitForTimeout(500)
    // A tap on a link takes no focus in Safari: focus leaves Publish for
    // the page as the finger lands. Here as there, that one tap closes.
    await page.evaluate(() =>
      window.addEventListener(
        'pointerdown',
        () => (document.activeElement as HTMLElement | null)?.blur(),
        { capture: true, once: true }
      )
    )
    const close = page.getByRole('link', { name: 'Close the editor' })
    if (info.project.use.hasTouch) await close.tap()
    else await close.click()
    await expect(page).toHaveURL(/\/write$/)
  })
})

test.describe('the desk and the Publish sheet, laid out', () => {
  test('the empty desk keeps room for the share, so New article is where it was drawn whether or not the share is said', async ({
    context,
    page,
  }) => {
    await page.addInitScript(passkeysOffered)
    const body = page.locator('.qt-write-desk__empty-body')
    const newArticle = page.getByRole('link', { name: 'New article' })
    const place = async () => ({
      body: (await body.boundingBox())!.height,
      button: (await newArticle.boundingBox())!.y,
    })
    // Said: passkey writers can turn tips on here.
    await context.addCookies([
      { name: 'qt_passkey_tips', value: 'on', url: BASE },
    ])
    await page.goto('/write')
    await expect(body).toContainText('You keep 97.5% of every tip.')
    await expect(body).toBeVisible()
    const said = await place()
    // Not said: the same room, nothing below moved.
    await context.clearCookies({ name: 'qt_passkey_tips' })
    await page.goto('/write')
    await expect(body).toHaveText(
      'Readers tip the exact line that got them. No setup: you sign in when you publish.'
    )
    await expect(body).toBeVisible()
    expect(await place()).toEqual(said)
    // The room holds no words: none to read or find.
    await expect(page.getByText('You keep 97.5% of every tip.')).toHaveCount(0)
  })

  for (const wide of [false, true])
    test(`the editor’s two bars keep every control on the screen in large text and under page zoom, in ${wide ? 'a wide' : 'a phone’s own'} font`, async ({
      context,
      page,
    }, info) => {
      test.skip(!info.project.use.hasTouch, 'a phone')
      await signIn(context, 'u1')
      await startDraft(page)
      await title(page).fill('The shelf')
      await typeInBody(page, 'It was a good shelf. Oak.')
      await expect(status(page)).toHaveText('Saved')
      if (wide) await setInAWideFont(page)
      // Letters as wide as a phone's own: a machine with no such font of
      // its own draws wider ones.
      else
        await page.addStyleTag({
          content:
            ":root { --qt-font-ui: Arial, 'Liberation Sans', sans-serif !important }",
        })
      for (const { width, text } of [
        { width: 320, text: 100 },
        { width: 390, text: 100 },
        { width: 390, text: 150 },
        { width: 320, text: 200 },
        { width: 360, text: 200 },
        { width: 390, text: 200 },
        // Page zoom at 200% on a phone of 390 px.
        { width: 195, text: 100 },
      ])
        await test.step(`${width} px, ${text}% text`, async () => {
          await page.setViewportSize({ width, height: 568 })
          await page.evaluate((text) => {
            document.documentElement.style.fontSize = `${text}%`
          }, text)
          await settle(page)
          const bars = await page.evaluate(() => {
            const box = (node: Element) => {
              const { left, right, width, height } =
                node.getBoundingClientRect()
              const name = node.matches('.qt-write__status')
                ? 'the status'
                : node.getAttribute('aria-label') || node.textContent!
              return { name, left, right, width, height }
            }
            const words = document.querySelector('.qt-write__status-text')!
            return {
              top: [
                ...document.querySelectorAll(
                  '.qt-write__top :is(a, button), .qt-write__status'
                ),
              ].map(box),
              tools: [...document.querySelectorAll('.qt-write__toolbar button')]
                .filter((node) => !node.closest('[role="menu"]'))
                .map(box),
              saved: words.scrollWidth <= words.clientWidth,
            }
          })
          expect(bars.top).toHaveLength(4)
          expect(bars.tools).toHaveLength(4)
          for (const bar of [bars.top, bars.tools]) {
            const inOrder = [...bar].sort((a, b) => a.left - b.left)
            for (const [i, { name, left, right }] of inOrder.entries()) {
              expect(left, `${name} from the left`).toBeGreaterThanOrEqual(
                i ? inOrder[i - 1]!.right : 0
              )
              expect(right, `${name} to the right`).toBeLessThanOrEqual(width)
            }
          }
          for (const { name, width: w, height } of [
            ...bars.top,
            ...bars.tools,
          ].filter(({ name }) => name !== 'the status'))
            expect(Math.min(w, height), `${name} to press`).toBeGreaterThan(
              width < 320 ? 34 : 43
            )
          if (!wide) expect(bars.saved, '"Saved" is whole').toBe(true)
          const count = await wordCount(page)
          expect(count.cut, 'the count is cut').toBe(false)
          if (width === 390 && text === 100)
            expect(count.drawn, 'the count is there').toBe(true)
        })
    })

  test('no draft’s title on the desk loses the tail of a letter', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await startDraft(page)
    await title(page).fill('The grey jug by the pantry')
    await expect(status(page)).toHaveText('Saved')
    await page.goto('/write')
    await expect(page.locator('.qt-write-desk__current-title')).toHaveText(
      'The grey jug by the pantry'
    )
    await expectWholeLetters(page)
  })

  test('an empty draft’s Publish sheet: the reasons start at their title, and the card’s note keeps its own line height', async ({
    context,
    page,
  }) => {
    await signIn(context, 'u1')
    await startDraft(page)
    // A title too short, and no words: two reasons, and no line to show.
    await title(page).fill('Hi')
    await expect(status(page)).toHaveText('Saved')
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    const notice = sheet
      .locator('.qt-notice')
      .filter({ hasText: 'Not ready to publish' })
    const reasons = notice.getByRole('listitem')
    await expect(reasons).toHaveCount(2)
    // Read in one frame once the sheet has stopped moving in.
    const edges = () =>
      notice.evaluate(async (node) => {
        await Promise.all(
          document.getAnimations().map((animation) => animation.finished)
        )
        const left = (selector: string) =>
          [...node.querySelectorAll(selector)].map(
            (element) => element.getBoundingClientRect().left
          )
        return { title: left('.qt-notice__title')[0]!, reasons: left('li') }
      })
    const { title: titleLeft, reasons: reasonLefts } = await edges()
    for (const left of reasonLefts)
      expect(Math.abs(left - titleLeft)).toBeLessThan(0.5)
    // The card's note in its own lines, not the quote's taller ones.
    const note = sheet.getByText('No sentence yet.', { exact: false })
    const lines = await note.evaluate((node) => ({
      height: node.getBoundingClientRect().height,
      quote: node.parentElement!.getBoundingClientRect().height,
      line: parseFloat(getComputedStyle(node).lineHeight),
    }))
    expect(lines.line).toBeCloseTo(13 * 1.35, 0)
    expect(lines.quote).toBeCloseTo(lines.height, 0)
    expect(lines.height / lines.line).toBeCloseTo(
      Math.round(lines.height / lines.line),
      1
    )
  })

  test('Publish shows its hover colour only to a pointer that hovers', async ({
    context,
    page,
  }, info) => {
    await signIn(context, 'u1')
    await startDraft(page)
    const publish = page.locator('.qt-write__publish')
    const background = () =>
      publish.evaluate((node) => getComputedStyle(node).backgroundColor)
    await page.mouse.move(0, 0)
    const resting = await background()
    await publish.hover()
    if (info.project.use.hasTouch) expect(await background()).toBe(resting)
    else await expect.poll(background).not.toBe(resting)
  })

  for (const width of [360, 390])
    test(`at ${width} px Publish ends where the text does, and its slot in the bar keeps its width`, async ({
      context,
      page,
    }) => {
      await page.setViewportSize({ width, height: 780 })
      await signIn(context, 'u1')
      await startDraft(page)
      await typeInBody(page, 'Words.')
      const edges = await page.evaluate(() => {
        const publish = document.querySelector('.qt-write__publish')!
        const text = document.querySelector('.qt-write__body')!
        const style = getComputedStyle(publish)
        const pill = publish.getBoundingClientRect()
        const box = text.getBoundingClientRect()
        return {
          pill: pill.right,
          text: box.right - parseFloat(getComputedStyle(text).paddingRight),
          pad: parseFloat(style.paddingLeft) + parseFloat(style.paddingRight),
          margin: parseFloat(style.marginRight),
        }
      })
      expect(Math.abs(edges.pill - edges.text)).toBeLessThan(0.5)
      // The margin comes out of the padding: the slot is the pill's text
      // plus the padding it had before, so the status keeps its room.
      expect(edges.pad + edges.margin).toBe(40)
    })

  for (const width of [360, 390, 768])
    test(`at ${width} px a signed-in writer's empty desk draws New article once, where it stays`, async ({
      context,
      page,
    }) => {
      await page.setViewportSize({ width, height: 780 })
      await signIn(context, 'u3')
      // Every frame from the first one: where New article is, once drawn.
      await page.addInitScript(() => {
        const seen: number[] = []
        ;(window as unknown as { __places: number[] }).__places = seen
        const look = () => {
          const button = [...document.querySelectorAll('a')].find(
            (a) => a.textContent?.trim() === 'New article'
          )
          if (button?.checkVisibility())
            seen.push(button.getBoundingClientRect().top + scrollY)
          requestAnimationFrame(look)
        }
        requestAnimationFrame(look)
      })
      await page.goto('/write')
      const body = page.locator('.qt-write-desk__empty-body')
      await expect(body).toBeVisible()
      // Signed in: no promise about signing in, in the words or the room.
      await expect(body).not.toContainText('No setup')
      expect(await body.getAttribute('data-room')).not.toContain('No setup')
      await page.waitForTimeout(1500)
      const places = await page.evaluate(
        () => (window as unknown as { __places: number[] }).__places
      )
      expect(places.length).toBeGreaterThan(10)
      expect(new Set(places.map((y) => Math.round(y))).size).toBe(1)
    })

  // A preview's host, as long as they come today.
  const LONG_HOST = 'quilltip-git-overhaul-v3-bhvn.vercel.app'
  async function firstPublishSheet(page: Page, context: BrowserContext) {
    await signIn(context, 'u3')
    await startDraft(page)
    await title(page).fill('The shelf')
    await typeInBody(
      page,
      'It was a good shelf. Oak, put up by someone who meant it.'
    )
    await expect(status(page)).toHaveText('Saved')
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish' })
    await sheet.getByLabel('Name').fill('Noor Haddad')
    await expect(sheet.getByLabel('Your link')).toHaveValue('noor_haddad')
    return sheet
  }
  // The field as drawn with `host` before the handle: the host is the page's
  // own, so a test writes another in its place.
  const linkField = (sheet: Locator, host: string) =>
    sheet.locator('.qt-write-publish__link').evaluate((node, shown) => {
      const prefix = node.querySelector<HTMLElement>('.qt-field__prefix')!
      prefix.textContent = shown
      const control = node.querySelector('.qt-field__control')!
      const box = (el: Element) => el.getBoundingClientRect()
      const end = document.createRange()
      end.setStart(prefix.firstChild!, shown.length - 1)
      end.setEnd(prefix.firstChild!, shown.length)
      // The prefix and slash as one run of text would draw them.
      const probe = document.createElement('span')
      probe.textContent = `${shown}/`
      probe.style.font = getComputedStyle(prefix).font
      probe.style.position = 'absolute'
      probe.style.whiteSpace = 'nowrap'
      document.body.append(probe)
      const run = box(probe).width
      probe.remove()
      return {
        control: { width: box(control).width, height: box(control).height },
        input: box(node.querySelector('.qt-field__input')!),
        prefix: box(prefix),
        cut: prefix.scrollWidth > prefix.clientWidth,
        last: end.getBoundingClientRect(),
        slash: getComputedStyle(control, '::after').content,
        run,
        gap: parseFloat(getComputedStyle(control, '::after').marginInlineEnd),
      }
    }, host)

  for (const width of [360, 390])
    test(`at ${width} px a preview's long host leaves the handle its room in Your link, on one line, and the site's host is drawn as before`, async ({
      context,
      page,
    }) => {
      await page.setViewportSize({ width, height: 780 })
      const sheet = await firstPublishSheet(page, context)
      // At rest: on its way up, a browser rounds one height two ways.
      await page.evaluate(() =>
        Promise.all(
          document.getAnimations().map((animation) => animation.finished)
        )
      )
      const site = await linkField(sheet, 'quilltip.me')
      // The site's host: whole, and the host and slash as wide as one run of
      // `quilltip.me/` and the gap before the handle.
      expect(site.cut).toBe(false)
      expect(
        Math.abs(site.input.left - site.prefix.left - (site.run + site.gap))
      ).toBeLessThan(1)
      const long = await linkField(sheet, LONG_HOST)
      // One line: the field and the host keep their heights.
      expect(long.control.height).toBe(site.control.height)
      expect(long.prefix.height).toBe(site.prefix.height)
      // The handle keeps more than half the field.
      expect(long.input.width).toBeGreaterThanOrEqual(0.55 * long.control.width)
      // The host's start is dropped, its end shown, then the slash, then the
      // handle.
      expect(long.cut).toBe(true)
      expect(long.last.right).toBeLessThanOrEqual(long.prefix.right + 0.5)
      expect(long.last.left).toBeGreaterThanOrEqual(long.prefix.left - 0.5)
      expect(long.slash).toContain('/')
      expect(long.input.left - long.prefix.right).toBeGreaterThan(0)
      expect(long.input.left - long.prefix.right).toBeLessThan(16)
    })

  test("at 360 px the line card shows a preview's whole link inside the sheet, and Copy link is in reach", async ({
    context,
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 780 })
    const sheet = await firstPublishSheet(page, context)
    await press(page, sheet.getByRole('button', { name: 'Publish' }))
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible()
    const link = sheet.locator('.qt-write-card__link')
    await link.evaluate(
      (node, host) => (node.textContent = `${host}/noor_haddad`),
      LONG_HOST
    )
    await expect(link).toHaveText(`${LONG_HOST}/noor_haddad`)
    const overflow = await horizontalOverflow(page)
    expect(overflow.offenders).toEqual([])
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.width)
    const copy = sheet.getByRole('button', { name: 'Copy line link' })
    await copy.scrollIntoViewIfNeeded()
    await expect(copy).toBeInViewport()
    await copy.click({ trial: true })
  })
})

test.describe('a picture that lands on the empty line the caret is on', () => {
  /** A picture of some height, as a file's bytes. Each colour is a file of
   * its own. */
  const drawnPicture = (page: Page, colour = 'black') =>
    page.evaluate((fill) => {
      const canvas = document.createElement('canvas')
      canvas.width = 900
      canvas.height = 600
      const context = canvas.getContext('2d')!
      context.fillStyle = fill
      context.fillRect(0, 0, 900, 600)
      return canvas.toDataURL('image/png').split(',')[1]!
    }, colour)
  const pictures = (page: Page) => body(page).locator('figure img')
  const add = async (page: Page, how: string, colour?: string) => {
    const had = await pictures(page).count()
    const b64 = await drawnPicture(page, colour)
    if (how === 'chosen')
      await page.locator('input[type=file]').setInputFiles({
        name: 'wall.png',
        mimeType: 'image/png',
        buffer: Buffer.from(b64, 'base64'),
      })
    else
      await page.evaluate((data) => {
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
        const clipboardData = new DataTransfer()
        clipboardData.items.add(
          new File([bytes], 'wall.png', { type: 'image/png' })
        )
        document.querySelector('.ProseMirror')!.dispatchEvent(
          new ClipboardEvent('paste', {
            clipboardData,
            bubbles: true,
            cancelable: true,
          })
        )
      }, b64)
    await expect(pictures(page)).toHaveCount(had + 1)
    await expect
      .poll(() =>
        pictures(page)
          .last()
          .evaluate((img) => img.clientHeight)
      )
      .toBeGreaterThan(100)
    await expect(page.getByText(/Adding the picture/)).toHaveCount(0)
  }
  /** The blocks on the screen, in order: words, or a picture's address. */
  const blocks = (page: Page) =>
    body(page).evaluate((el) =>
      [...el.children]
        .filter(
          (c) => !c.matches('.ProseMirror-gapcursor, .qt-write__gap-line')
        )
        .map((c) => c.querySelector('img')?.src ?? c.textContent ?? '')
    )
  /** The draft in the account, in the same form. */
  const saved = async () =>
    ((await account()).articles[0]?.content.content ?? []).map((block) =>
      block.type === 'resizableImage'
        ? String(block.attrs?.src)
        : words({ type: 'doc', content: [block] })
    )
  const signedIn = async (page: Page) => {
    await signIn(page.context(), 'u1')
    await startDraft(page)
    await title(page).fill('Walls')
    await body(page).click()
  }

  for (const how of ['chosen', 'pasted'])
    for (const first of ['A line.', ''])
      test(`${how}, ${first ? 'under a line' : 'in an empty draft'}: the next letter goes to a line below it, and no empty line is saved`, async ({
        page,
      }) => {
        await signedIn(page)
        if (first) {
          await page.keyboard.type(first)
          await page.keyboard.press('Enter')
        }
        await add(page, how)
        const src = (await pictures(page).getAttribute('src'))!
        const before = first ? [first] : []
        await expect.poll(saved).toEqual([...before, src])
        // The caret under it has the colour of the caret in the words.
        const caret = body(page).locator('.ProseMirror-gapcursor')
        await expect(caret).toHaveCount(1)
        expect(
          await caret.evaluate((el) => [
            getComputedStyle(el, '::after').borderTopColor,
            getComputedStyle(el).display,
          ])
        ).toEqual([
          await body(page).evaluate((el) => getComputedStyle(el).caretColor),
          'block',
        ])
        // And it is seen under the picture, not on it.
        const mark = await caret.evaluate((el) => {
          const after = getComputedStyle(el, '::after')
          return {
            top: el.getBoundingClientRect().top + parseFloat(after.top),
            thick: parseFloat(after.borderTopWidth),
          }
        })
        const foot = (await span(pictures(page))).bottom
        expect(mark.top).toBeGreaterThan(foot + 4)
        expect(mark.top).toBeLessThan(foot + 24)
        expect(mark.thick).toBe(2)
        await page.keyboard.type('x')
        expect(await blocks(page)).toEqual([...before, src, 'x'])
        await expect.poll(saved).toEqual([...before, src, 'x'])
      })

  test('a word given whole, as a phone’s keyboard suggests it: it goes to a line below the picture', async ({
    page,
  }) => {
    await signedIn(page)
    await page.keyboard.type('A line.')
    await page.keyboard.press('Enter')
    await add(page, 'chosen')
    const src = (await pictures(page).getAttribute('src'))!
    await page.keyboard.insertText('Below')
    await expect.poll(() => blocks(page)).toEqual(['A line.', src, 'Below'])
    await page.keyboard.type(' it.')
    await expect.poll(saved).toEqual(['A line.', src, 'Below it.'])
  })

  test('the line the caret stands in under a picture is only drawn, and Backspace does what it did', async ({
    page,
  }) => {
    await signedIn(page)
    await page.keyboard.type('A line.')
    await page.keyboard.press('Enter')
    await add(page, 'chosen')
    const src = (await pictures(page).getAttribute('src'))!
    const line = body(page).locator('.qt-write__gap-line')
    await expect(line).toHaveCount(1)
    await expect(line).toHaveAttribute('aria-hidden', 'true')
    expect(await line.evaluate((el: HTMLElement) => el.isContentEditable)).toBe(
      true
    )
    await expect.poll(saved).toEqual(['A line.', src])
    await page.keyboard.type('x')
    await expect.poll(() => blocks(page)).toEqual(['A line.', src, 'x'])
    await expect(line).toHaveCount(0)
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Backspace')
    await expect(pictures(page)).toHaveCount(1)
    await page.keyboard.press('ArrowUp')
    await expect(line).toHaveCount(0)
    await expect
      .poll(async () => (await saved()).slice(0, 2))
      .toEqual(['A line.', src])
  })

  test.describe('a press under a picture', () => {
    /** Pressed `x`, `y` px from the picture's lower left corner. */
    const press = async (
      page: Page,
      info: { project: { use: { hasTouch?: boolean } } },
      x: number,
      y: number
    ) => {
      const at = await pictures(page).evaluate((img) => {
        const box = img.getBoundingClientRect()
        return { left: box.left, bottom: box.bottom }
      })
      if (info.project.use.hasTouch)
        await page.touchscreen.tap(at.left + x, at.bottom + y)
      else await page.mouse.click(at.left + x, at.bottom + y)
      // Two presses within 500 ms are one double press for the editor.
      await page.waitForTimeout(600)
    }
    const under = (page: Page) => body(page).locator('.ProseMirror-gapcursor')
    const landed = async (page: Page, first = 'A line.') => {
      await signedIn(page)
      await page.keyboard.type(first)
      await page.keyboard.press('Enter')
      await add(page, 'chosen')
      await expect(under(page)).toHaveCount(1)
      return (await pictures(page).getAttribute('src'))!
    }
    const phoneSafari = (info: { project: { name: string } }) =>
      test.skip(
        info.project.name !== 'webkit-390',
        'Safari on a phone moves its own caret to the line above'
      )

    test('where the caret already is: it stays, and the next letter goes there', async ({
      page,
    }, info) => {
      phoneSafari(info)
      const src = await landed(page)
      await press(page, info, 4, 14)
      await expect(under(page)).toHaveCount(1)
      await press(page, info, 120, 14)
      await expect(under(page)).toHaveCount(1)
      await page.keyboard.type('x')
      await expect.poll(() => blocks(page)).toEqual(['A line.', src, 'x'])
    })

    test('twice and three times, quickly: it stays, no word is chosen, and the next letter goes there', async ({
      page,
    }, info) => {
      phoneSafari(info)
      const src = await landed(page)
      const at = await pictures(page).evaluate((img) => {
        const box = img.getBoundingClientRect()
        return [box.left + 4, box.bottom + 14] as const
      })
      for (const times of [2, 3]) {
        for (let i = 0; i < times; i++) await page.touchscreen.tap(...at)
        await page.waitForTimeout(600)
        await expect(under(page)).toHaveCount(1)
        expect(await page.evaluate(() => getSelection()!.toString())).toBe('')
      }
      await page.mouse.dblclick(...at)
      await page.waitForTimeout(600)
      await expect(under(page)).toHaveCount(1)
      await page.keyboard.type('x')
      await expect.poll(saved).toEqual(['A line.', src, 'x'])
    })

    test('after the writer was in the words above: the caret comes back, and stays at a second press', async ({
      page,
    }, info) => {
      phoneSafari(info)
      const src = await landed(page)
      await page.reload()
      await expect(pictures(page)).toHaveCount(1)
      await body(page).locator('p').first().tap()
      await expect(under(page)).toHaveCount(0)
      await page.waitForTimeout(600)
      await press(page, info, 4, 14)
      await expect(under(page)).toHaveCount(1)
      await press(page, info, 4, 14)
      await expect(under(page)).toHaveCount(1)
      await page.keyboard.type('x')
      await expect.poll(() => blocks(page)).toEqual(['A line.', src, 'x'])
    })

    test('a picture that begins the article: the caret does not go above it, and the next letter goes under it', async ({
      page,
    }, info) => {
      phoneSafari(info)
      await signedIn(page)
      await add(page, 'chosen')
      await expect(under(page)).toHaveCount(1)
      const src = (await pictures(page).getAttribute('src'))!
      await press(page, info, 4, 14)
      await press(page, info, 120, 14)
      await expect(under(page)).toHaveCount(1)
      await page.keyboard.type('x')
      await expect.poll(saved).toEqual([src, 'x'])
    })

    test('with a mouse: a click, a press that is held and a double press all keep it there', async ({
      page,
    }, info) => {
      phoneSafari(info)
      const src = await landed(page)
      const at = await pictures(page).evaluate((img) => {
        const box = img.getBoundingClientRect()
        return [box.left + 4, box.bottom + 14] as const
      })
      for (const how of ['click', 'hold', 'double'] as const) {
        if (how === 'click') await page.mouse.click(...at)
        else if (how === 'double') await page.mouse.dblclick(...at)
        else {
          await page.mouse.move(...at)
          await page.mouse.down()
          await page.waitForTimeout(300)
          await page.mouse.up()
        }
        await page.waitForTimeout(600)
        await expect(under(page)).toHaveCount(1)
      }
      await page.keyboard.type('x')
      await expect.poll(saved).toEqual(['A line.', src, 'x'])
    })

    test('a mouse that moves on from there still chooses the words above', async ({
      page,
    }, info) => {
      phoneSafari(info)
      const src = await landed(page)
      const at = await pictures(page).evaluate((img) => {
        const box = img.getBoundingClientRect()
        return [box.left + 4, box.bottom + 14] as const
      })
      const line = (await body(page).locator('p').first().boundingBox())!
      await page.mouse.move(...at)
      await page.mouse.down()
      await page.mouse.move(line.x + 1, line.y + line.height / 2, { steps: 8 })
      await page.mouse.up()
      await expect
        .poll(() => page.evaluate(() => getSelection()!.toString()))
        .toBe('A line.')
      expect(await blocks(page)).toEqual(['A line.', src])
    })

    test('with the focus elsewhere: one tap there gives it back, and the letter goes there', async ({
      page,
    }, info) => {
      phoneSafari(info)
      const src = await landed(page)
      await page.evaluate(() => (document.activeElement as HTMLElement).blur())
      await page.waitForTimeout(300)
      await press(page, info, 4, 14)
      await expect(body(page)).toBeFocused()
      await expect(under(page)).toHaveCount(1)
      await page.keyboard.type('x')
      await expect.poll(saved).toEqual(['A line.', src, 'x'])
    })

    for (const how of ['tap', 'click'])
      test(`a ${how} on a divider directly under it: the divider is chosen, and the caret goes`, async ({
        page,
      }, info) => {
        phoneSafari(info)
        await signedIn(page)
        await page.keyboard.type('A line.')
        await page.keyboard.press('Enter')
        await page.keyboard.press('Enter')
        await page.keyboard.type('---', { delay: 40 })
        const divider = body(page).locator('hr')
        await expect(divider).toHaveCount(1)
        await body(page).locator('p').nth(1).click()
        await add(page, 'chosen')
        await expect(
          body(page).locator('.qt-write__figure ~ hr ~ p')
        ).toHaveCount(1)
        await expect(under(page)).toHaveCount(1)
        await page.waitForTimeout(700)
        // It is 1 px high, and Safari gives a press in whole pixels.
        const box = (await divider.boundingBox())!
        const at = [box.x + box.width / 2, box.y + box.height / 2] as const
        if (how === 'tap') await page.touchscreen.tap(...at)
        else await page.mouse.click(...at)
        await expect(divider).toHaveClass(/ProseMirror-selectednode/)
        await expect(under(page)).toHaveCount(0)
      })

    test('elsewhere is as ever: on the picture, in the words, and on words to choose them', async ({
      page,
    }, info) => {
      const src = await landed(page, 'Some words are here.')
      const chosen = () => page.evaluate(() => getSelection()!.toString())
      // Near its foot too, on either side.
      for (const [x, y] of [
        [60, -60],
        [8, -4],
        [300, -4],
      ] as const) {
        await press(page, info, x, y)
        await expect(under(page)).toHaveCount(0)
        await expect(
          body(page).locator('.qt-write__figure.ProseMirror-selectednode')
        ).toHaveCount(1)
        await page.keyboard.press('ArrowRight')
        await expect(under(page)).toHaveCount(1)
      }
      const line = (await body(page).locator('p').first().boundingBox())!
      const y = line.y + line.height / 2
      await page.mouse.dblclick(line.x + 60, y)
      await expect.poll(async () => (await chosen()).trim()).toBe('words')
      await page.waitForTimeout(600)
      await page.mouse.move(line.x + 2, y)
      await page.mouse.down()
      await page.mouse.move(line.x + 90, y, { steps: 6 })
      await page.mouse.up()
      await expect.poll(chosen).toMatch(/^Some wo/)
      await page.waitForTimeout(600)
      // Beside the chosen words: a finger on them keeps them in Chromium.
      if (info.project.use.hasTouch) await page.touchscreen.tap(line.x + 150, y)
      else await page.mouse.click(line.x + 150, y)
      await expect.poll(chosen).toBe('')
      await page.keyboard.type('Q')
      await expect
        .poll(async () => (await blocks(page))[0]!.replace('Q', ''))
        .toBe('Some words are here.')
      expect((await blocks(page))[0]).toContain('Q')
      expect((await blocks(page)).slice(1)).toEqual([src])
    })
  })

  test('above a first picture: the caret is seen over it, not on it, and the next letter goes to a line there', async ({
    page,
  }) => {
    await signedIn(page)
    await add(page, 'chosen')
    const src = (await pictures(page).getAttribute('src'))!
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowLeft')
    const caret = body(page).locator('.ProseMirror-gapcursor')
    await expect
      .poll(() =>
        caret.evaluate((el) => !!el.nextElementSibling?.querySelector('img'))
      )
      .toBe(true)
    const foot = await caret.evaluate((el) => {
      const after = getComputedStyle(el, '::after')
      return (
        el.getBoundingClientRect().top +
        parseFloat(after.top) +
        parseFloat(after.borderTopWidth)
      )
    })
    expect(foot).toBeLessThanOrEqual((await span(pictures(page))).top)
    await page.keyboard.type('x')
    await expect.poll(() => blocks(page)).toEqual(['x', src])
  })

  test('two in a row stand in the order they were chosen, and the next letter leaves both', async ({
    page,
  }) => {
    await signedIn(page)
    await page.keyboard.type('A line.')
    await page.keyboard.press('Enter')
    await add(page, 'chosen')
    const one = (await pictures(page).getAttribute('src'))!
    await add(page, 'chosen', 'white')
    const both = await blocks(page)
    expect(both).toHaveLength(3)
    expect(both.slice(0, 2)).toEqual(['A line.', one])
    expect(both[2]).not.toBe(one)
    await page.keyboard.type('x')
    expect(await blocks(page)).toEqual([...both, 'x'])
    await expect.poll(saved).toEqual([...both, 'x'])
  })

  test('above a picture that was there before: the next letter leaves that one too', async ({
    page,
  }) => {
    await signedIn(page)
    await page.keyboard.type('A line.')
    await page.keyboard.press('Enter')
    await add(page, 'chosen')
    const old = (await pictures(page).getAttribute('src'))!
    // An empty line between the words and the picture: a click past the end
    // of the words, then Enter.
    const line = body(page).getByText('A line.')
    const { width } = (await line.boundingBox())!
    await line.click({ position: { x: width - 4, y: 8 } })
    await page.keyboard.press('Enter')
    expect(await blocks(page)).toEqual(['A line.', '', old])
    await add(page, 'chosen', 'white')
    const now = await blocks(page)
    expect(now).toHaveLength(3)
    expect(now[1]).not.toBe(old)
    expect(now[2]).toBe(old)
    await page.keyboard.type('x')
    expect(await blocks(page)).toEqual(['A line.', now[1], 'x', old])
    await expect.poll(saved).toEqual(['A line.', now[1], 'x', old])
  })

  test('Undo takes the letter back, then the picture, and gives the empty line', async ({
    page,
  }) => {
    await signedIn(page)
    await page.keyboard.type('A line.')
    await page.keyboard.press('Enter')
    // Changes within half a second are one step.
    await page.waitForTimeout(600)
    await add(page, 'chosen')
    const src = (await pictures(page).getAttribute('src'))!
    await page.waitForTimeout(600)
    await page.keyboard.type('x')
    expect(await blocks(page)).toEqual(['A line.', src, 'x'])
    await pressMod(page, 'z')
    expect(await blocks(page)).toEqual(['A line.', src])
    await pressMod(page, 'z')
    expect(await blocks(page)).toEqual(['A line.', ''])
    await page.keyboard.type('y')
    expect(await blocks(page)).toEqual(['A line.', 'y'])
  })

  test('the draft opens again with the picture at its end: the next letter leaves it', async ({
    page,
  }) => {
    await signedIn(page)
    await page.keyboard.type('A line.')
    await page.keyboard.press('Enter')
    await add(page, 'chosen')
    const src = (await pictures(page).getAttribute('src'))!
    await expect.poll(saved).toEqual(['A line.', src])
    // The caret's place is kept a moment after it rests.
    await page.waitForTimeout(1_500)
    const saves = async () =>
      (await account()).calls.filter((c) => c.name === 'write:saveDraft').length
    const revision = () =>
      page.evaluate(
        (id) =>
          new Promise<string>((done) => {
            const open = indexedDB.open('quilltip-drafts')
            open.onsuccess = () => {
              const all = open.result
                .transaction('drafts')
                .objectStore('drafts')
                .getAll()
              all.onsuccess = () => {
                const own = all.result.find(
                  (d) => d.localId === id || d.serverId === id
                )
                done(`${own?.rev} ${own?.syncedRev}`)
              }
            }
          }),
        new URL(page.url()).pathname.split('/').pop()!
      )
    const was = await revision()
    const calls = await saves()
    expect(calls).toBeGreaterThan(0)
    expect(was).toMatch(/^\d+ \d+$/)
    await page.reload()
    await expect(pictures(page)).toHaveCount(1)
    if (!(await body(page).evaluate((el) => el === document.activeElement)))
      await body(page).focus()
    await afterFocusCheck(page)
    // Longer than a save waits after a change.
    await page.waitForTimeout(3_000)
    expect(await revision()).toBe(was)
    expect(await saves()).toBe(calls)
    await expect(status(page)).toHaveText('Saved')
    await page.keyboard.type('x')
    await expect.poll(() => blocks(page)).toEqual(['A line.', src, 'x'])
  })

  test('Upload where a pasted picture was not added, directly under another picture: both stay, in their order', async ({
    page,
  }) => {
    await signedIn(page)
    await page.keyboard.type('A line.')
    await page.keyboard.press('Enter')
    await add(page, 'chosen')
    const own = (await pictures(page).getAttribute('src'))!
    await page.evaluate((src) => {
      const clipboardData = new DataTransfer()
      clipboardData.setData(
        'text/html',
        `<p>Before.</p><img src="${src}"><img src="https://example.com/2.jpg">`
      )
      clipboardData.setData('text/plain', 'Before.')
      document.querySelector('.ProseMirror')!.dispatchEvent(
        new ClipboardEvent('paste', {
          clipboardData,
          bubbles: true,
          cancelable: true,
        })
      )
    }, own)
    const missing = body(page).getByRole('note')
    await expect(missing).toHaveCount(1)
    await expect(pictures(page)).toHaveCount(2)
    const file = Buffer.from(await drawnPicture(page, 'white'), 'base64')
    const chooser = page.waitForEvent('filechooser')
    await missing.getByRole('button', { name: 'Upload' }).click()
    await (
      await chooser
    ).setFiles({ name: 'wall.png', mimeType: 'image/png', buffer: file })
    await expect(pictures(page)).toHaveCount(3)
    await expect(page.getByText(/Adding the picture/)).toHaveCount(0)
    const now = await blocks(page)
    expect(now).toHaveLength(5)
    expect(now.slice(0, 4)).toEqual(['A line.', own, 'Before.', own])
    expect(now[4]).not.toBe(own)
    await body(page).focus()
    await afterFocusCheck(page)
    await page.keyboard.type('x')
    expect(await blocks(page)).toEqual([...now, 'x'])
  })

  test('words and a picture copied from a draft, pasted at its end: the next letter leaves them', async ({
    page,
  }) => {
    await signedIn(page)
    await page.keyboard.type('A line.')
    await page.keyboard.press('Enter')
    await add(page, 'chosen')
    const own = (await pictures(page).getAttribute('src'))!
    await page.evaluate((src) => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/html', `<p>Again.</p><img src="${src}">`)
      clipboardData.setData('text/plain', 'Again.')
      document.querySelector('.ProseMirror')!.dispatchEvent(
        new ClipboardEvent('paste', {
          clipboardData,
          bubbles: true,
          cancelable: true,
        })
      )
    }, own)
    const now = ['A line.', own, 'Again.', own]
    await expect.poll(() => blocks(page)).toEqual(now)
    await page.keyboard.type('x')
    expect(await blocks(page)).toEqual([...now, 'x'])
    await expect.poll(saved).toEqual([...now, 'x'])
  })

  for (const [place, before, text] of [
    ['a long draft', '', 100],
    ['a long draft in large text', '', 200],
    ['a long quote', '> ', 100],
  ] as const)
    test(`at the end of ${place}: the caret under the picture is seen, and so is the letter’s line`, async ({
      page,
    }) => {
      await signedIn(page)
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = `${size}%`
      }, text)
      await page.keyboard.type(
        before +
          Array.from({ length: 40 }, (_, i) => `Row ${i + 1} is here.`).join(
            '\n'
          )
      )
      await page.keyboard.press('Enter')
      await add(page, 'chosen')
      await expect(body(page).locator('blockquote img')).toHaveCount(
        before ? 1 : 0
      )
      const between = async (at: number) =>
        at >= (await span(page.locator('.qt-write__top'))).bottom &&
        at <= (await span(page.locator('.qt-write__toolbar'))).top
      // The caret's own line is generated content: its place is worked out.
      const mark = body(page).locator('.ProseMirror-gapcursor')
      const foot = () =>
        mark.evaluate((el) => {
          const line = getComputedStyle(el, '::after')
          return (
            el.getBoundingClientRect().top +
            parseFloat(line.top) +
            parseFloat(line.borderTopWidth)
          )
        })
      await expect.poll(async () => between(await foot())).toBe(true)
      await page.waitForTimeout(400)
      expect(await between(await foot())).toBe(true)
      expect(await between((await span(pictures(page))).bottom)).toBe(true)
      await page.keyboard.type('x')
      const line = body(page).locator('p').last()
      await expect(line).toHaveText('x')
      // The letter's own box: the line's has an empty strip under it, higher in
      // the stand-in face, and only the letter has to be seen.
      const letter = () =>
        line.evaluate((el) => {
          const words = document.createRange()
          words.selectNodeContents(el)
          return words.getClientRects()[0]!.bottom
        })
      await expect.poll(async () => between(await letter())).toBe(true)
    })

  // A slow browser tells of the page's own scroll under the notice only when
  // the picture is in, and that the caret has moved two frames later. The order
  // is played here: how fast this machine draws does not decide it.
  test('at the end of a long draft on a slow machine: the caret under the picture is seen', async ({
    page,
  }) => {
    await signedIn(page)
    await page.keyboard.type(
      Array.from({ length: 40 }, (_, i) => `Row ${i + 1} is here.`).join('\n')
    )
    await page.keyboard.press('Enter')
    await page.evaluate(() => {
      const seen = window as unknown as { __late: string[] }
      seen.__late = []
      let kept = false
      const keep = (event: Event) => {
        if (kept && event.isTrusted) event.stopImmediatePropagation()
      }
      window.addEventListener('selectionchange', keep, { capture: true })
      const text = document.querySelector('.ProseMirror')!
      const watch = new MutationObserver(() => {
        if (!text.querySelector('figure')) return
        watch.disconnect()
        kept = true
        seen.__late.push('scroll')
        document.dispatchEvent(new Event('scroll', { bubbles: true }))
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            kept = false
            seen.__late.push('caret')
            document.dispatchEvent(new Event('selectionchange'))
          })
        )
      })
      watch.observe(text, { childList: true })
    })
    await add(page, 'chosen')
    await page.waitForTimeout(400)
    expect(
      await page.evaluate(
        () => (window as unknown as { __late: string[] }).__late
      )
    ).toEqual(['scroll', 'caret'])
    const picture = await span(pictures(page))
    expect(picture.bottom).toBeLessThanOrEqual(
      (await span(page.locator('.qt-write__toolbar'))).top
    )
  })

  // The first case scrolls with no wheel or finger, as a scrollbar does, and
  // waits for a page at rest: in the moment of the choice the page follows the
  // caret once under the new notice, and undoes such a scroll. The second case
  // covers the moment that wait skips, for a wheel, which is left alone there.
  for (const when of [
    'while it was on its way',
    'by hand in the moment it was chosen',
  ])
    test(`scrolled away ${when}: the page stays there, and the next letter brings its line between the bars`, async ({
      page,
    }) => {
      const atOnce = when !== 'while it was on its way'
      await signedIn(page)
      await page.keyboard.type(
        Array.from({ length: 40 }, (_, i) => `Row ${i + 1} is here.`).join('\n')
      )
      await page.keyboard.press('Enter')
      const file = Buffer.from(await drawnPicture(page), 'base64')
      await control('/__hold?name=uploadIngress:issueTicket&on=1')
      // Before the page has drawn anything for the choice.
      if (atOnce)
        await page.evaluate(() =>
          document.querySelector('input[type=file]')!.addEventListener(
            'change',
            () => {
              window.dispatchEvent(new WheelEvent('wheel', { deltaY: -900 }))
              window.scrollBy(0, -900)
            },
            { capture: true, once: true }
          )
        )
      await page.locator('input[type=file]').setInputFiles({
        name: 'wall.png',
        mimeType: 'image/png',
        buffer: file,
      })
      await expect(page.getByText(/Adding the picture/)).toHaveCount(1)
      if (!atOnce) {
        // The page has followed the caret under the new notice, and rests.
        let was = NaN
        await expect
          .poll(
            async () => {
              const before = was
              was = await page.evaluate(() => window.scrollY)
              return was === before
            },
            { intervals: [150] }
          )
          .toBe(true)
        await page.evaluate(() => window.scrollBy(0, -900))
      }
      await page.waitForTimeout(200)
      await control('/__hold?name=uploadIngress:issueTicket&on=0')
      await expect(pictures(page)).toHaveCount(1)
      await expect(page.getByText(/Adding the picture/)).toHaveCount(0)
      await page.waitForTimeout(400)
      const top = async () =>
        (await span(page.locator('.qt-write__top'))).bottom
      const tools = async () =>
        (await span(page.locator('.qt-write__toolbar'))).top
      expect((await span(pictures(page))).top).toBeGreaterThan(await tools())
      await page.keyboard.type('x')
      const line = body(page).locator('p').last()
      await expect(line).toHaveText('x')
      await expect
        .poll(async () => {
          const at = (await span(line)).bottom
          return at >= (await top()) && at <= (await tools())
        })
        .toBe(true)
    })
})
