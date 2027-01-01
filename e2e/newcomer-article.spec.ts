import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from '@playwright/test'
import { WITH_PAGE_MS } from '../components/read/pageShown'
import {
  ARTICLE,
  ARTICLE_PATH,
  LINES,
  LONG_SENTENCE,
  TITLE,
} from './fixtures/read/article'
import { NO_PRICE_YET } from '../components/read/noPriceWords'
import { VIDEO_HOST } from './helpers/articleBar'
import {
  pointAt,
  seenFirst,
  sinceItCame,
  untilAfterItCame,
  watchPrimary,
} from './helpers/cameByItself'
import { networkQuiet } from './helpers/networkQuiet'
import { FONTS, setInAWideFont } from './helpers/wideFont'

// The article's own tip bar, built with the first-tip path and the wallet
// tip on (e2e/fixtures/read, READ_FIXTURE_FIRST_TIP=1 and
// READ_FIXTURE_WALLET_TIP=1). A first tip for another article ended unsent
// while no article bar was shown; this bar says it.

test.beforeEach(({ context }) =>
  context.route(VIDEO_HOST, (route) => route.abort())
)

/** The name the fixture's server counts under: each attempt its own, since a
 * retry has the id of the test it repeats. */
const runOf = ({ testId, retry }: TestInfo) => `${testId}-${retry}`

const SENTENCE =
  'Your account is ready. Your first tip of $10.25 to Aleksandra Wiśniewska-Kowalczyk for “Notes from the Northwind harbour” was not sent.'

test('the longest end sentence wraps in the bar: every word shown, nothing cut or pushed off screen', async ({
  page,
}, info) => {
  await page.goto(`${ARTICLE_PATH}?run=${runOf(info)}&firstTipEnd=elsewhere`)
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  const dock = page.locator('.qt-read__dock')
  const note = dock.locator('.qt-read__peek-words')
  await expect(note).toHaveText(SENTENCE)
  // Said here: the next bar does not say it again.
  await expect(page.locator('html')).not.toHaveAttribute(
    'data-first-tip-end',
    /.*/
  )
  const fit = await note.evaluate((el) => {
    const box = el.getBoundingClientRect()
    const lh = parseFloat(getComputedStyle(el).lineHeight)
    return {
      cut: el.scrollWidth > el.clientWidth + 1,
      rows: Math.round(box.height / lh),
      left: box.left,
      right: box.right,
      page: document.documentElement.scrollWidth,
      width: window.innerWidth,
    }
  })
  expect(fit.cut).toBe(false)
  expect(fit.rows).toBeGreaterThan(1)
  expect(fit.left).toBeGreaterThanOrEqual(0)
  expect(fit.right).toBeLessThanOrEqual(fit.width)
  expect(fit.page).toBeLessThanOrEqual(fit.width)
  // The bar's controls stay whole on screen beside it.
  for (const button of await dock.getByRole('button').all())
    await expect(button).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath('end-note.png') })
})

test('a late first tip stays blocked until confirmation arrives', async ({
  page,
}, info) => {
  await page.clock.install()
  await page.addInitScript((articleId) => {
    // The signed-in reader in the article fixture (convex-react.ts).
    const payload = btoa(JSON.stringify({ sub: 'u1|fixture-session' }))
    localStorage.setItem('__convexAuthJWT_fixture', `x.${payload}.y`)
    localStorage.setItem(
      'qt:first-tip:started',
      JSON.stringify({
        id: 'first-tip',
        articleId,
        user: 'u1',
        at: Date.now(),
        held: { requestId: 'press', until: Date.now() + 600_000 },
      })
    )
  }, ARTICLE._id)
  let accepted = false
  await page.route('**/fixture/api/query', (route) => {
    expect(route.request().postDataJSON().path).toBe('firstTips:state')
    return route.fulfill({
      json: {
        status: 'success',
        value: { status: accepted ? 'accepted' : 'held', lifeMs: 0 },
      },
    })
  })
  await page.goto(`${ARTICLE_PATH}?run=${runOf(info)}`)
  await expect(bar(page)).toContainText('Your first tip is still on its way.')
  await page.clock.fastForward(66_000)
  await expect(bar(page)).toContainText(
    'Still waiting for confirmation. No need to send again.'
  )
  expect(
    await page.evaluate(() => localStorage.getItem('qt:first-tip:started'))
  ).toContain('press')
  accepted = true
  await page.clock.fastForward(30_000)
  await expect(
    page
      .locator('.qt-toasts')
      .getByText('Your first tip was sent.', { exact: true })
  ).toBeVisible()
  expect(
    await page.evaluate(() => localStorage.getItem('qt:first-tip:started'))
  ).toBeNull()
})

test('a second tab follows the held request after its owner closes', async ({
  page,
  context,
}, info) => {
  await page.goto(`${ARTICLE_PATH}?run=${runOf(info)}-owner`)
  await page.evaluate(async (articleId) => {
    await new Promise<void>((ready) => {
      void navigator.locks.request('quilltip:first-tip', async () => {
        const payload = btoa(JSON.stringify({ sub: 'u1|fixture-session' }))
        localStorage.setItem('__convexAuthJWT_fixture', `x.${payload}.y`)
        localStorage.setItem(
          'qt:first-tip:started',
          JSON.stringify({
            id: 'first-tip',
            articleId,
            user: 'u1',
            at: Date.now(),
            askedAt: Date.now(),
            held: { requestId: 'original-press', until: Date.now() + 600000 },
          })
        )
        ready()
        await new Promise(() => {})
      })
    })
  }, ARTICLE._id)
  const other = await context.newPage()
  const calls: string[] = []
  await other.route('**/fixture/api/**', (route) => {
    const { path, args } = route.request().postDataJSON()
    calls.push(path)
    expect(path).toBe('firstTips:state')
    expect(JSON.stringify(args)).toContain('original-press')
    return route.fulfill({
      json: { status: 'success', value: { status: 'accepted' } },
    })
  })
  await other.goto(`${ARTICLE_PATH}?run=${runOf(info)}-observer`)
  await expect(
    other.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  expect(calls).toEqual([])
  await page.close()
  await expect(
    other
      .locator('.qt-toasts')
      .getByText('Your first tip was sent.', { exact: true })
  ).toBeVisible({ timeout: 10000 })
  expect(calls).toEqual(['firstTips:state'])
  expect(
    await other.evaluate(() => localStorage.getItem('qt:first-tip:started'))
  ).toBeNull()
})

// A signed-out reader's first tip from the bar (e2e/fixtures/read/cold.ts):
// a line, a press, the system's own passkey sheet, and the receipt.

type Passkey = {
  asked: number
  inTap: boolean[]
  make: () => void
  stop: (reason: string) => void
}
const passkey = (page: Page) =>
  page.evaluate(() => {
    const { asked, inTap } = (window as unknown as { passkey: Passkey }).passkey
    return { asked, inTap }
  })
const bar = (page: Page) => page.locator('.qt-read__dock')
const tip = (page: Page) =>
  bar(page).locator('[data-when="signed-out"] .qt-read__signin')
/** Whose line or article the button tips, or why the last press ended. */
const who = (page: Page) => bar(page).locator('.qt-read__who')
/** The bar at rest: one row, with the way to the article's own tip. */
const rest = (page: Page) => bar(page).locator('.qt-read__rest')
/** Where the bar is, and where its rule puts it (shell/dockMeasure.ts): in
 * the page's flow when the open bar takes more than two thirds of the small
 * view, or more than half of it with less than 8rem left over the bar, and
 * pinned otherwise. A bar that rests and is too tall for that stays pinned
 * all the same, its height capped to leave the larger of 8rem and half the
 * view over it, while its first rows fit under the cap: down to the tip
 * button's row, where that row is under the first one (side by side, the
 * bar is placed as before). The bar is measured open and whole, as the page
 * measures it, so the answer holds in any font. `capped`: the cap the rule
 * gives, in CSS px, or 0; `cappedAt`: the one the bar has. */
const placing = (page: Page) =>
  bar(page).evaluate((el) => {
    const dock = el as HTMLElement
    const ruler = document.createElement('div')
    ruler.style.cssText =
      'position:fixed;inset-block-start:0;inset-inline:0;block-size:100svh;visibility:hidden;pointer-events:none;contain:strict'
    document.body.append(ruler)
    const view =
      ruler.getBoundingClientRect().height ||
      document.documentElement.clientHeight
    ruler.remove()
    const rests = dock.hasAttribute('data-rests')
    const cappedAt = Number(dock.getAttribute('data-capped') ?? 0)
    const scrolled = dock.scrollTop
    // Whole: no cap while it is read, then the bar as it was.
    if (cappedAt) dock.removeAttribute('data-capped')
    if (rests) dock.setAttribute('data-measure', '')
    const box = dock.getBoundingClientRect()
    const open = dock.offsetHeight
    const first = dock.querySelector(':scope > .qt-read__top')
    const button = dock.querySelector(':scope > .qt-read__dock-row')
    const inRows =
      !!first &&
      !!button &&
      button.getBoundingClientRect().top >=
        first.getBoundingClientRect().bottom - 0.5
    const firstRows =
      inRows && button ? button.getBoundingClientRect().bottom - box.top : open
    if (rests) dock.removeAttribute('data-measure')
    if (cappedAt) dock.setAttribute('data-capped', String(cappedAt))
    dock.scrollTop = scrolled
    const rem =
      parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
    const share = open / view
    const tooTall = rests
      ? share > 2 / 3 || (share > 1 / 2 && view - open < 8 * rem)
      : share > 1 / 2
    const cap = Math.floor(view - Math.max(8 * rem, view / 2))
    const capped =
      rests && tooTall && inRows && firstRows <= cap + 0.5 ? cap : 0
    return {
      inFlow: dock.hasAttribute('data-in-flow'),
      byRule: tooTall && !capped,
      capped,
      cappedAt,
    }
  })
/** "by the rule" when the bar is placed and capped as its rule says, else
 * both, for the failure's message. */
const placedByRule = async (page: Page) => {
  const { inFlow, byRule, capped, cappedAt } = await placing(page)
  return inFlow === byRule && cappedAt === capped
    ? 'by the rule'
    : JSON.stringify({
        placed: { inFlow, capped: cappedAt },
        rule: { inFlow: byRule, capped },
      })
}
/** The article's tip, asked for from the bar at rest. */
async function openBar(page: Page) {
  await rest(page).getByRole('link', { name: 'Tip the article' }).tap()
  await expect(tip(page)).toBeVisible()
}
const LINE = 'Tomás Reyes wrote this line.'
/** The start of a longer sentence: two rows on a phone on its side, six or
 * more at 200% page zoom. */
const LONGER = 'For thirty years she wrote'
const WHOLE = 'Tomás Reyes wrote this article.'
/** What a signed-out press agrees to. */
const FINE =
  'Practice money on Stellar testnet, no cash value. A passkey makes your account, on these Terms.'
const NOT_MADE = 'No account was made. Nothing was sent.'
const receipt = (page: Page) => bar(page).locator('.qt-receipt')
const answer = (page: Page, how: 'make' | 'cancelled') =>
  page.evaluate((how) => {
    const { passkey } = window as unknown as { passkey: Passkey }
    if (how === 'make') passkey.make()
    else passkey.stop(how)
  }, how)
/** The ink on the line while its tip is asked for and sent. */
const ink = (page: Page) => page.locator('.qt-line-motion:not([data-lift])')

const PESOS = 'Two pesos to the boy who carried her bags.'
/** What the fixture's server was asked to send, and took. */
const sent = async (page: Page, run: string) => {
  const { requests, accepted } = (await (
    await page.request.get(`/api/tips?run=${run}`)
  ).json()) as { requests: number; accepted: unknown[] }
  return { requests, accepted }
}

/** A point on the line about two pesos, brought well above the bar. */
const pesosAt = (page: Page) =>
  page.evaluate(() => {
    const text = document.createRange()
    text.selectNodeContents(document.querySelectorAll('#read-body p')[1]!)
    const { top } = text.getClientRects()[0]!
    scrollBy({ top: top - 120, behavior: 'instant' })
    const line = text.getClientRects()[0]!
    return { x: line.left + 60, y: line.top + line.height / 2 }
  })
/** A tap on the line about two pesos. */
async function tapPesos(page: Page) {
  const { x, y } = await pesosAt(page)
  await page.touchscreen.tap(x, y)
}

/** A tap on the sentence that starts with `phrase`. */
async function tapLine(page: Page, phrase: string) {
  const at = await page.evaluate((phrase) => {
    const walker = document.createTreeWalker(
      document.querySelector('#read-body')!,
      NodeFilter.SHOW_TEXT
    )
    let node = walker.nextNode()
    while (node && !node.textContent!.includes(phrase)) node = walker.nextNode()
    const from = node!.textContent!.indexOf(phrase)
    const text = document.createRange()
    text.setStart(node!, from)
    text.setEnd(node!, from + phrase.length)
    const { top } = text.getClientRects()[0]!
    scrollBy({ top: top - 120, behavior: 'instant' })
    const line = text.getClientRects()[0]!
    return {
      x: line.left + Math.min(60, line.width / 2),
      y: line.top + line.height / 2,
    }
  }, phrase)
  await page.touchscreen.tap(at.x, at.y)
}

/** A system that draws the interface in a wide font draws it so from the
 * first frame, before the bar is placed (setInAWideFont, once the page is
 * there, adds the same rule and checks the font is wide). */
const wideFromTheStart = (page: Page) =>
  page.addInitScript(() => {
    addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style')
      style.textContent =
        ":root { --qt-font-ui: Verdana, 'DejaVu Sans' !important; }"
      document.head.append(style)
    })
  })

/** The article signed out, with nothing chosen, and the bar opened for the
 * article's tip (`resting`: left as the page opens, one row). */
async function signedOut(
  page: Page,
  run: string,
  query = '',
  { resting = false } = {}
) {
  await page.route(/^https:\/\/www\.youtube-nocookie\.com\//, (route) =>
    route.abort()
  )
  await page.goto(
    `${ARTICLE_PATH}?run=${run}&pay=signed-out&offer=high&cold=1${query}`
  )
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await networkQuiet(page)
  await expect(who(page)).toHaveText(WHOLE)
  if (!resting) await openBar(page)
}

/** Then a line chosen, and its press made ready (`loaded`: a step once the
 * page is there, before the line is chosen). */
async function cold(
  page: Page,
  run: string,
  query = '',
  loaded?: (page: Page) => Promise<void>
) {
  await signedOut(page, run, query, { resting: true })
  await loaded?.(page)
  await tapPesos(page)
  await expect(who(page)).toHaveText(LINE)
  await expect(tip(page)).toHaveAccessibleName('Tip this line $1')
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { passkey: { prepared: number } }).passkey
            .prepared
      )
    )
    .toBeGreaterThan(0)
  // The challenge is here a moment after it was asked for.
  await page.waitForTimeout(400)
}

test('a signed-out press on a line asks for the passkey inside the tap, and ends in its receipt', async ({
  page,
}, info) => {
  await cold(page, runOf(info))
  // What the press agrees to is read before it, and which line it is for.
  await expect(tip(page)).toHaveAccessibleDescription(
    `${LINE} ${FINE} ${PESOS}`
  )
  const height = (await bar(page).boundingBox())!.height
  await tip(page).tap()
  // The system's sheet, with none of ours over the text.
  await expect.poll(() => passkey(page)).toEqual({ asked: 1, inTap: [true] })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(tip(page)).toHaveAttribute('aria-busy', 'true')
  await expect(page.locator('mark.qt-mark[data-state~="chosen"]')).toHaveCount(
    1
  )
  expect((await bar(page).boundingBox())!.height).toBe(height)

  await answer(page, 'make')
  await expect(receipt(page).getByRole('heading')).toHaveText(
    'Sent $1 to Tomás Reyes',
    { timeout: 15_000 }
  )
  await expect(receipt(page)).toContainText('97.5% goes to Tomás.')
  await expect(receipt(page)).toContainText(
    'Practice money on testnet, no cash value.'
  )
  // The line is marked over it, so the receipt does not say it again.
  await expect(receipt(page).locator('blockquote')).toHaveCount(0)
  await expect(
    receipt(page).getByRole('button', { name: 'Share this line' })
  ).toBeVisible()
  expect((await passkey(page)).asked).toBe(1)
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

// The server prepares the first tip inside the gift's call, so the page can
// read that row before the call's reply.
test("a first tip whose own row is read before the gift's reply is sent once, and is never called an earlier tip", async ({
  page,
}, info) => {
  await cold(page, runOf(info), '&recent=own&giftRow=first')
  // Every word the bar says from the press to the receipt.
  await page.evaluate(() => {
    const said = new Set<string>()
    Object.assign(window, { said })
    const dock = document.querySelector('.qt-read__dock')!
    new MutationObserver(() => said.add(dock.textContent ?? '')).observe(dock, {
      subtree: true,
      childList: true,
      characterData: true,
    })
  })
  await tip(page).tap()
  await expect.poll(() => passkey(page)).toMatchObject({ asked: 1 })
  await answer(page, 'make')
  await expect(receipt(page).getByRole('heading')).toHaveText(
    'Sent $1 to Tomás Reyes',
    { timeout: 15_000 }
  )
  // The bar is let go under its receipt while the read still lists the tip as
  // open, and the same line is chosen again: this page's own tip holds
  // nothing, and is no earlier one.
  const button = bar(page).locator('.qt-read__control button')
  await expect(button).toHaveText('Tip Tomás $1')
  await expect(button).toBeHidden()
  await tapPesos(page)
  await expect(button).toHaveAccessibleName('Tip this line $1')
  await expect(button).toBeEnabled()
  // Nor when the read has caught up.
  await page.evaluate(() =>
    (window as unknown as { recent: { end: (as: string) => void } }).recent.end(
      'accepted'
    )
  )
  await expect(button).toHaveAccessibleName('Tip this line $1')
  const { requests, accepted } = await sent(page, runOf(info))
  expect(requests).toBe(1)
  expect(accepted).toMatchObject([{ cents: 100 }])
  const said = await page.evaluate(() =>
    [...(window as unknown as { said: Set<string> }).said].join(' | ')
  )
  expect(said).toContain('Sending')
  expect(said).not.toMatch(/earlier|Checking|not sent/i)
})

/** The challenges asked of the server, and whether the browser still counted
 * the tap at each passkey asked for. */
const asks = (page: Page) =>
  page.evaluate(() => {
    const { prepared, active } = (
      window as unknown as {
        passkey: { prepared: number; active: boolean[] }
      }
    ).passkey
    return { prepared, active }
  })

test('a signed-out press with no line chosen asks for the passkey on that tap, and tips the article', async ({
  page,
}, info) => {
  // As far as a phone's network may be from the server.
  await signedOut(page, runOf(info), '&prepareMs=600')
  // Reading the page costs the server nothing.
  await page.waitForTimeout(800)
  expect(await asks(page)).toEqual({ prepared: 0, active: [] })
  const height = (await bar(page).boundingBox())!.height
  await tip(page).tap()
  await expect(tip(page)).toHaveAttribute('aria-busy', 'true')
  await expect.poll(() => asks(page)).toEqual({ prepared: 1, active: [true] })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await bar(page).boundingBox())!.height).toBe(height)
  // The press is the article's: a line touched meanwhile does not take it.
  await tapPesos(page)
  await expect(who(page)).toHaveText(WHOLE)

  // Closed: the bar says so, with the same button, good for another press.
  await answer(page, 'cancelled')
  await expect(who(page)).toHaveText(NOT_MADE)
  await expect(tip(page)).not.toHaveAttribute('aria-busy')
  await tip(page).tap()
  await expect
    .poll(() => asks(page))
    .toEqual({ prepared: 1, active: [true, true] })
  await answer(page, 'make')
  await expect(receipt(page).getByRole('heading')).toHaveText(
    'Sent $1 to Tomás Reyes',
    { timeout: 15_000 }
  )
  const { accepted } = await sent(page, runOf(info))
  expect(accepted).toMatchObject([{ cents: 100 }])
  expect(JSON.stringify(accepted)).not.toContain(PESOS)
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

// The line opens the bar over its resting row, so a press meant for the row,
// or for the text beside it, can land on what the open bar has there.
for (const place of ['the resting row', 'the button’s place'] as const)
  for (const after of [0, 15, 30])
    test(`signed out, a line is tapped, and ${after} ms later ${place}: nothing is sent without a passkey`, async ({
      page,
    }, info) => {
      await signedOut(page, runOf(info), '', { resting: true })
      const line = await pesosAt(page)
      let target = rest(page).getByRole('link', { name: 'Tip the article' })
      if (place === 'the button’s place') {
        // Seen once, then the line is let go and the bar rests again.
        await page.touchscreen.tap(line.x, line.y)
        target = tip(page)
        await expect(target).toHaveAccessibleName('Tip this line $1')
      }
      await page.waitForTimeout(400)
      const { x, y, width, height } = (await target.boundingBox())!
      if (place === 'the button’s place') {
        await page.touchscreen.tap(line.x, line.y)
        await expect(tip(page)).toBeHidden()
        await page.waitForTimeout(400)
      }
      void page.touchscreen.tap(line.x, line.y)
      if (after) await new Promise((next) => setTimeout(next, after))
      await page.touchscreen.tap(x + width / 2, y + height / 2)
      await page.waitForTimeout(1_500)
      // At most the browser's own passkey sheet, asked for on that press.
      const { asked } = await passkey(page)
      expect(asked).toBeLessThanOrEqual(place === 'the resting row' ? 0 : 1)
      expect((await asks(page)).active).not.toContain(false)
      const none = { requests: 0, accepted: [] }
      expect(await sent(page, runOf(info))).toEqual(none)
      if (asked) await answer(page, 'cancelled')
      await page.waitForTimeout(600)
      expect(await sent(page, runOf(info))).toEqual(none)
      await expect(receipt(page)).toHaveCount(0)
      expect((await passkey(page)).asked).toBe(asked)
    })

test('a press with no line whose challenge is late: the sheet takes it over', async ({
  page,
}, info) => {
  await signedOut(page, runOf(info), '&prepareMs=6000')
  await tip(page).tap()
  await expect(tip(page)).toHaveAttribute('aria-busy', 'true')
  const sheet = page.getByRole('dialog')
  await expect(sheet).toBeVisible({ timeout: 10_000 })
  await expect(tip(page)).not.toHaveAttribute('aria-busy')
  expect((await asks(page)).active).toEqual([])
  // On the same challenge, with a tap of its own.
  await sheet.getByRole('button', { name: 'Create a passkey and tip $1' }).tap()
  await expect.poll(() => asks(page)).toEqual({ prepared: 1, active: [true] })
})

test('signed out, the bar is one line, one button at $1 and what a press agrees to', async ({
  page,
}, info) => {
  await cold(page, runOf(info))
  // One price: no amounts to choose before a first tip.
  await expect(bar(page).getByRole('radio')).toHaveCount(0)
  await expect(
    bar(page).getByRole('link', { name: 'Terms', exact: true })
  ).toHaveAttribute('href', '/terms')
  for (const name of ['I have an account', 'Use a wallet'])
    await expect(
      bar(page).getByText(name, { exact: true }).filter({ visible: true })
    ).toBeInViewport({ ratio: 1 })
  // Keeping and sharing the line are in the bar, after who wrote it, and
  // nowhere else on the page.
  for (const name of [/^Keep/, /^Share/]) {
    const act = page.getByRole('button', { name }).filter({ visible: true })
    await expect(act).toHaveCount(1)
    await expect(bar(page).getByRole('button', { name })).toBeInViewport({
      ratio: 1,
    })
    const box = (await act.boundingBox())!
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
  }
  // Said once, and the whole bar keeps under half of the screen.
  await expect(page.getByText(/testnet/).filter({ visible: true })).toHaveCount(
    1
  )
  const { height } = (await bar(page).boundingBox())!
  expect(height).toBeLessThanOrEqual(page.viewportSize()!.height / 2)
  // With the line let go the bar rests again; opened, it is for the article.
  await page.keyboard.press('Escape')
  await expect(who(page)).toHaveText(WHOLE)
  await expect(rest(page)).toBeVisible()
  await expect(tip(page)).toBeHidden()
  await openBar(page)
  await expect(tip(page)).toHaveAccessibleName('Tip Tomás $1')
  expect((await bar(page).boundingBox())!.height).toBeLessThanOrEqual(height)
})

test('signed out, the bar rests as one row until the reader reaches for it', async ({
  page,
}, info) => {
  await signedOut(page, runOf(info), '', { resting: true })
  // One row: how a line is tipped, and the way to the article's own tip.
  await expect(rest(page)).toHaveText(/Tap a sentence to tip Tomás\./)
  await expect(tip(page)).toBeHidden()
  await expect(
    bar(page).getByRole('button').filter({ visible: true })
  ).toHaveCount(0)
  await expect(
    bar(page).getByRole('link').filter({ visible: true })
  ).toHaveText(['Tip the article'])
  // A link: a tap before the page scripts run goes to the sign-in page.
  const chip = rest(page).getByRole('link', { name: 'Tip the article' })
  await expect(chip).toHaveAttribute('href', /\?returnTo=/)
  const box = (await chip.boundingBox())!
  expect(box.height).toBeGreaterThanOrEqual(44)
  await expect(chip).toBeInViewport({ ratio: 1 })
  const atRest = (await bar(page).boundingBox())!.height
  expect(atRest).toBeLessThanOrEqual(page.viewportSize()!.height / 8)
  expect((await passkey(page)).asked).toBe(0)

  // Its link opens the bar on the article's tip, with focus on it. The
  // whole bar is pinned: no cap at a phone's own size.
  await openBar(page)
  await expect(rest(page)).toBeHidden()
  await expect(bar(page)).not.toHaveAttribute('data-in-flow')
  await expect(bar(page)).not.toHaveAttribute('data-capped')
  await expect(tip(page)).toBeFocused()
  await expect(tip(page)).toHaveAccessibleName('Tip Tomás $1')
  await expect(tip(page)).toHaveAccessibleDescription(`${WHOLE} ${FINE}`)
  expect((await asks(page)).prepared).toBe(0)
  // Reading on puts it away again, and the focus it held is on its link.
  await page.mouse.wheel(0, 240)
  await expect(rest(page)).toBeVisible()
  await expect(tip(page)).toBeHidden()
  await expect(chip).toBeFocused()
  expect((await bar(page).boundingBox())!.height).toBe(atRest)

  // A line opens it for that line, and keeps it open while the reader reads on.
  await tapPesos(page)
  await expect(who(page)).toHaveText(LINE)
  await expect(tip(page)).toBeVisible()
  await page.mouse.wheel(0, 240)
  await page.waitForTimeout(300)
  await expect(tip(page)).toBeVisible()
  await expect(who(page)).toHaveText(LINE)
})

// With a line chosen the button names the line, so who wrote it stands above.
// In larger text that is beside Keep and Share, in room those have anyway.
for (const [name, width, height, scale] of [
  ['a small phone at 200% text', 320, 568, 200],
  ['a phone at 200% text', 390, 664, 200],
  ['a phone at 150% text', 390, 664, 150],
  ['a phone at 200% page zoom', 195, 422, 100],
] as const)
  for (const [font, wide] of FONTS)
    test(`${name}, ${width} by ${height}, in ${font}: the button names the line, who wrote it stands beside Keep and Share, and the bar is no taller for it`, async ({
      page,
    }, info) => {
      test.skip(!info.project.name.endsWith('-390'), 'Its own view')
      await page.setViewportSize({ width, height })
      await page.addInitScript(
        (scale) =>
          addEventListener('DOMContentLoaded', () => {
            document.documentElement.style.fontSize = `${scale}%`
          }),
        scale
      )
      if (wide) await wideFromTheStart(page)
      for (const [writer, shown] of [
        ['', 'Tomás Reyes'],
        // Fifty letters: cut after two rows, never over a button.
        ['fifty', 'Wolf'],
      ] as const) {
        await page.goto(
          `${ARTICLE_PATH}?run=${runOf(info)}&pay=signed-out&offer=high&cold=1&writer=${writer}`
        )
        await expect(
          page.getByRole('heading', { level: 1, name: TITLE })
        ).toBeVisible()
        await networkQuiet(page)
        await tapPesos(page)
        await expect(tip(page)).toHaveAccessibleName('Tip this line $1')
        await expect(tip(page)).toHaveAccessibleDescription(
          /^\S.* wrote this line\. Practice money on Stellar testnet, no cash value\./
        )
        await expect.poll(() => placedByRule(page)).toBe('by the rule')
        // The price, on the button, and what a press agrees to.
        for (const part of [
          tip(page),
          bar(page).getByRole('link', { name: 'Terms' }),
        ])
          if (width >= 320) await expect(part).toBeInViewport({ ratio: 1 })
        const seen = await bar(page).evaluate((el, shown) => {
          const bar = el as HTMLElement
          const box = (part: Element | Range) => part.getBoundingClientRect()
          const who = bar.querySelector<HTMLElement>('.qt-read__who')!
          const letters = document.createRange()
          const text = document
            .createTreeWalker(who, NodeFilter.SHOW_TEXT)
            .nextNode()!
          letters.setStart(text, 0)
          letters.setEnd(text, shown.length)
          const row = box(who)
          const apart = (part: string) => {
            const other = box(bar.querySelector(part)!)
            return (
              row.right <= other.left + 0.5 || row.bottom <= other.top + 0.5
            )
          }
          const label = bar.querySelector('.qt-read__control .qt-tip__button')!
          const open = bar.scrollHeight
          const look = getComputedStyle(who)
          const seen = {
            said: letters.toString(),
            // The letters are drawn, in the row, with nothing over them.
            readable:
              letters.getClientRects().length > 0 &&
              [...letters.getClientRects()].every(
                ({ left, right, top, bottom }) =>
                  left >= row.left - 0.5 &&
                  right <= row.right + 0.5 &&
                  bottom <= row.bottom + 1 &&
                  !!document
                    .elementFromPoint((left + right) / 2, (top + bottom) / 2)
                    ?.closest('.qt-read__who')
              ),
            size: parseFloat(look.fontSize) >= 12,
            rows: Math.round(row.height / parseFloat(look.lineHeight)) <= 2,
            beside: apart('.qt-read__acts'),
            above: apart('.qt-read__control .qt-tip__button'),
            // The whole label is on the button.
            whole: [label, ...label.querySelectorAll('*')].every(
              (part) =>
                part.scrollWidth <= part.clientWidth + 1 ||
                getComputedStyle(part).overflowX === 'visible'
            ),
            taller: 0,
          }
          who.style.setProperty('display', 'none', 'important')
          seen.taller = open - bar.scrollHeight
          who.style.removeProperty('display')
          return seen
        }, shown)
        expect(seen).toEqual({
          said: shown,
          readable: true,
          size: true,
          rows: true,
          beside: true,
          above: true,
          whole: true,
          taller: 0,
        })
      }
    })

// A tip on a text of the Quilltip Library does not go to its author. A reader
// whom a shared line brought into the middle of the text has not passed the
// words under its title: they stand beside the button, in any size of text.
test.describe('on a line of the Quilltip Library', () => {
  const PAYEE = 'Tips go to Quilltip, not to the author.'
  /** The text signed out, in this size of text and this font from its first
   * frame, before the bar is placed. */
  async function text(
    page: Page,
    info: TestInfo,
    { credit = 'library', scale = 100, wide = false } = {}
  ) {
    await page.addInitScript(
      (scale) =>
        addEventListener('DOMContentLoaded', () => {
          document.documentElement.style.fontSize = `${scale}%`
        }),
      scale
    )
    if (wide) await wideFromTheStart(page)
    await page.goto(
      `${ARTICLE_PATH}?run=${runOf(info)}&pay=signed-out&offer=high&cold=1&credit=${credit}`
    )
    await expect(
      page.getByRole('heading', { level: 1, name: TITLE })
    ).toBeVisible()
    await networkQuiet(page)
  }
  const says = (page: Page, words: string) =>
    expect(who(page)).toHaveText(words, { useInnerText: true })

  test('the bar says who wrote it and who is paid, for a line and for the whole text', async ({
    page,
  }, info) => {
    await text(page, info)
    await openBar(page)
    await says(page, `Joseph Conrad wrote this article. ${PAYEE}`)
    await tapPesos(page)
    await says(page, `Joseph Conrad wrote this line. ${PAYEE}`)
    await expect(tip(page)).toHaveAccessibleName('Tip Quilltip $1')
  })

  test('where the author is paid, or nobody wrote it for readers, it says no more than before', async ({
    page,
  }, info) => {
    await text(page, info, { credit: 'sample' })
    await tapPesos(page)
    await says(page, 'Written to test Quilltip.')
    await text(page, info, { credit: '' })
    await tapPesos(page)
    await says(page, LINE)
  })

  // With less room (larger text, page zoom) the author's name is the header's
  // to say, and who is paid stays.
  const WROTE =
    'Robert Bontine Cunninghame Graham of Gartmore wrote this line. '
  for (const [name, width, height, scale, wrote] of [
    ['a small phone', 320, 568, 100, WROTE],
    ['a small phone at 200% text', 320, 568, 200, ''],
    ['a phone at 150% text', 390, 664, 150, ''],
    ['a phone at 200% text', 390, 664, 200, ''],
    ['a phone on its side', 844, 390, 100, WROTE],
    ['a phone on its side at 200% text', 844, 390, 200, ''],
    ['a phone at 200% page zoom', 195, 422, 100, ''],
    ['a small phone at 200% page zoom', 160, 284, 100, ''],
  ] as const)
    for (const [font, wide] of FONTS)
      test(`${name}, ${width} by ${height}, in ${font}: who is paid is whole beside the button, and the text keeps half of the screen`, async ({
        page,
      }, info) => {
        test.skip(!info.project.name.endsWith('-390'), 'Its own view')
        await page.setViewportSize({ width, height })
        await text(page, info, { credit: 'long', scale, wide })
        await tapPesos(page)
        await says(page, `${wrote}${PAYEE}`)
        await expect.poll(() => placedByRule(page)).toBe('by the rule')
        const { inFlow } = await placing(page)
        // Pinned. On its side at 200% text the letters' width decides whether
        // the bar's first rows fit under its cap. With wider ones the bar is
        // in the page, by that rule: there it is read where it stands.
        if (width < height || scale === 100) expect(inFlow).toBe(false)
        if (inFlow)
          await who(page).evaluate((el) =>
            el.scrollIntoView({ block: 'start', behavior: 'instant' })
          )
        // As large before the page knows who is here: the bar is placed then.
        const letters = await bar(page).evaluate((bar) =>
          ['auto', 'on'].map((known) => {
            bar.setAttribute('data-cold', known)
            const payee = bar.querySelector('.qt-read__payee')!
            return parseFloat(getComputedStyle(payee).fontSize)
          })
        )
        expect(letters[0]).toBe(letters[1])
        expect(letters[1]).toBeGreaterThanOrEqual(11)
        const seen = await bar(page).evaluate((bar) => {
          const box = (part: Element | Range) => part.getBoundingClientRect()
          const words = document.createRange()
          words.selectNodeContents(bar.querySelector('.qt-read__payee')!)
          const said = box(words)
          const button = box(
            bar.querySelector('.qt-read__control .qt-tip__button')!
          )
          const acts = box(bar.querySelector('.qt-read__acts')!)
          const apart = (a: DOMRect, b: DOMRect) =>
            a.right <= b.left + 0.5 ||
            b.right <= a.left + 0.5 ||
            a.bottom <= b.top + 0.5 ||
            b.bottom <= a.top + 0.5
          // Each row's own first letters: nothing lies over them.
          const covered = [...words.getClientRects()].filter(
            ({ left, top, height }) =>
              !document
                .elementFromPoint(left + 4, top + height / 2)
                ?.closest('.qt-read__payee')
          ).length
          return {
            inBar:
              said.left >= box(bar).left &&
              said.right <= box(bar).right &&
              said.top >= box(bar).top,
            covered,
            clear: apart(said, button) && apart(said, acts),
            first: said.top <= button.top || said.right <= button.left,
            button: button.top >= 0 && button.bottom <= innerHeight + 0.5,
            text: box(bar).top / innerHeight,
          }
        })
        expect(seen).toMatchObject({
          inBar: true,
          covered: 0,
          clear: true,
          first: true,
          button: true,
        })
        if (!inFlow) expect(seen.text).toBeGreaterThanOrEqual(0.495)
        await page.screenshot({ path: info.outputPath('payee.png') })
      })
})

test('"Use a wallet" opens the wallet sheet, and no passkey is asked for', async ({
  page,
}, info) => {
  await cold(page, runOf(info))
  await bar(page).locator('[data-wallet-tip-action]').tap()
  await expect(page.locator('[data-wallet-tip]')).toBeVisible()
  expect((await passkey(page)).asked).toBe(0)
})

test('"Sent $1" stands on the button before the receipt rises over the bar', async ({
  page,
}, info) => {
  await cold(page, runOf(info))
  // What each frame shows, from the press on.
  await page.evaluate(() => {
    const seen: string[] = []
    Object.assign(window, { seen })
    const look = () => {
      // The one shown: the signed-out button, then the new reader's own.
      const button = [
        ...document.querySelectorAll<HTMLElement>(
          '.qt-read__when :is(.qt-read__signin, .qt-tip__button)'
        ),
      ].find((node) => node.getBoundingClientRect().height)
      const drawn = document.querySelectorAll(
        '.qt-line-motion:not([data-lift])'
      ).length
      const now = document.querySelector('.qt-receipt')
        ? 'receipt'
        : button
          ? button.textContent!.replace(/\s+/g, ' ').trim()
          : 'no button'
      const line = `${now} | ink ${drawn}`
      if (seen.at(-1) !== line) seen.push(line)
      requestAnimationFrame(look)
    }
    look()
  })
  await tip(page).tap()
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  await expect(ink(page)).toHaveCount(1)
  await answer(page, 'make')
  await expect(receipt(page).getByRole('heading')).toBeVisible({
    timeout: 15_000,
  })
  const seen = await page.evaluate(
    () => (window as unknown as { seen: string[] }).seen
  )
  const words = seen.map((line) => line.split(' | ')[0]!)
  expect(words).not.toContain('no button')
  expect(words[words.indexOf('receipt') - 1]).toBe('Sent $1')
  // Drawn at the press and kept to the end: never put down and drawn again.
  const drawn = seen.map((line) => line.endsWith('ink 1'))
  const first = drawn.indexOf(true)
  const last = words.indexOf('Sent $1')
  expect(first).toBeGreaterThan(-1)
  expect(drawn.slice(first, last)).not.toContain(false)
})

// The tip is handed to the bar once its account is open. The controller says
// "sending" a moment later, and no draw in between may step back.
test('from the press to "Sent", the words on the button only go forward', async ({
  page,
}, info) => {
  await cold(page, runOf(info))
  await page.evaluate(() => {
    const seen: string[] = []
    Object.assign(window, { seen })
    const dock = document.querySelector('.qt-read__dock')!
    // Every change of the bar, also one that no frame shows.
    new MutationObserver(() => {
      const button = [
        ...dock.querySelectorAll<HTMLElement>('.qt-tip__button'),
      ].find((node) => node.getBoundingClientRect().height)
      if (!button) return
      const words = button.innerText.replace(/\s+/g, ' ').trim()
      if (seen.at(-1) !== words) seen.push(words)
    }).observe(dock, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    })
  })
  await tip(page).tap()
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  await answer(page, 'make')
  await expect(receipt(page).getByRole('heading')).toBeVisible({
    timeout: 15_000,
  })
  const seen = await page.evaluate(
    () => (window as unknown as { seen: string[] }).seen
  )
  const sending = seen.slice(
    seen.findIndex((words) => words.startsWith('Sending')),
    seen.indexOf('Sent $1')
  )
  expect(sending.length).toBeGreaterThan(0)
  // "Sending $1" with what it waits for under it, each said once.
  for (const words of sending) expect(words).toMatch(/^Sending \$1 \S/)
  expect(new Set(sending).size).toBe(sending.length)
  expect((await sent(page, runOf(info))).requests).toBe(1)
})

test('the first receipt says where the money came from, the next one only what is left', async ({
  page,
}, info) => {
  await cold(page, runOf(info), '&exact=1')
  await tip(page).tap()
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  await answer(page, 'make')
  const small = receipt(page).locator('.qt-receipt__small')
  await expect(small).toHaveText(
    '$4.00 left of $5.00 from Quilltip. Practice money on testnet, no cash value.',
    { timeout: 15_000 }
  )
  await atRest(receipt(page))
  expect(await fits(small)).toEqual(WHOLE_ON_SCREEN)
  await page.screenshot({ path: info.outputPath('first-receipt.png') })

  // The text takes no tap until the bar under the receipt has let the sent
  // tip go.
  const button = bar(page).locator('.qt-read__control button')
  await expect(button).toHaveText('Tip Tomás $1')
  await tapLine(page, LONGER)
  await expect(receipt(page)).toHaveCount(0)
  await expect(button).toHaveAccessibleName('Tip this line $1')
  // The bar takes no press for a second after it changes by itself.
  await page.waitForTimeout(1_200)
  await button.tap()
  await expect(small).toHaveText(
    '$3.00 left. Practice money on testnet, no cash value.',
    { timeout: 15_000 }
  )
})

test('with less motion asked for, the receipt comes at once', async ({
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await cold(page, runOf(info))
  await tip(page).tap()
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  await answer(page, 'make')
  await expect(receipt(page).getByRole('heading')).toBeVisible({
    timeout: 15_000,
  })
  expect(
    await receipt(page).evaluate((el) => getComputedStyle(el).transform)
  ).toBe('none')
})

for (const colorScheme of ['light', 'dark'] as const)
  test(`the words stay readable on the ink while the tip is sent: ${colorScheme}`, async ({
    page,
  }, info) => {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
    await cold(page, runOf(info))
    await tip(page).tap()
    await expect(ink(page)).toHaveCount(1)
    await page.waitForTimeout(600)
    const ratios = await page.evaluate(() => {
      const ctx = document.createElement('canvas').getContext('2d', {
        willReadFrequently: true,
      })!
      const light = (color: string) => {
        ctx.clearRect(0, 0, 1, 1)
        ctx.fillStyle = color
        ctx.fillRect(0, 0, 1, 1)
        const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].map((v) => {
          const c = v / 255
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
        })
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
      }
      const words = light(
        getComputedStyle(
          document.querySelector(
            '#read-body mark.qt-mark[data-state~="chosen"]'
          )!
        ).color
      )
      return [...document.querySelectorAll('.qt-line-motion > *')]
        .map((part) => getComputedStyle(part).backgroundColor)
        .filter((color) => !/(, ?0\)|\/ ?0\)|transparent)$/.test(color))
        .map((color) => {
          const behind = light(color)
          return (
            (Math.max(words, behind) + 0.05) / (Math.min(words, behind) + 0.05)
          )
        })
    })
    expect(ratios.length).toBeGreaterThan(0)
    for (const ratio of ratios) expect(ratio).toBeGreaterThanOrEqual(4.5)
  })

test('a passkey the reader closes sends nothing, says so in the bar, and the same button asks again', async ({
  page,
}, info) => {
  await cold(page, runOf(info))
  await tip(page).tap()
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  await answer(page, 'cancelled')
  await expect(who(page)).toHaveText(NOT_MADE)
  await expect(tip(page)).toHaveAccessibleName('Tip this line $1')
  await expect(tip(page)).not.toHaveAttribute('aria-busy')
  await expect(ink(page)).toHaveCount(0)
  await expect(receipt(page)).toHaveCount(0)
  // No sheet comes over the line, which is still chosen.
  await page.waitForTimeout(600)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('mark.qt-mark[data-state~="chosen"]')).toHaveCount(
    1
  )
  await tip(page).tap()
  await expect
    .poll(() => passkey(page))
    .toEqual({ asked: 2, inTap: [true, true] })
  await answer(page, 'make')
  await expect(receipt(page).getByRole('heading')).toHaveText(
    'Sent $1 to Tomás Reyes',
    { timeout: 15_000 }
  )
})

test('a passkey the browser refuses at once: the next press is seen, then the same words answer it', async ({
  page,
}, info) => {
  await cold(page, runOf(info), '&refuseFrom=1')
  await tip(page).tap()
  await expect(who(page)).toHaveText(NOT_MADE)
  // What the bar says, frame by frame, from here.
  await page.evaluate(() => {
    const said: string[] = []
    Object.assign(window, { said })
    const look = () => {
      const now = document.querySelector('.qt-read__dock .qt-read__who')!
      if (said.at(-1) !== now.textContent) said.push(now.textContent!)
      requestAnimationFrame(look)
    }
    look()
  })
  await tip(page).tap()
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { said: string[] }).said)
    )
    .toEqual([NOT_MADE, LINE, NOT_MADE])
  await expect(tip(page)).not.toHaveAttribute('aria-busy')
  expect((await passkey(page)).asked).toBe(2)
  expect(await sent(page, runOf(info))).toEqual({ requests: 0, accepted: [] })
})

test('a passkey sheet left alone for five minutes, then a press twelve minutes later: that tap asks again', async ({
  page,
}, info) => {
  await page.clock.install()
  await cold(page, runOf(info))
  await tip(page).tap()
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  // Ours comes under the system's, then both go.
  await page.clock.fastForward(7_000)
  await expect(page.getByRole('dialog')).toHaveCount(1)
  await page.clock.fastForward(5 * 60_000)
  await answer(page, 'cancelled')
  await expect(who(page)).toHaveText(NOT_MADE)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.clock.fastForward(12 * 60_000)
  await tip(page).tap()
  await expect.poll(() => asks(page)).toMatchObject({ active: [true, true] })
  await expect(tip(page)).toHaveAttribute('aria-busy', 'true')
  await expect(who(page)).toHaveText(LINE)
  await answer(page, 'make')
  await expect(receipt(page).getByRole('heading')).toHaveText(
    'Sent $1 to Tomás Reyes',
    { timeout: 15_000 }
  )
})

test('a press right after a closed passkey waits for the next challenge, then asks again on that tap', async ({
  page,
}, info) => {
  await cold(page, runOf(info), '&nextMs=1200')
  await tip(page).tap()
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  await answer(page, 'cancelled')
  await expect(who(page)).toHaveText(NOT_MADE)
  await tip(page).tap()
  await expect(tip(page)).toHaveAttribute('aria-busy', 'true')
  await expect
    .poll(() => asks(page))
    .toEqual({ prepared: 1, active: [true, true] })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await answer(page, 'make')
  await expect(receipt(page).getByRole('heading')).toHaveText(
    'Sent $1 to Tomás Reyes',
    { timeout: 15_000 }
  )
  expect(await sent(page, runOf(info))).toMatchObject({
    accepted: [{ cents: 100, target: { passage: { text: PESOS } } }],
  })
})

test('a line pressed before its challenge is here: the same tap asks for the passkey', async ({
  page,
}, info) => {
  await cold(page, runOf(info), '&prepareMs=1500')
  await tip(page).tap()
  await expect(tip(page)).toHaveAttribute('aria-busy', 'true')
  await expect.poll(() => asks(page)).toEqual({ prepared: 1, active: [true] })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await answer(page, 'cancelled')
  await expect(who(page)).toHaveText(NOT_MADE)
})

const tapTwice = async (page: Page) => {
  const box = (await tip(page).boundingBox())!
  const at = [box.x + box.width / 2, box.y + box.height / 2] as const
  await page.touchscreen.tap(...at)
  await page.touchscreen.tap(...at)
}

test('a double tap is one press: no sheet comes over the passkey', async ({
  page,
}, info) => {
  await cold(page, runOf(info))
  await tapTwice(page)
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  // Long enough for a sheet to open, if the second tap had asked for one.
  await page.waitForTimeout(800)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(tip(page)).toHaveAttribute('aria-busy', 'true')
  expect((await passkey(page)).asked).toBe(1)
})

/** The article signed out, its press ready (`line`: on a chosen sentence),
 * and the page's own record of when it came in front of the reader
 * (components/read/pageShown.ts) in the case's hands: it came just now, until
 * `beenHere`. */
async function justCame(page: Page, run: string, line: boolean) {
  await page.addInitScript(() => {
    const read = performance.getEntriesByName.bind(performance)
    performance.getEntriesByName = (name, type) => {
      const { cameAt } = window as unknown as { cameAt?: number }
      return name === 'first-contentful-paint' && cameAt !== undefined
        ? [{ startTime: cameAt } as PerformanceEntry]
        : read(name, type)
    }
  })
  await (line ? cold : signedOut)(page, run, '&arrive=real')
  await page.evaluate(() =>
    Object.assign(window, { cameAt: performance.now() + 60_000 })
  )
}
/** The page has been in front of the reader for longer than the limit. */
async function beenHere(page: Page) {
  await page.evaluate(() => Object.assign(window, { cameAt: 0 }))
  await page.waitForFunction((ms) => performance.now() > ms, WITH_PAGE_MS)
}
/** Long enough for a passkey to be asked for, had the page kept a press. */
const LATER_MS = 1_200

for (const line of [true, false])
  test(`a signed-out press that comes with the page, on ${line ? 'a chosen sentence' : 'the whole article'}: the sheet at once, for that and $1, and a passkey only for the press in it`, async ({
    page,
  }, info) => {
    await justCame(page, runOf(info), line)
    await tip(page).tap()
    const sheet = page.getByRole('dialog')
    await expect(sheet).toBeVisible()
    const create = sheet.getByRole('button', {
      name: 'Create a passkey and tip $1',
    })
    await expect(create).toBeVisible()
    await expect(sheet.getByText('Tomás Reyes')).toBeVisible()
    await expect(sheet.getByText(PESOS)).toHaveCount(line ? 1 : 0)
    await page.waitForTimeout(LATER_MS)
    expect(await passkey(page)).toEqual({ asked: 0, inTap: [] })
    expect(await sent(page, runOf(info))).toEqual({ requests: 0, accepted: [] })
    await create.tap()
    await expect.poll(() => passkey(page)).toEqual({ asked: 1, inTap: [true] })
    await answer(page, 'make')
    await expect(receipt(page).getByRole('heading')).toHaveText(
      'Sent $1 to Tomás Reyes',
      { timeout: 15_000 }
    )
    const { accepted } = await sent(page, runOf(info))
    expect(accepted).toMatchObject([{ cents: 100 }])
  })

for (const ms of [120, 300])
  test(`a signed-out press that comes with the page, tapped again ${ms} ms later: the sheet stays, nothing asks for a passkey, not after Back either, and one later press does`, async ({
    page,
  }, info) => {
    await justCame(page, runOf(info), true)
    const box = (await tip(page).boundingBox())!
    const at = [box.x + box.width / 2, box.y + box.height / 2] as const
    await page.touchscreen.tap(...at)
    await page.waitForTimeout(ms)
    await page.touchscreen.tap(...at)
    const sheet = page.getByRole('dialog')
    await expect(sheet).toBeVisible()
    await page.waitForTimeout(LATER_MS)
    await expect(sheet).toHaveCount(1)
    await expect(sheet).toBeVisible()
    expect((await passkey(page)).asked).toBe(0)
    await page.goBack()
    await expect(sheet).toHaveCount(0)
    await beenHere(page)
    await page.waitForTimeout(LATER_MS)
    expect((await passkey(page)).asked).toBe(0)
    await expect(tip(page)).toHaveAccessibleName('Tip this line $1')
    await tip(page).tap()
    await expect.poll(() => passkey(page)).toEqual({ asked: 1, inTap: [true] })
    await expect(sheet).toHaveCount(0)
    expect(await sent(page, runOf(info))).toEqual({ requests: 0, accepted: [] })
  })

const WAITING = 'Getting ready. Press again to stop.'
/** Long enough for the press's wait to have ended, had it gone on. */
const PAST_THE_WAIT = 4_600

test('a press that waits for its challenge says so, with its way out, in the bar', async ({
  page,
}, info) => {
  await signedOut(page, runOf(info), '&prepareMs=3000')
  const height = (await bar(page).boundingBox())!.height
  await tip(page).tap()
  await expect(who(page)).toHaveText(WAITING)
  await expect(tip(page)).toHaveAttribute('aria-busy', 'true')
  await expect(
    page.getByRole('status').filter({ hasText: WAITING })
  ).toHaveCount(1)
  expect((await bar(page).boundingBox())!.height).toBe(height)
  await page.screenshot({ path: info.outputPath('waiting.png') })
  // The challenge comes: the same tap asks for the passkey.
  await expect.poll(() => asks(page)).toEqual({ prepared: 1, active: [true] })
  await expect(who(page)).toHaveText(WHOLE)
})

for (const [how, stop] of [
  [
    'a second press',
    async (page: Page) => {
      // Past a double tap: a press of its own.
      await page.waitForTimeout(600)
      await tip(page).tap()
    },
  ],
  ['Escape', (page: Page) => page.keyboard.press('Escape')],
] as const)
  test(`${how} while the press waits ends the wait: nothing asked, nothing sent`, async ({
    page,
  }, info) => {
    await signedOut(page, runOf(info), '&prepareMs=2000')
    await tip(page).tap()
    await expect(who(page)).toHaveText(WAITING)
    await stop(page)
    await expect(who(page)).toHaveText(NOT_MADE)
    await expect(tip(page)).not.toHaveAttribute('aria-busy')
    await page.waitForTimeout(PAST_THE_WAIT)
    expect((await asks(page)).active).toEqual([])
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(await sent(page, runOf(info))).toMatchObject({ accepted: [] })
    // The same button asks again, on its own tap.
    await tip(page).tap()
    await expect.poll(() => asks(page)).toEqual({ prepared: 1, active: [true] })
  })

test('a double tap while the press waits is one press: it still waits, then asks on that tap', async ({
  page,
}, info) => {
  await signedOut(page, runOf(info), '&prepareMs=1500')
  await tapTwice(page)
  await expect(who(page)).toHaveText(WAITING)
  await expect(tip(page)).toHaveAttribute('aria-busy', 'true')
  await expect.poll(() => asks(page)).toEqual({ prepared: 1, active: [true] })
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('the page changes while the press waits: its wait ends, with no passkey, sheet or words for it', async ({
  page,
}, info) => {
  await signedOut(page, runOf(info), '&prepareMs=2000')
  await tip(page).tap()
  await expect(who(page)).toHaveText(WAITING)
  // The app's own navigation: the address changes, the bar stays.
  await page.evaluate(() => history.pushState(null, '', '/tomas'))
  await expect(tip(page)).not.toHaveAttribute('aria-busy')
  await expect(who(page)).not.toHaveText(WAITING)
  await expect(who(page)).not.toHaveText(NOT_MADE)
  await page.waitForTimeout(PAST_THE_WAIT)
  expect((await asks(page)).active).toEqual([])
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('a passkey nobody answers: the sheet comes with where to look and a way out', async ({
  page,
}, info) => {
  await cold(page, runOf(info))
  await tip(page).tap()
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  const sheet = page.getByRole('dialog')
  await expect(sheet).toContainText('Look for a passkey prompt', {
    timeout: 10_000,
  })
  await sheet.getByRole('button', { name: 'Cancel' }).tap()
  // The sheet goes, and the bar says it; nothing was sent.
  await expect(sheet).toHaveCount(0)
  await expect(who(page)).toHaveText(NOT_MADE)
  await expect(tip(page)).toHaveAccessibleName('Tip this line $1')
  await expect(tip(page)).not.toHaveAttribute('aria-busy')
  expect(await sent(page, runOf(info))).toEqual({ requests: 0, accepted: [] })
})

test('"Try again" after a press on something else sends the tip the sheet names', async ({
  page,
}, info) => {
  // Its first challenge is late, so the press on the line opens the sheet.
  await cold(page, runOf(info), '&prepareMs=6000&laterMs=60')
  await tip(page).tap()
  const sheet = page.getByRole('dialog')
  await expect(sheet).toContainText(PESOS, { timeout: 10_000 })
  await sheet.getByRole('button', { name: 'Create a passkey and tip $1' }).tap()
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  const again = sheet.getByRole('button', { name: 'Try again' })
  await expect(again).toBeVisible({ timeout: 12_000 })
  // Closed with the passkey still up; then the line let go, and the article's
  // own tip pressed.
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  await page.waitForTimeout(600)
  await page.keyboard.press('Escape')
  await expect(who(page)).toHaveText(WHOLE)
  await page.waitForTimeout(600)
  await openBar(page)
  await tip(page).tap()
  // The passkey that is up is the line's, and the sheet says so.
  await expect(sheet).toContainText(PESOS)
  await again.tap()
  await expect.poll(async () => (await passkey(page)).asked).toBe(2)
  await expect(sheet).toContainText(PESOS)
  await answer(page, 'make')
  await expect
    .poll(async () => (await sent(page, runOf(info))).accepted, {
      timeout: 15_000,
    })
    .toMatchObject([{ cents: 100, target: { passage: { text: PESOS } } }])
})

test('a line chosen while the article’s tip is under way: the bar says it was not sent, and nothing is, then or after a reload', async ({
  page,
}, info) => {
  // Its challenge is late, so the press opens the sheet.
  await signedOut(page, runOf(info), '&prepareMs=6000')
  await tip(page).tap()
  const sheet = page.getByRole('dialog')
  await sheet.getByRole('button', { name: 'Create a passkey and tip $1' }).tap()
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  // The sheet closed with the passkey still up, then a line chosen.
  await expect(sheet).toContainText('Look for a passkey prompt', {
    timeout: 12_000,
  })
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  await page.waitForTimeout(600)
  await tapPesos(page)
  await expect(who(page)).toHaveText(LINE)
  await answer(page, 'make')
  await expect(bar(page)).toContainText(
    'Your account is ready. The tip was not sent.',
    { timeout: 15_000 }
  )
  const nothing = async () => {
    // Longer than a tip waits to be taken up.
    await page.waitForTimeout(2_000)
    expect(await sent(page, runOf(info))).toEqual({ requests: 0, accepted: [] })
    expect(
      await page.evaluate(() =>
        [localStorage, sessionStorage].flatMap((kept) =>
          Object.entries({ ...kept }).filter(
            ([key, value]) =>
              /first-?tip|intent|outbox/i.test(key) &&
              /"(amount|cents)"/.test(String(value))
          )
        )
      )
    ).toEqual([])
  }
  await nothing()
  await page.reload()
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await nothing()
})

/** Waits until the page and the bar hold still: the bar's box, the chosen
 * line and the page's scroll read the same twice, 450 ms apart. A move of
 * the page (a line brought above the bar, the bar put in the flow) has
 * then ended, and so has the check of a smooth move (300 ms after it was
 * asked, in LineEngine). Each read waits for two of the page's frames first, so still
 * means still across frames: a page that draws no frame for a while is
 * waited for, not read as still. */
const heldStill = async (page: Page) => {
  let last = ''
  await expect
    .poll(
      async () => {
        const now = await page.evaluate(async () => {
          await new Promise((drawn) =>
            requestAnimationFrame(() => requestAnimationFrame(drawn))
          )
          const box = document
            .querySelector('.qt-read__dock')
            ?.getBoundingClientRect()
          const line = [
            ...document.querySelectorAll('mark.qt-mark[data-state~="chosen"]'),
          ].flatMap((mark) =>
            [...mark.getClientRects()].map((row) => Math.round(row.top))
          )
          return JSON.stringify([
            box && [Math.round(box.top), Math.round(box.height)],
            line,
            Math.round(scrollY),
          ])
        })
        const same = now === last
        last = now
        return same
      },
      { intervals: [450] }
    )
    .toBe(true)
}

/** A classic scrollbar in the bar, 30 px wide, where the engine draws one
 * so (the bar's own view is then that much narrower). */
const CLASSIC_SCROLLBAR = '.qt-read__dock::-webkit-scrollbar { width: 30px; }'

/** The key that walks the bar's controls: WebKit on macOS tabs to buttons
 * and links with Alt+Tab, unless the system's keyboard navigation is on. */
const tabTo = (browserName: string, back = false) =>
  `${browserName === 'webkit' ? 'Alt+' : ''}${back ? 'Shift+' : ''}Tab`

// Where the open bar sits: at 200% text on a phone on its side it is in
// the page's flow. A view as narrow as a phone at 200% page zoom is near
// the shares, and the font's width decides the side: there the place is
// asserted from the rule and the bar's measured height, and at 200% text as
// a fixed answer too. With larger text there, in the wide font (as wide on
// every machine), the words of a closed passkey push the button's row past
// the cap as the capped bar draws them: the bar is then in the flow, in view
// with its words. In the usual font, and with a classic scrollbar, the
// machine's font and engine decide which; the bar, its words and its button
// are in view either way.
for (const [name, width, height, size, flow, fonts, style, after] of [
  [
    'a phone on its side at 200% text',
    740,
    360,
    '200%',
    true,
    [FONTS[0]],
    '',
    'flow',
  ],
  [
    'a phone at 200% page zoom, 195 by 422',
    195,
    422,
    '100%',
    false,
    FONTS,
    '',
    'either',
  ],
  [
    'a phone at 200% page zoom, 201 by 357',
    201,
    357,
    '100%',
    false,
    FONTS,
    '',
    'either',
  ],
  [
    'a phone at 200% page zoom, 201 by 377',
    201,
    377,
    '100%',
    false,
    FONTS,
    '',
    'either',
  ],
  [
    'a phone at 200% page zoom and 137.5% text, 201 by 357',
    201,
    357,
    '137.5%',
    false,
    [FONTS[0]],
    '',
    'either',
  ],
  [
    'a phone at 200% page zoom and 137.5% text, 201 by 357',
    201,
    357,
    '137.5%',
    false,
    [FONTS[1]],
    '',
    'flow',
  ],
  [
    'a phone at 200% page zoom and 125% text with a classic scrollbar, 201 by 357',
    201,
    357,
    '125%',
    false,
    [FONTS[0]],
    CLASSIC_SCROLLBAR,
    'either',
  ],
] as const)
  for (const [font, wide] of fonts)
    test(`${name}, in ${font}: after a closed passkey the bar, its sentence and its button are in view`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width, height })
      await page.addInitScript(
        ([size, style]) => {
          addEventListener('DOMContentLoaded', () => {
            document.documentElement.style.fontSize = size
            if (!style) return
            const sheet = document.createElement('style')
            sheet.textContent = style
            document.head.append(sheet)
          })
        },
        [size, style] as const
      )
      if (wide) await wideFromTheStart(page)
      await cold(page, runOf(info), '', async (page) => {
        if (wide) await setInAWideFont(page)
      })
      if (flow) await expect(bar(page)).toHaveAttribute('data-in-flow', '')
      await expect.poll(() => placedByRule(page)).toBe('by the rule')
      await tip(page).scrollIntoViewIfNeeded()
      await heldStill(page)
      // With larger text the bar is capped until the passkey's words.
      if (after === 'flow' && !flow)
        await expect(bar(page)).toHaveAttribute('data-capped')
      await tip(page).tap()
      await expect.poll(async () => (await passkey(page)).asked).toBe(1)
      // The reader reads on in the bar, to its foot, while the passkey is
      // asked for (a bar with nothing more to show does not move).
      await bar(page).evaluate((el) => {
        el.scrollTop = el.scrollHeight
      })
      await answer(page, 'cancelled')
      await expect(who(page)).toHaveText(NOT_MADE)
      await heldStill(page)
      if (after === 'flow') {
        await expect(bar(page)).toHaveAttribute('data-in-flow', '')
        await expect(bar(page)).not.toHaveAttribute('data-capped')
      }
      // In a capped bar the words take its width, with Keep and Share
      // under them.
      if ((await bar(page).getAttribute('data-capped')) !== null) {
        const words = (await who(page).boundingBox())!
        for (const name of ['Keep this line', 'Share']) {
          const under = (await bar(page)
            .getByRole('button', { name })
            .boundingBox())!
          expect(under.y, name).toBeGreaterThanOrEqual(
            words.y + words.height - 0.5
          )
        }
      }
      // Every line of each, with nothing over it (the page's header is).
      for (const part of [who(page), tip(page)]) {
        await expect.poll(() => wholeInView(part)).toBe(true)
        expect(
          await part.evaluate((el) => {
            const words = document.createRange()
            words.selectNodeContents(el)
            return [...words.getClientRects()]
              .filter((line) => line.width > 1 && line.height > 1)
              .filter((line) => {
                const top = document.elementFromPoint(
                  line.left + line.width / 2,
                  line.top + line.height / 2
                )
                return !top || !el.contains(top)
              }).length
          })
        ).toBe(0)
      }
    })

/** Where the chosen line is, top to bottom, with the header's room (the
 * page's `scroll-padding-top`) and how many rows it takes. */
const chosenLine = (page: Page) =>
  page.evaluate(() => {
    const rows = [
      ...document.querySelectorAll('mark.qt-mark[data-state~="chosen"]'),
    ]
      .flatMap((mark) => [...mark.getClientRects()])
      .filter((row) => row.width > 1 && row.height > 1)
    return {
      top: Math.round(Math.min(...rows.map((row) => row.top))),
      bottom: Math.round(Math.max(...rows.map((row) => row.bottom))),
      rows: new Set(rows.map((row) => Math.round(row.top))).size,
      room: Math.round(
        parseFloat(
          getComputedStyle(document.documentElement).scrollPaddingTop
        ) || 0
      ),
      // The header's height while it is hidden (its room is then not in
      // `room`): a line brought under a header that hid since is that
      // much lower than the room now.
      hid:
        parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue(
            '--qt-pushed-header-h'
          )
        ) > 0
          ? 0
          : Math.round(
              document
                .querySelector('.qt-pushed__header')
                ?.getBoundingClientRect().height ?? 0
            ),
    }
  })

/** A phone on its side keeps room for its home indicator under the page
 * (20 px) and for its camera at each side (62 px). No browser here has
 * them, so the page's own names for them are set. */
const SIDEWAYS_INSETS =
  ':root { --qt-safe-bottom: 20px !important; --qt-safe-left: 62px !important; --qt-safe-right: 62px !important; }'

/** The article's text alone made larger, the bar as it was: a sentence is
 * then taller than the room over the bar in any font. */
const TALL_TEXT = '#read-body p { font-size: 2.5rem !important; }'

for (const [name, width, height, phrase, kept, style, wide] of [
  // A phone on its side with the browser's bars shown: the open bar is
  // under half of what is left. A sentence that fits over the bar is
  // there whole, clear of the header.
  ['a phone on its side', 740, 290, LINES.pesos, 'whole', '', false],
  [
    'a phone on its side, a longer sentence',
    740,
    290,
    LONGER,
    'whole',
    '',
    false,
  ],
  // With the insets a phone has there: the inset under the bar is a
  // fifth of what the bar may take, and the bar still opens pinned, in
  // the usual font and in a wide one. (At 812 x 265 in the wide font one
  // more line of the bar's fine sentence would leave it pinned by a few
  // pixels only.)
  ...FONTS.flatMap(
    ([font, wide]) =>
      [
        [
          `a phone on its side, with its insets, in ${font}`,
          874,
          292,
          LINES.pesos,
          'whole',
          SIDEWAYS_INSETS,
          wide,
        ],
        [
          `a smaller phone on its side, with its insets, in ${font}`,
          812,
          265,
          LINES.pesos,
          'whole',
          SIDEWAYS_INSETS,
          wide,
        ],
      ] as const
  ),
  // The smallest phone on its side: the bar is still under half, by a
  // few pixels. One more line of its fine sentence would put it in the
  // page's flow, as the rule says, and this case would then not hold.
  ['a small phone on its side', 667, 250, LINES.pesos, 'either', '', false],
  // A sentence taller than the room over the bar is kept by its start.
  [
    'a phone on its side, a sentence taller than the room over the bar',
    740,
    290,
    LONGER,
    'start',
    TALL_TEXT,
    false,
  ],
] as const)
  test(`${name}: the bar rests as one row, and opens pinned under the chosen line`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height })
    if (style)
      await page.addInitScript((css) => {
        addEventListener('DOMContentLoaded', () => {
          const sheet = document.createElement('style')
          sheet.textContent = css
          document.head.append(sheet)
        })
      }, style)
    await signedOut(page, runOf(info), '', { resting: true })
    if (wide) await setInAWideFont(page)
    const top = () =>
      bar(page).evaluate((el) => Math.round(el.getBoundingClientRect().top))
    // At rest: pinned, a small part of the view, and the hint in whole words.
    await expect(bar(page)).not.toHaveAttribute('data-in-flow')
    await expect(rest(page)).toBeVisible()
    const atRest = height - (await top())
    expect(atRest).toBeLessThan(height / 3)
    expect(
      await rest(page)
        .locator('.qt-read__rest-hint')
        .evaluate((el) => {
          const words = document.createRange()
          words.selectNodeContents(el)
          return new Set(
            [...words.getClientRects()]
              .filter((line) => line.width > 1)
              .map((line) => Math.round(line.top))
          ).size
        })
    ).toBeLessThanOrEqual(3)

    await tapLine(page, phrase)
    await expect(who(page)).toHaveText(LINE)
    await expect(tip(page)).toHaveAccessibleName('Tip this line $1')
    // Once the page has brought the line over the bar.
    await heldStill(page)
    // Open: more of the view than at rest (half or more in a narrow one),
    // still pinned at the foot of the view, with its button in view, and
    // whole: no cap.
    await expect(bar(page)).not.toHaveAttribute('data-in-flow')
    await expect(bar(page)).not.toHaveAttribute('data-capped')
    const barTop = await top()
    expect(height - barTop).toBeGreaterThan(atRest + 24)
    // On its side the bar keeps under half of the view, inset and all. A
    // wide font may take one more line there: the bar is pinned all the
    // same, with two thirds of the view at most.
    if (width > height)
      expect(height - barTop).toBeLessThan(wide ? (height * 2) / 3 : height / 2)
    expect(
      await bar(page).evaluate((el) =>
        Math.round(el.getBoundingClientRect().bottom)
      )
    ).toBe(height)
    await expect(tip(page)).toBeInViewport({ ratio: 1 })
    // The other ways in are in view too, side by side or each on its
    // row, never one over the other and never under the inset.
    const ways = await bar(page).evaluate((el) =>
      [
        ...el.querySelectorAll<HTMLElement>(
          '.qt-read__cold-act, .qt-tip__button[data-quiet]'
        ),
      ]
        .filter((way) => way.getClientRects().length > 0)
        .map((way) => {
          const words = document.createRange()
          words.selectNodeContents(way)
          const box = words.getBoundingClientRect()
          return {
            left: box.left,
            right: box.right,
            top: box.top,
            bottom: box.bottom,
          }
        })
    )
    expect(ways).toHaveLength(2)
    for (const way of ways) {
      expect(way.top).toBeGreaterThanOrEqual(barTop)
      expect(way.bottom).toBeLessThanOrEqual(
        height - (style === SIDEWAYS_INSETS ? 20 : 0) + 1
      )
    }
    const [first, second] = ways
    if (!first || !second) throw new Error('The bar has two other ways in.')
    expect(
      first.right <= second.left ||
        second.right <= first.left ||
        first.bottom <= second.top ||
        second.bottom <= first.top
    ).toBe(true)
    // The chosen line, every row of it: under the header's room, and over
    // the bar when it fits there. A line taller than that room starts
    // under the header's room, and the reader reads on from its start.
    const line = await chosenLine(page)
    const fits = line.bottom - line.top <= barTop - line.room
    expect(line.top).toBeGreaterThanOrEqual(line.room - 1)
    if (kept !== 'either') expect(fits).toBe(kept === 'whole')
    if (fits) expect(line.bottom).toBeLessThanOrEqual(barTop)
    else {
      expect(line.rows).toBeGreaterThanOrEqual(3)
      expect(line.top).toBeLessThanOrEqual(line.room + line.hid + 1)
    }
  })

/** The controls a keyboard reaches in the bar, in order, as their names. */
const controls = (page: Page) =>
  bar(page).evaluate((el) =>
    [
      ...el.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'
      ),
    ]
      .filter((part) => part.getClientRects().length > 0)
      .filter((part) => getComputedStyle(part).visibility === 'visible')
      .map(
        (part) => part.textContent!.trim() || part.getAttribute('aria-label')!
      )
  )

/** Whether a part of the bar is whole inside the bar's own view and the
 * page's, to half a pixel: a scroll inside the bar stops at a whole pixel,
 * and a bar drawn in a wide font may be a part of one taller. */
const wholeInView = (part: Locator) =>
  part.evaluate((el) => {
    const view = el.closest('.qt-read__dock')!.getBoundingClientRect()
    const box = el.getBoundingClientRect()
    return (
      box.height > 0 &&
      box.top >= Math.max(0, view.top) - 0.5 &&
      box.bottom <= Math.min(innerHeight, view.bottom) + 0.5
    )
  })

/** Whether the focused element is whole inside the bar's own view and the
 * page's, and where the page and the bar are scrolled. */
const focusPlace = (page: Page) =>
  page.evaluate(async () => {
    // Once the frame after the focus is drawn.
    await new Promise((done) =>
      requestAnimationFrame(() => requestAnimationFrame(done))
    )
    const focused = document.activeElement as HTMLElement
    const dock = document.querySelector('.qt-read__dock')!
    const view = dock.getBoundingClientRect()
    const box = focused.getBoundingClientRect()
    return {
      name: focused.textContent!.trim() || focused.getAttribute('aria-label'),
      inBar: dock.contains(focused),
      whole:
        box.top >= view.top - 0.5 &&
        box.bottom <= view.bottom + 0.5 &&
        box.top >= 0 &&
        box.bottom <= innerHeight + 0.5,
      page: Math.round(scrollY),
    }
  })

// Page Zoom 200% on a phone upright: a view 201 px wide, 357 high with its
// bars shown and 377 with them put away (and 195 by 422, the view earlier
// cases here used for it). The open bar is near two thirds of such a view,
// and on
// which side of it depends on the font. Either way it stays pinned: whole
// where it fits, else no taller than leaves the article its room, the rest
// of it scrolled inside. So nothing here asserts which.
for (const [width, height] of [
  [195, 422],
  [201, 357],
  [201, 377],
] as const)
  for (const [font, wide] of FONTS)
    for (const [sentence, phrase] of [
      ['a sentence', LINES.pesos],
      ['a long sentence', LONGER],
    ] as const)
      test(`a phone at 200% page zoom, ${width} by ${height}, in ${font}, ${sentence} chosen: the bar stays pinned under it with the article's room over it, and every control is in reach`, async ({
        page,
        browserName,
      }, info) => {
        await page.setViewportSize({ width, height })
        if (wide) await wideFromTheStart(page)
        await signedOut(page, runOf(info), '', { resting: true })
        if (wide) await setInAWideFont(page)
        const rem = await page.evaluate(() =>
          parseFloat(getComputedStyle(document.documentElement).fontSize)
        )
        const top = () =>
          bar(page).evaluate((el) => el.getBoundingClientRect().top)
        // At rest: pinned, one row, placed and capped as its rule says.
        await expect(bar(page)).not.toHaveAttribute('data-in-flow')
        await expect.poll(() => placedByRule(page)).toBe('by the rule')
        await expect(rest(page)).toBeInViewport({ ratio: 1 })
        expect(height - (await top())).toBeLessThan(height / 3)

        // A chosen sentence opens it pinned at the foot of the view, never
        // more than two thirds of it, with 8rem over it, its button whole
        // in view and the sentence's start under the header.
        await tapLine(page, phrase)
        await expect(who(page)).toHaveText(LINE)
        await expect(tip(page)).toHaveAccessibleName('Tip this line $1')
        await heldStill(page)
        await expect(bar(page)).not.toHaveAttribute('data-in-flow')
        await expect.poll(() => placedByRule(page)).toBe('by the rule')
        const barTop = await top()
        const placed = await bar(page).evaluate((el) => ({
          bottom: Math.round(el.getBoundingClientRect().bottom),
          height: el.getBoundingClientRect().height,
          // The whole open bar, the part scrolled inside it too.
          whole: el.scrollHeight,
          cap: Number(el.getAttribute('data-capped') ?? Infinity),
          sideways: el.scrollWidth - el.clientWidth,
        }))
        info.annotations.push({
          type: 'open bar',
          description: `${placed.whole} of ${height} px (${Math.round((placed.whole / height) * 100)}%), ${Number.isFinite(placed.cap) ? `capped at ${placed.cap}` : 'whole'}`,
        })
        expect(placed.bottom).toBe(height)
        expect(placed.height).toBeLessThanOrEqual(placed.cap)
        expect(placed.sideways).toBe(0)
        expect(height - barTop).toBeLessThanOrEqual((height * 2) / 3 + 0.5)
        expect(barTop).toBeGreaterThanOrEqual(8 * rem - 0.5)
        await expect(tip(page)).toBeInViewport({ ratio: 1 })
        const button = (await tip(page).boundingBox())!
        expect(button.y).toBeGreaterThanOrEqual(barTop - 0.5)
        expect(button.y + button.height).toBeLessThanOrEqual(height + 0.5)
        // The sentence begins at the page's room from the top, or as much
        // nearer to it as it needs to end 8px over the bar.
        const line = await chosenLine(page)
        const start = barTop - 8 - (line.bottom - line.top)
        expect(line.top).toBeGreaterThanOrEqual(
          (start < 0 ? line.room : Math.min(line.room, start)) - 1
        )
        expect(line.top).toBeLessThan(barTop)

        // "Use a wallet" is in reach: in view, or a scroll inside the bar
        // away, and the page stays where it is.
        const wallet = bar(page).getByRole('button', { name: 'Use a wallet' })
        const pageAt = await page.evaluate(() => Math.round(scrollY))
        const more = await bar(page).evaluate(
          (el) => el.scrollHeight - el.clientHeight
        )
        if (more > 0) {
          await page.mouse.move(width / 2, height - 40)
          await page.mouse.wheel(0, 600)
          await expect
            .poll(() =>
              bar(page).evaluate((el) =>
                Math.round(el.scrollHeight - el.clientHeight - el.scrollTop)
              )
            )
            .toBeLessThanOrEqual(1)
        }
        expect(await page.evaluate(() => Math.round(scrollY))).toBe(pageAt)
        await expect.poll(() => wholeInView(wallet)).toBe(true)
        await expect(who(page)).toHaveText(LINE)

        // Every control is reached by Tab, and each is whole in the bar's
        // view and the page's when focused, back up as well.
        const names = await controls(page)
        expect(names).toEqual([
          'Keep this line',
          'Share',
          'Tip this line $1',
          'Terms',
          'I have an account',
          'Use a wallet',
        ])
        await bar(page).evaluate((el) => {
          el.scrollTop = 0
        })
        await bar(page).getByRole('button', { name: names[0] }).focus()
        const order = [...names, ...names.toReversed().slice(1)]
        for (const [at, name] of order.entries()) {
          if (at > 0)
            await page.keyboard.press(tabTo(browserName, at >= names.length))
          const place = await focusPlace(page)
          expect({
            name: place.name,
            inBar: place.inBar,
            whole: place.whole,
          }).toEqual({
            name,
            inBar: true,
            whole: true,
          })
          // A capped bar scrolls itself for focus, never the page.
          if (more > 0) expect(place.page).toBe(pageAt)
        }
      })

// A view so short that the capped bar is little taller than a control (320
// by 256, a cap of 128 px): a control reached by Tab, forward or back, is
// brought whole into the bar's view with only the home indicator's room
// under it (read.css), and the page never moves for it.
test('a short view, 320 by 256: every control reached by Tab in the capped bar is whole in its view, and the page holds still', async ({
  page,
  browserName,
}, info) => {
  await page.setViewportSize({ width: 320, height: 256 })
  await signedOut(page, runOf(info), '', { resting: true })
  await tapLine(page, LINES.pesos)
  await expect(who(page)).toHaveText(LINE)
  await expect(tip(page)).toHaveAccessibleName('Tip this line $1')
  await heldStill(page)
  await expect(bar(page)).toHaveAttribute('data-capped')
  await expect(bar(page)).not.toHaveAttribute('data-in-flow')
  const names = await controls(page)
  expect(names).toContain('Tip this line $1')
  const pageAt = await page.evaluate(() => {
    document.querySelector('.qt-read__dock')!.scrollTop = 0
    const at = scrollY
    const moved = { far: 0 }
    ;(window as { moved?: typeof moved }).moved = moved
    addEventListener('scroll', () => {
      moved.far = Math.max(moved.far, Math.abs(scrollY - at))
    })
    return Math.round(at)
  })
  await bar(page).getByRole('button', { name: names[0] }).focus()
  const order = [...names, ...names.toReversed().slice(1)]
  for (const [at, name] of order.entries()) {
    if (at > 0)
      await page.keyboard.press(tabTo(browserName, at >= names.length))
    expect(await focusPlace(page)).toEqual({
      name,
      inBar: true,
      whole: true,
      page: pageAt,
    })
  }
  // Not even for a frame between the keys.
  expect(
    await page.evaluate(
      () => (window as { moved?: { far: number } }).moved!.far
    )
  ).toBe(0)
})

// During a first tip the capped bar keeps its height (its parts are only
// unseen), so the reader may have scrolled it when the receipt comes. The
// receipt stands over the bar from its top, in a bar that no longer
// scrolls (read.css): its heading is whole in the bar's view all the same.
for (const when of ['before the press', 'while the tip is sent'] as const)
  test(`a phone at 200% page zoom, 201 by 357: the reader scrolls the capped bar ${when}, and the receipt's heading is whole in its view, the page held still`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: 201, height: 357 })
    // The bar's scroll at the moment the receipt is put in it. Observers
    // are called in the order they were made, so this one, made before the
    // page's own code, reads the scroll before the bar's own watch acts.
    await page.addInitScript(() => {
      const receiptAt: number[] = []
      Object.assign(window, { receiptAt })
      new MutationObserver((records) => {
        for (const record of records)
          for (const node of record.addedNodes) {
            if (!(node instanceof Element)) continue
            const receipts = node.matches('.qt-receipt')
              ? [node]
              : [...node.querySelectorAll('.qt-receipt')]
            for (const part of receipts)
              if (part.parentElement?.matches('.qt-read__dock'))
                receiptAt.push(part.parentElement.scrollTop)
          }
      }).observe(document, { childList: true, subtree: true })
    })
    await cold(page, runOf(info))
    await heldStill(page)
    await expect(bar(page)).toHaveAttribute('data-capped')
    await expect(bar(page)).not.toHaveAttribute('data-in-flow')
    // A turn of the wheel over the bar, as far as the room over its
    // button's row allows: the bar scrolls, and the button stays whole in
    // view.
    let room = 0
    const scrollBar = async () => {
      const over = await bar(page).evaluate((el) => {
        const view = el.getBoundingClientRect()
        const row = el
          .querySelector(':scope > .qt-read__dock-row')!
          .getBoundingClientRect()
        const top =
          view.top + (parseFloat(getComputedStyle(el).paddingTop) || 0)
        return {
          room: Math.min(
            row.top - top,
            el.scrollHeight - el.clientHeight - el.scrollTop
          ),
          x: view.left + view.width / 2,
          y: view.top + view.height / 2,
        }
      })
      room = over.room
      expect(room).toBeGreaterThan(8)
      await page.mouse.move(over.x, over.y)
      await page.mouse.wheel(0, Math.floor(room) - 4)
      await expect
        .poll(() => bar(page).evaluate((el) => el.scrollTop))
        .toBeGreaterThan(0)
      await heldStill(page)
    }
    const late = when === 'while the tip is sent'
    if (!late) await scrollBar()
    await expect.poll(() => wholeInView(tip(page))).toBe(true)
    // The answer to the tip waits until it is let go.
    if (late) await page.request.get(`/api/hold?run=${runOf(info)}`)
    // A tap where the button is drawn: a tap on the locator could scroll
    // the bar to it first.
    const button = (await tip(page).boundingBox())!
    await page.touchscreen.tap(
      button.x + button.width / 2,
      button.y + button.height / 2
    )
    await expect.poll(async () => (await passkey(page)).asked).toBe(1)
    await answer(page, 'make')
    if (late) {
      await expect
        .poll(async () => (await sent(page, runOf(info))).requests, {
          timeout: 15_000,
        })
        .toBe(1)
      await scrollBar()
    }
    const pageAt = await page.evaluate(() => Math.round(scrollY))
    if (late) await page.request.get(`/api/release?run=${runOf(info)}`)
    const heading = receipt(page).getByRole('heading')
    await expect(heading).toHaveText('Sent $1 to Tomás Reyes', {
      timeout: 15_000,
    })
    // Once the receipt has risen: read on its way up, its heading passes
    // through the view.
    await receipt(page).evaluate((el) =>
      Promise.all(
        el
          .getAnimations({ subtree: true })
          .filter(
            (run) => run.effect?.getComputedTiming().iterations !== Infinity
          )
          .map((run) => run.finished.catch(() => undefined))
      )
    )
    await heldStill(page)
    // How far the heading stands under the receipt's top, and the bar's
    // scroll as the receipt came: a scroll no greater than that would leave
    // the heading whole even in a receipt drawn that far up.
    const under = await heading.evaluate(
      (el) =>
        el.getBoundingClientRect().top -
        el.closest('.qt-receipt')!.getBoundingClientRect().top
    )
    const at = await page.evaluate(
      () => (window as unknown as { receiptAt: number[] }).receiptAt
    )
    info.annotations.push({
      type: 'receipt scroll',
      description: `scroll ${at.join(', ')} as the receipt came; heading ${under} px under its top; room ${room}`,
    })
    expect(at).toHaveLength(1)
    expect(
      at[0],
      `the bar's scroll as the receipt came, over the heading's ${under} px under the receipt's top (room ${room})`
    ).toBeGreaterThan(under)
    expect({
      heading: await wholeInView(heading),
      page: await page.evaluate(() => Math.round(scrollY)),
    }).toEqual({ heading: true, page: pageAt })
  })

// At 200% text on a phone the open bar is pinned and not capped. A Tab walk
// through it moves focus only: WebKit once moved the page at each key, for
// a control with a negative scroll margin.
for (const [width, height] of [
  [390, 844],
  [320, 568],
] as const)
  test(`at 200% text on a phone, ${width} by ${height}: a Tab walk forward and back through the open bar leaves the page where it was`, async ({
    page,
    browserName,
  }, info) => {
    await page.setViewportSize({ width, height })
    await page.addInitScript(() => {
      addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = '200%'
      })
    })
    await cold(page, runOf(info))
    await heldStill(page)
    await expect(bar(page)).not.toHaveAttribute('data-capped')
    await expect(bar(page)).not.toHaveAttribute('data-in-flow')
    const names = await controls(page)
    expect(names.length).toBeGreaterThan(3)
    const pageAt = await page.evaluate(() => scrollY)
    await bar(page)
      .locator(
        'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
      .filter({ visible: true })
      .first()
      .focus()
    const order = [...names, ...names.toReversed().slice(1)]
    // Every step is read, then all are compared at once.
    const walk = []
    for (const [at] of order.entries()) {
      if (at > 0)
        await page.keyboard.press(tabTo(browserName, at >= names.length))
      walk.push(
        await page.evaluate(async () => {
          // Once a move the key started would have run.
          await new Promise((done) => setTimeout(done, 200))
          await new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(done))
          )
          const focused = document.activeElement as HTMLElement
          return {
            name:
              focused.textContent!.trim() || focused.getAttribute('aria-label'),
            page: scrollY,
          }
        })
      )
    }
    expect(walk.map((step) => step.name)).toEqual(order)
    expect(walk.map((step) => step.page)).toEqual(order.map(() => pageAt))
  })

// After a first tip the receipt stands over a capped bar that keeps its height
// under it, so the bar could still be scrolled. Tab and Shift+Tab over the
// receipt's controls scroll the receipt in its own box: each control is
// whole in it, the bar under it stays at its top, and the page stays.
test('a phone at 200% page zoom, 320 by 256: after a first tip, Tab and Shift+Tab over the receipt over the capped bar bring each control whole into it, and neither the bar nor the page moves', async ({
  page,
  browserName,
}, info) => {
  await page.setViewportSize({ width: 320, height: 256 })
  await cold(page, runOf(info))
  await heldStill(page)
  await expect(bar(page)).toHaveAttribute('data-capped')
  await expect(bar(page)).not.toHaveAttribute('data-in-flow')
  await expect.poll(() => wholeInView(tip(page))).toBe(true)
  // A tap where the button is drawn: a tap on the locator could scroll the
  // bar to it first.
  const button = (await tip(page).boundingBox())!
  await page.touchscreen.tap(
    button.x + button.width / 2,
    button.y + button.height / 2
  )
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  await answer(page, 'make')
  await expect(receipt(page).getByRole('heading')).toHaveText(
    'Sent $1 to Tomás Reyes',
    { timeout: 15_000 }
  )
  // Once the receipt has risen.
  await receipt(page).evaluate((el) =>
    Promise.all(
      el
        .getAnimations({ subtree: true })
        .filter(
          (run) => run.effect?.getComputedTiming().iterations !== Infinity
        )
        .map((run) => run.finished.catch(() => undefined))
    )
  )
  await heldStill(page)
  await expect(bar(page)).toHaveAttribute('data-capped')
  // The bar under the receipt has room to scroll: a walk that kept it still
  // proves something only then.
  expect(
    await bar(page).evaluate((el) => el.scrollHeight - el.clientHeight)
  ).toBeGreaterThan(0)
  const controls = receipt(page)
    .locator('a[href], button')
    .filter({ visible: true })
  const names = await controls.evaluateAll((els) =>
    els.map((el) => (el as HTMLElement).innerText.trim())
  )
  expect(names.length).toBeGreaterThan(1)
  const pageAt = await page.evaluate(() => Math.round(scrollY))
  await controls.first().focus()
  const order = [...names, ...names.toReversed().slice(1)]
  // Every step is read, then all are compared at once, so a failure shows
  // where the bar and the receipt were at each control.
  const places = []
  for (const [at] of order.entries()) {
    if (at > 0)
      await page.keyboard.press(tabTo(browserName, at >= names.length))
    const place = await page.evaluate(async () => {
      // Once the frame after the key is drawn.
      await new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done))
      )
      const focused = document.activeElement as HTMLElement
      const dock = document.querySelector<HTMLElement>('.qt-read__dock')!
      const stands = dock.querySelector(':scope > .qt-receipt')!
      const view = stands.getBoundingClientRect()
      const box = focused.getBoundingClientRect()
      return {
        name: focused.innerText.trim(),
        whole:
          stands.contains(focused) &&
          box.top >= Math.max(0, view.top) - 0.5 &&
          box.bottom <= Math.min(innerHeight, view.bottom) + 0.5,
        bar: dock.scrollTop,
        // The receipt's top against the bar's top, inside its edge.
        top: Math.round(
          view.top - (dock.getBoundingClientRect().top + dock.clientTop)
        ),
        page: Math.round(scrollY),
      }
    })
    places.push(place)
  }
  info.annotations.push({
    type: 'receipt walk',
    description: places
      .map((place) => `${place.name}: bar ${place.bar}, top ${place.top}`)
      .join('; '),
  })
  expect(places).toEqual(
    order.map((name) => ({ name, whole: true, bar: 0, top: 0, page: pageAt }))
  )
})

// A newcomer's first tip, from the capped bar: its receipt rises over the bar,
// and the reader's session is found under it (the bar no longer rests).
const firstTipReceipt = async (page: Page, run: string) => {
  await cold(page, run)
  await heldStill(page)
  await expect(bar(page)).toHaveAttribute('data-capped')
  await expect(bar(page)).not.toHaveAttribute('data-in-flow')
  await expect.poll(() => wholeInView(tip(page))).toBe(true)
  // A tap where the button is drawn: a tap on the locator could scroll the
  // bar to it first.
  const button = (await tip(page).boundingBox())!
  await page.touchscreen.tap(
    button.x + button.width / 2,
    button.y + button.height / 2
  )
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  await answer(page, 'make')
  const heading = receipt(page).getByRole('heading')
  await expect(heading).toHaveText('Sent $1 to Tomás Reyes', {
    timeout: 15_000,
  })
  // Once the receipt has risen.
  await receipt(page).evaluate((el) =>
    Promise.all(
      el
        .getAnimations({ subtree: true })
        .filter(
          (run) => run.effect?.getComputedTiming().iterations !== Infinity
        )
        .map((run) => run.finished.catch(() => undefined))
    )
  )
  await heldStill(page)
  await expect(bar(page)).not.toHaveAttribute('data-rests')
  return heading
}

/** Where the bar is, and the receipt's heading, as the page shows them. */
const barPlace = (page: Page) =>
  bar(page).evaluate((el) => ({
    capped: el.getAttribute('data-capped'),
    inFlow: el.hasAttribute('data-in-flow'),
    top: Math.round(el.getBoundingClientRect().top),
    height: Math.round(el.getBoundingClientRect().height),
    page: Math.round(scrollY),
    view: `${innerWidth} by ${innerHeight}`,
  }))

/** The focused element: whether it is in the bar, in the receipt's row,
 * and whole in the page's view (and in the bar's own, when in the bar). */
const focusedPlace = (page: Page) =>
  page.evaluate(async () => {
    await new Promise((drawn) =>
      requestAnimationFrame(() => requestAnimationFrame(drawn))
    )
    const focused = document.activeElement as HTMLElement
    const dock = document.querySelector('.qt-read__dock')!
    const box = focused.getBoundingClientRect()
    const inBar = dock.contains(focused)
    const view = inBar
      ? dock.getBoundingClientRect()
      : { top: 0, bottom: innerHeight }
    return {
      focus: focused.tagName.toLowerCase(),
      inBar,
      inRow: focused.closest('.qt-tipped') !== null,
      top: Math.round(box.top),
      bottom: Math.round(box.bottom),
      whole:
        box.height > 0 &&
        box.top >= Math.max(0, view.top) - 0.5 &&
        box.bottom <= Math.min(innerHeight, view.bottom) + 0.5,
      page: Math.round(scrollY),
    }
  })

// The session found under the receipt is no new view: the bar stays pinned and
// capped, and nothing in it moves, until the reader puts the receipt away. A
// keyboard reader who puts it away with Escape has focus on its row: the bar
// stays where it is until focus leaves it, then it is placed as for any
// signed-in reader.
for (const [width, height] of [
  [201, 357],
  [320, 256],
] as const)
  test(`a phone at 200% page zoom, ${width} by ${height}: the session found under the first receipt leaves the capped bar pinned; Escape puts the receipt away with focus on its row, whole in view, and the bar stays capped until Shift+Tab takes focus out of it`, async ({
    page,
    browserName,
  }, info) => {
    await page.setViewportSize({ width, height })
    const heading = await firstTipReceipt(page, runOf(info))
    const standing = await barPlace(page)
    info.annotations.push({
      type: 'receipt stands',
      description: JSON.stringify(standing),
    })
    expect({
      capped: standing.capped !== null,
      inFlow: standing.inFlow,
      heading: await wholeInView(heading),
    }).toEqual({ capped: true, inFlow: false, heading: true })
    // The receipt's title takes focus when the press was made from the bar
    // (DockReceipt); a tap does not focus a button in every browser.
    await heading.focus()
    const pageAt = await page.evaluate(() => Math.round(scrollY))
    await page.keyboard.press('Escape')
    await expect(bar(page).locator('.qt-tipped')).toBeAttached()
    await heldStill(page)
    const folded = await focusedPlace(page)
    const foldedBar = await barPlace(page)
    const steps = []
    let out = folded
    for (let step = 0; step < 30 && out.inBar; step++) {
      await page.keyboard.press(tabTo(browserName, true))
      out = await focusedPlace(page)
      steps.push(out.focus)
    }
    await heldStill(page)
    out = await focusedPlace(page)
    const outBar = await barPlace(page)
    info.annotations.push({
      type: 'receipt leaves',
      description: JSON.stringify({
        folded,
        bar: foldedBar,
        steps: steps.length,
        out,
        outBar,
      }),
    })
    expect({
      page: folded.page,
      row: folded.inRow,
      whole: folded.whole,
      capped: foldedBar.capped !== null,
      inFlow: foldedBar.inFlow,
    }).toEqual({
      page: pageAt,
      row: true,
      whole: true,
      capped: true,
      inFlow: false,
    })
    expect({
      inBar: out.inBar,
      whole: out.whole,
      inFlow: outBar.inFlow,
    }).toEqual({ inBar: false, whole: true, inFlow: true })
  })

// A touch reader reads on: a scroll past the fold distance puts the receipt
// away, and the bar is placed at once, giving the article its room back. The
// page moves only by the reader's scroll. (The scroll is a wheel after the
// tap: the last input is still a pointer, and WebKit in Playwright has no
// touch scroll.)
test('a phone at 200% page zoom, 201 by 357: a touch reader scrolls on past the first receipt, which goes away, and the bar is placed in the flow at once, the page moved only by the scroll', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 201, height: 357 })
  await firstTipReceipt(page, runOf(info))
  const standing = await barPlace(page)
  expect({ capped: standing.capped !== null, inFlow: standing.inFlow }).toEqual(
    { capped: true, inFlow: false }
  )
  const from = await page.evaluate(() => Math.round(scrollY))
  // Over the article, above the bar.
  const delta = 240
  await page.mouse.move(100, 40)
  await page.mouse.wheel(0, delta)
  await expect(bar(page).locator('.qt-tipped')).toBeAttached()
  await heldStill(page)
  const after = await barPlace(page)
  const moved = after.page - from
  info.annotations.push({
    type: 'receipt read on',
    description: JSON.stringify({ from, delta, moved, bar: after }),
  })
  expect({
    inFlow: after.inFlow,
    capped: after.capped,
    byScroll: moved >= 96 && moved <= delta,
  }).toEqual({ inFlow: true, capped: null, byScroll: true })
})

// A rotation is a new view: under the receipt the bar gets the cap of that
// view, and the receipt's heading is whole in it.
test("a phone at 200% page zoom, 201 by 357, turned on its side and back with the first receipt over the capped bar: each view caps the bar, and the receipt's heading is whole in it", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 201, height: 357 })
  const heading = await firstTipReceipt(page, runOf(info))
  const places = []
  for (const [width, height] of [
    [357, 201],
    [201, 357],
  ] as const) {
    await page.setViewportSize({ width, height })
    await heldStill(page)
    places.push({
      ...(await barPlace(page)),
      heading: await wholeInView(heading),
    })
  }
  info.annotations.push({
    type: 'receipt turned',
    description: JSON.stringify(places),
  })
  expect(
    places.map((place) => ({
      capped: place.capped !== null,
      inFlow: place.inFlow,
      heading: place.heading,
    }))
  ).toEqual([
    { capped: true, inFlow: false, heading: true },
    { capped: true, inFlow: false, heading: true },
  ])
})

// Focus that comes into a capped bar scrolls the bar and leaves the page where
// it is (read.css): the chosen line, brought above a capped bar at once, stays
// there, and a scroll of the page already under way goes on to its end.
for (const motion of ['no-preference', 'reduce'] as const)
  test(`a phone at 200% page zoom, 201 by 357, ${motion === 'reduce' ? 'with less motion asked for' : 'with motion'}: focus and a Tab in the bar while the chosen line is still being brought above it leave the line above the bar`, async ({
    page,
    browserName,
  }, info) => {
    // Over a capped bar the line comes at once, with motion or without: its
    // move and the focus may fall in one frame.
    await page.emulateMedia({ reducedMotion: motion })
    await page.setViewportSize({ width: 201, height: 357 })
    await signedOut(page, runOf(info), '', { resting: true })
    await tapLine(page, LINES.pesos)
    // At once: before the line is brought above the bar, or in its frame.
    await bar(page).getByRole('button', { name: 'Keep this line' }).focus()
    await page.keyboard.press(tabTo(browserName))
    await expect(bar(page).getByRole('button', { name: 'Share' })).toBeFocused()
    await heldStill(page)
    await expect(bar(page)).toHaveAttribute('data-capped')
    await expect.poll(() => placedByRule(page)).toBe('by the rule')
    const barTop = await bar(page).evaluate(
      (el) => el.getBoundingClientRect().top
    )
    const line = await chosenLine(page)
    expect(line.top).toBeGreaterThanOrEqual(line.room - 1)
    expect(line.bottom).toBeLessThanOrEqual(barTop)
  })

test('a phone at 200% page zoom, 201 by 357: focus in the bar during a scroll of the page leaves the scroll to its end', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 201, height: 357 })
  await signedOut(page, runOf(info), '', { resting: true })
  await tapLine(page, LINES.pesos)
  await heldStill(page)
  await expect(bar(page)).toHaveAttribute('data-capped')
  const start = await page.evaluate(() => Math.round(scrollY))
  // A scroll of the page under way (as a fling's), a few frames in.
  await page.evaluate(
    () =>
      new Promise((done) => {
        window.scrollBy({ top: 600, behavior: 'smooth' })
        let frames = 3
        const next = () => (--frames ? requestAnimationFrame(next) : done(null))
        requestAnimationFrame(next)
      })
  )
  expect(await page.evaluate(() => Math.round(scrollY))).toBeGreaterThan(start)
  await bar(page).getByRole('button', { name: 'Keep this line' }).focus()
  await heldStill(page)
  await expect(bar(page)).toHaveAttribute('data-capped')
  expect(await page.evaluate(() => Math.round(scrollY))).toBe(start + 600)
})

// The writer's page has the same bar, with no line to choose and its note
// under the button. It never rests there, so it is never capped (a cap is
// for a bar that rests): at 200% page zoom it is open in the page's flow, as
// its rule says, with its button and its note whole in view when reached.
test('a phone at 200% page zoom, 201 by 357: on the writer’s page the bar is placed by its rule, in the flow, with its button and its note whole in view', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 201, height: 357 })
  await page.goto(
    `${ARTICLE_PATH}?run=${runOf(info)}&pay=signed-out&offer=high&cold=1&page=writer`
  )
  await expect(
    page.getByRole('heading', { level: 1, name: 'Tomás Reyes' })
  ).toBeVisible()
  await networkQuiet(page)
  await expect(tip(page)).toHaveAccessibleName('Tip Tomás $1')
  await expect(rest(page)).toBeHidden()
  await heldStill(page)
  await expect(bar(page)).not.toHaveAttribute('data-rests')
  await expect(bar(page)).not.toHaveAttribute('data-capped')
  await expect(bar(page)).toHaveAttribute('data-in-flow', '')
  await expect.poll(() => placedByRule(page)).toBe('by the rule')
  await tip(page).scrollIntoViewIfNeeded()
  await expect(tip(page)).toBeInViewport({ ratio: 1 })
  const note = bar(page).getByText('Goes to')
  await note.scrollIntoViewIfNeeded()
  await expect.poll(() => wholeInView(note)).toBe(true)
})

// A script draws this page's bar. On a slow line it comes long after the
// page, over the articles, where a tap may already be on its way.
test('on the writer’s page the bar comes long after the page: a tap as it comes sends nothing and is answered, the next one is one tip', async ({
  page,
}, info) => {
  const run = runOf(info)
  await page.goto(
    `${ARTICLE_PATH}?run=${run}&page=writer&arrive=real&dock=late`
  )
  // Both buttons are in the page. This is the one a signed-in reader sees.
  const button = bar(page).locator('button.qt-tip__button')
  await button.tap()
  // The page itself was in view for longer than its limit by then.
  expect(
    await page.evaluate(
      () =>
        performance.now() -
        performance.getEntriesByName('first-contentful-paint')[0]!.startTime
    )
  ).toBeGreaterThan(WITH_PAGE_MS)
  await page.waitForTimeout(500)
  expect((await sent(page, run)).accepted).toEqual([])
  await expect(bar(page)).toContainText('Nothing sent')
  await page.waitForTimeout(WITH_PAGE_MS)
  expect((await sent(page, run)).accepted).toEqual([])
  await button.tap()
  await expect.poll(async () => (await sent(page, run)).accepted.length).toBe(1)
  await page.waitForTimeout(500)
  expect((await sent(page, run)).accepted).toHaveLength(1)
})

// Page Zoom 200% on a phone on its side: a view 406 by 146, with its
// insets. Even the bar's first rows leave the article no room there, so
// the bar sits open in the page's flow, at rest and with a line chosen.
for (const [font, wide] of FONTS)
  test(`a phone on its side at 200% page zoom, in ${font}: the bar is open in the flow, with no cap`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: 406, height: 146 })
    await page.addInitScript((css) => {
      addEventListener('DOMContentLoaded', () => {
        const style = document.createElement('style')
        style.textContent = css
        document.head.append(style)
      })
    }, SIDEWAYS_INSETS)
    if (wide) await wideFromTheStart(page)
    await signedOut(page, runOf(info), '', { resting: true })
    if (wide) await setInAWideFont(page)
    await expect(bar(page)).toHaveAttribute('data-in-flow', '')
    await expect(bar(page)).not.toHaveAttribute('data-capped')
    await expect.poll(() => placedByRule(page)).toBe('by the rule')
    await expect(rest(page)).toBeHidden()
    await tapLine(page, LINES.pesos)
    await expect(who(page)).toHaveText(LINE)
    await heldStill(page)
    await expect(bar(page)).toHaveAttribute('data-in-flow', '')
    await expect(bar(page)).not.toHaveAttribute('data-capped')
    await expect.poll(() => placedByRule(page)).toBe('by the rule')
    const line = await chosenLine(page)
    expect(line.top).toBeGreaterThanOrEqual(line.room - 1)
  })

test('at 200% text on a narrow phone the resting row keeps its link inside the bar', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 320, height: 700 })
  await page.addInitScript(() => {
    addEventListener('DOMContentLoaded', () => {
      document.documentElement.style.fontSize = '200%'
    })
  })
  await signedOut(page, runOf(info), '', { resting: true })
  await expect(bar(page)).not.toHaveAttribute('data-in-flow')
  const chip = rest(page).getByRole('link', { name: 'Tip the article' })
  await expect(chip).toBeInViewport({ ratio: 1 })
  const seen = await chip.evaluate((el) => {
    const dock = el.closest('.qt-read__dock')!
    const inner =
      dock.getBoundingClientRect().right -
      parseFloat(getComputedStyle(dock).paddingRight)
    const box = el.getBoundingClientRect()
    return {
      past: Math.round(box.right - inner),
      height: Math.round(box.height),
      page: document.documentElement.scrollWidth - innerWidth,
    }
  })
  expect(seen.past).toBeLessThanOrEqual(0)
  expect(seen.height).toBeGreaterThanOrEqual(44)
  expect(seen.page).toBeLessThanOrEqual(0)
})

// A view too short for the open bar and the text over it (a small phone on
// its side with less than its whole height, as under a split view): the bar
// is open in the page's flow from the start, as it is for any dock past
// half, and choosing a line never moves it.
test('a view too short for the bar on a phone on its side: the bar is open in the flow, at rest and with a line chosen', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 667, height: 200 })
  await signedOut(page, runOf(info), '', { resting: true })
  await expect(bar(page)).toHaveAttribute('data-in-flow', '')
  await expect(rest(page)).toBeHidden()
  await tapPesos(page)
  await expect(who(page)).toHaveText(LINE)
  await heldStill(page)
  await expect(bar(page)).toHaveAttribute('data-in-flow', '')
  // Nothing covers the line: it is where the reader tapped it.
  const line = await chosenLine(page)
  expect(line.top).toBeGreaterThanOrEqual(line.room - 1)
  expect(line.bottom).toBeLessThanOrEqual(200)
})

test('after a double tap and a closed passkey, the next tip is for what the bar names', async ({
  page,
}, info) => {
  await cold(page, runOf(info))
  await tapTwice(page)
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  // The reader looks at the passkey sheet: whatever the second tap asked for
  // has come by the time it is closed.
  await page.waitForTimeout(1_000)
  await answer(page, 'cancelled')
  await expect(who(page)).toHaveText(NOT_MADE)

  // The line let go: the bar rests, and its button gives the article's tip.
  await page.waitForTimeout(600)
  await page.keyboard.press('Escape')
  await expect(who(page)).toHaveText(WHOLE)
  await openBar(page)
  await tip(page).tap()
  await expect.poll(async () => (await passkey(page)).asked).toBe(2)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await answer(page, 'make')
  await expect(receipt(page).getByRole('heading')).toHaveText(
    'Sent $1 to Tomás Reyes',
    { timeout: 15_000 }
  )
  // For the article, not the line of the press before.
  await expect(
    receipt(page).getByRole('button', { name: 'Share article' })
  ).toBeVisible()
})

test('another line, then none, then a line again: the button, its description and what a press tips change together, and choosing sends nothing', async ({
  page,
}, info) => {
  const GATE = 'You cannot write a person next to a tap at a gate.'
  await signedOut(page, runOf(info))
  const says = async (name: string, description: string) => {
    await expect(tip(page)).toHaveAccessibleName(name)
    await expect(tip(page)).toHaveAccessibleDescription(description)
  }
  await tapLine(page, PESOS)
  await says('Tip this line $1', `${LINE} ${FINE} ${PESOS}`)
  await tapLine(page, GATE)
  await says('Tip this line $1', `${LINE} ${FINE} ${GATE}`)
  await page.keyboard.press('Escape')
  await expect(who(page)).toHaveText(WHOLE)
  // With no line the bar rests as the reader reads on. Its link opens it.
  await page.evaluate(() => scrollBy({ top: 200, behavior: 'instant' }))
  await expect(rest(page)).toBeVisible()
  await openBar(page)
  await says('Tip Tomás $1', `${WHOLE} ${FINE}`)
  await tapLine(page, PESOS)
  await says('Tip this line $1', `${LINE} ${FINE} ${PESOS}`)
  await tapLine(page, GATE)
  await says('Tip this line $1', `${LINE} ${FINE} ${GATE}`)
  await page.waitForTimeout(600)
  expect((await asks(page)).active).toEqual([])
  expect((await sent(page, runOf(info))).requests).toBe(0)

  // The press is for the line that the button spoke of last.
  await tip(page).tap()
  await expect.poll(async () => (await asks(page)).active).toEqual([true])
  await answer(page, 'make')
  await expect(receipt(page).getByRole('heading')).toHaveText(
    'Sent $1 to Tomás Reyes',
    { timeout: 15_000 }
  )
  const { requests, accepted } = await sent(page, runOf(info))
  expect(requests).toBe(1)
  expect(accepted).toMatchObject([
    { cents: 100, target: { kind: 'passage', passage: { text: GATE } } },
  ])
})

test('many lines chosen, one challenge asked for', async ({ page }, info) => {
  await cold(page, runOf(info))
  const lines = page.locator('#read-body p')
  for (let n = 0; n < 4; n++) {
    await page.keyboard.press('Escape')
    await expect(who(page)).toHaveText(WHOLE)
    const at = await lines.nth(1).evaluate((p) => {
      const text = document.createRange()
      text.selectNodeContents(p)
      const line = text.getClientRects()[0]!
      return { x: line.left + 60, y: line.top + line.height / 2 }
    })
    await page.touchscreen.tap(at.x, at.y)
    await expect(who(page)).toHaveText(LINE)
    await page.waitForTimeout(600)
  }
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { passkey: { prepared: number } }).passkey
          .prepared
    )
  ).toBe(1)
  // And that one is good for the press.
  await tip(page).tap()
  await expect.poll(() => passkey(page)).toEqual({ asked: 1, inTap: [true] })
})

test('a ready bar press when browser storage cannot save opens the sheet with the reason at once and reuses the prepared challenge once storage opens', async ({
  page,
}, info) => {
  const FIRST_TIP_STORAGE_NOTE =
    'This browser cannot save what tipping needs on this device. Allowing site data for Quilltip, or another browser, may fix this.'
  await page.addInitScript(() => {
    const w = window as unknown as { __storageBlocked: boolean }
    w.__storageBlocked = true
    const realLocal = window.localStorage
    const origSet = Storage.prototype.setItem
    Storage.prototype.setItem = function (key: string, value: string) {
      if (this === realLocal && w.__storageBlocked)
        throw new DOMException(
          'The quota has been exceeded.',
          'QuotaExceededError'
        )
      return origSet.call(this, key, value)
    }
  })
  await cold(page, runOf(info))
  await tip(page).tap()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible({ timeout: 10_000 })
  await expect(dialog).toContainText(FIRST_TIP_STORAGE_NOTE)
  expect((await passkey(page)).asked).toBe(0)
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { passkey: { prepared: number } }).passkey
          .prepared
    )
  ).toBe(1)

  // Allow storage and press in the sheet: proceeds on the same prepared challenge.
  await page.evaluate(() => {
    ;(window as unknown as { __storageBlocked: boolean }).__storageBlocked =
      false
  })
  await dialog
    .getByRole('button', { name: /Create a passkey and tip \$1/ })
    .tap()
  await expect.poll(() => passkey(page)).toEqual({ asked: 1, inTap: [true] })
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { passkey: { prepared: number } }).passkey
          .prepared
    )
  ).toBe(1)
})

for (const [name, query] of [
  ['its challenge does not come', '&prepareMs=60000'],
  ['there is no practice money now', '&gift=none'],
] as const)
  test(`a signed-out press when ${name}: the sheet answers it, and no passkey is asked for`, async ({
    page,
  }, info) => {
    await cold(page, runOf(info), query)
    await tip(page).tap()
    // A challenge that may still come is waited for first.
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 10_000 })
    expect((await passkey(page)).asked).toBe(0)
  })

// A sentence can be far longer than a screen: one tap chooses all of it, and
// the press is for all of it.
test.describe('a tap on a sentence of 1,489 characters', () => {
  const chosen = async (page: Page, run: string, query = '') => {
    await signedOut(page, run, `&body=long${query}`, { resting: true })
    await tapLine(page, LONG_SENTENCE.slice(0, 30))
    await expect(who(page)).toHaveText(LINE)
    await expect(tip(page)).toHaveAccessibleName('Tip this line $1')
  }

  test('the press opens the first tip with every word of it, and with no word of a price', async ({
    page,
  }, info) => {
    // Its challenge is late, so the sheet takes the press.
    await chosen(page, runOf(info), '&prepareMs=6000')
    await tip(page).tap()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible({ timeout: 10_000 })
    await expect(dialog.locator('.qt-newcomer__line')).toHaveText(
      LONG_SENTENCE,
      { useInnerText: true }
    )
    await expect(
      dialog.getByRole('button', { name: /Create a passkey and tip \$1/ })
    ).toBeVisible()
    await expect(page.getByText(NO_PRICE_YET)).toHaveCount(0)
    expect((await passkey(page)).asked).toBe(0)
    await page.screenshot({ path: info.outputPath('long-sentence.png') })
  })

  test('the press with its challenge here asks for the passkey inside the tap, and is one tip for that line', async ({
    page,
  }, info) => {
    const run = runOf(info)
    await chosen(page, run)
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { passkey: { prepared: number } }).passkey
              .prepared
        )
      )
      .toBeGreaterThan(0)
    await page.waitForTimeout(400)
    await tip(page).tap()
    await expect.poll(() => passkey(page)).toEqual({ asked: 1, inTap: [true] })
    await answer(page, 'make')
    await expect(receipt(page).getByRole('heading')).toHaveText(
      'Sent $1 to Tomás Reyes',
      { timeout: 15_000 }
    )
    await expect(page.getByText(NO_PRICE_YET)).toHaveCount(0)
    const { accepted } = (await (
      await page.request.get(`/api/tips?run=${run}`)
    ).json()) as { accepted: unknown[] }
    expect(accepted).toHaveLength(1)
    expect(JSON.stringify(accepted)).toContain(LONG_SENTENCE)
  })
})

// A first tip saved while the network costs too much: signed, not sent.
// The server's word of it comes as it does on every signed-in page
// (`__hearSavedTip`); its calls go to the fixture's own address.

const DAY = 24 * 3600_000
const SAVED = {
  requestId: 'saved-press',
  state: 'saved' as const,
  articleId: ARTICLE._id as string,
  path: ARTICLE_PATH as string,
  title: TITLE as string | null,
  writer: 'Tomás Reyes',
  highlight: null,
  amountCents: 100,
  reader: 'u1',
  here: true,
}
type Saved = Omit<typeof SAVED, 'state' | 'here' | 'highlight'> & {
  state: 'saved' | 'sent' | 'ended'
  highlight: { text: string; startOffset: number; endOffset: number } | null
  here: boolean
  endsAt: number
  sentAt?: number
  reason?: string
}
const saved = (more: Partial<Saved> = {}): Saved => ({
  ...SAVED,
  endsAt: Date.now() + 6 * DAY,
  ...more,
})

const RECORD = 'qt:first-tip:started'

/** What a reloaded page hears of the tip it was saving: closed now, so it is
 * not saved (`none`), or signed first. Null: no answer comes. */
type Released = 'none' | 'signed' | null
/** What the bar says then. */
const NOT_SAVED = 'The tip is not saved. You were not charged.'

/** The page, signed in with nothing to tip with, and every call it makes
 * about a saved tip, answered by `drop`: it dropped the tip, it sent it
 * first, or (`lost`) it dropped it and the first answer never came. */
async function openSaved(
  page: Page,
  run: string,
  {
    drop = 'dropped',
    path = ARTICLE_PATH,
    /** What this browser kept: a saved tip, or one whose save was asked for
     * and not answered yet (`saving`). */
    record = false as boolean | 'saving' | Record<string, unknown>,
    release = (): Released | Promise<Released> => 'none',
    more = '',
  } = {}
) {
  await page.addInitScript(
    ({ key, record }) => {
      const payload = btoa(JSON.stringify({ sub: 'u1|fixture-session' }))
      localStorage.setItem('__convexAuthJWT_fixture', `x.${payload}.y`)
      if (record && !sessionStorage.getItem('left'))
        localStorage.setItem(key, JSON.stringify(record))
      sessionStorage.setItem('left', '1')
    },
    {
      key: RECORD,
      record: record
        ? {
            id: SAVED.requestId,
            articleId: SAVED.articleId,
            at: Date.now(),
            user: 'u1',
            amount: { cents: 100, display: '$1.00', short: '$1' },
            passage: null,
            about: { amount: '$1', writer: SAVED.writer, title: SAVED.title },
            ...(record === 'saving'
              ? { saving: SAVED.requestId }
              : typeof record === 'object'
                ? record
                : {
                    saved: { endsAt: Date.now() + 6 * DAY, path: SAVED.path },
                  }),
          }
        : null,
    }
  )
  const calls: string[] = []
  await page.route('**/fixture/api/mutation', async (route) => {
    const { path: name, args } = route.request().postDataJSON()
    calls.push(name)
    if (name === 'savedTips:release') {
      const value = await release()
      return value
        ? route.fulfill({ json: { status: 'success', value } })
        : route.abort()
    }
    expect(JSON.stringify(args)).toContain(SAVED.requestId)
    if (drop === 'lost' && calls.length === 1) return route.abort()
    const end =
      drop === 'sent'
        ? { state: 'sent', sentAt: Date.now() }
        : { state: 'ended', reason: 'dropped' }
    return route.fulfill({
      json: {
        status: 'success',
        value: name === 'savedTips:drop' ? end : null,
      },
    })
  })
  await page.goto(`${path}?run=${run}&pay=no-balance${more}`)
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  return calls
}
/** The server's word once a saved tip ended unsent and was told: this reader
 * may start a first tip again. */
const AGAIN = {
  state: 'again' as const,
  reader: 'u1',
  credentialId: 'fixture-passkey',
}
const hear = (page: Page, answer: Saved | typeof AGAIN | null) =>
  page.evaluate((answer) => window.__hearSavedTip!(answer), answer)
const savedButton = (page: Page) =>
  bar(page).getByRole('button', { name: /saved/i })
const sheet = (page: Page) =>
  page.getByRole('dialog', { name: 'Saved, not sent' })
const toasts = (page: Page) => page.locator('.qt-toasts')
/** No animation of the sheet, or of what is around it, still runs. */
const atRest = (target: Locator) =>
  target.evaluate((el) =>
    Promise.all(
      document
        .getAnimations()
        .filter(({ effect }) => {
          const on = effect instanceof KeyframeEffect ? effect.target : null
          return !!on && (el.contains(on) || on.contains(el))
        })
        .map((animation) => animation.finished.catch(() => null))
    ).then(() => undefined)
  )
/** Whole on the screen, with no word of it cut, and the page no wider. */
const fits = (target: Locator) =>
  target.evaluate((el) => {
    const box = el.getBoundingClientRect()
    return {
      cut: [el, ...el.querySelectorAll('*')].some(
        (part) =>
          part.scrollWidth > part.clientWidth + 1 &&
          getComputedStyle(part).overflowX !== 'visible' &&
          part.clientWidth > 0
      ),
      inside: box.left >= 0 && box.right <= window.innerWidth + 0.5,
      page: document.documentElement.scrollWidth <= window.innerWidth + 1,
      broken: brokenWords(el),
    }
    /** Words that stand on two lines. */
    function brokenWords(el: Element) {
      const words = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      const broken: string[] = []
      while (words.nextNode()) {
        const text = words.currentNode as Text
        for (const word of text.data.matchAll(/[\p{L}\p{N}$’]+/gu)) {
          const range = document.createRange()
          range.setStart(text, word.index)
          range.setEnd(text, word.index + word[0].length)
          const tops = [...range.getClientRects()]
            .filter((rect) => rect.width > 1)
            .map((rect) => Math.round(rect.top))
          if (Math.max(...tops) - Math.min(...tops) > 4) broken.push(word[0])
        }
      }
      return broken
    }
  })
const WHOLE_ON_SCREEN = {
  cut: false,
  inside: true,
  page: true,
  broken: [] as string[],
}
/** The day of a moment, as the page writes it. */
const dayOf = (at: number) =>
  new Date(at).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })

test('a saved first tip is on the bar at once on a later visit, and its sheet says when it ends', async ({
  page,
}, info) => {
  await openSaved(page, runOf(info), { record: true })
  const ends = Date.now() + 6 * DAY
  await expect(savedButton(page)).toHaveText(
    `Saved, not sent Kept until ${dayOf(ends)}`,
    { useInnerText: true }
  )
  await expect(bar(page)).not.toContainText(/add money/i)
  await page.screenshot({ path: info.outputPath('bar.png') })
  await savedButton(page).click()
  await expect(sheet(page)).toBeVisible()
  await expect(sheet(page)).toContainText(
    `Quilltip sends it when the network is cheaper, by ${dayOf(ends)} at `
  )
  await expect(sheet(page)).toContainText('if you sign out here')
  await expect(
    sheet(page).getByRole('button', { name: 'Keep reading' })
  ).toBeFocused()
  await atRest(sheet(page))
  const testnet = sheet(page).locator('.qt-testnet')
  await expect(testnet).toHaveText(
    'Quilltip runs on Stellar testnet. Tips have no cash value.'
  )
  await expect(testnet).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath('sheet.png') })
  await sheet(page).getByRole('button', { name: 'Keep reading' }).click()
  await expect(sheet(page)).toBeHidden()
  await expect(savedButton(page)).toBeVisible()
})

test('a saved tip for words the writer has since changed shows them as they were, to the last', async ({
  page,
}, info) => {
  const calls = await openSaved(page, runOf(info))
  const text = `${'He counted the coins, and the boats, and the days until the harbour opened. '.repeat(5)}None of it was here any more.`
  await hear(
    page,
    saved({ highlight: { text, startOffset: 0, endOffset: text.length } })
  )
  await savedButton(page).click()
  await atRest(sheet(page))
  const words = sheet(page).locator('.qt-newcomer__line')
  await expect(words).toHaveText(text)
  const keep = sheet(page).getByRole('button', { name: 'Keep reading' })
  await expect(keep).toBeFocused()
  await expect(keep).toBeInViewport({ ratio: 1 })
  const before = await keep.boundingBox()
  const at = (await words.boundingBox())!
  await page.mouse.move(at.x + at.width / 2, at.y + 20)
  // Its last words on the screen, with nothing over them.
  await expect(async () => {
    await page.mouse.wheel(0, 700)
    expect(
      await words.evaluate((el) => {
        const last = el.querySelector('span')!.firstChild as Text
        const range = document.createRange()
        range.setStart(last, last.length - 5)
        range.setEnd(last, last.length)
        const box = [...range.getClientRects()].at(-1)!
        const over = document.elementFromPoint(box.right - 1, box.bottom - 2)
        return over !== null && el.contains(over)
      })
    ).toBe(true)
  }).toPass({ timeout: 20_000 })
  await expect(words).not.toHaveAttribute('data-more')
  expect(await keep.boundingBox()).toEqual(before)
  await expect(sheet(page)).toBeVisible()
  expect(calls).toEqual([])
})

test('a saved tip the page learns of later takes the bar, on any article, with the way to its own', async ({
  page,
}, info) => {
  await openSaved(page, runOf(info))
  await expect(savedButton(page)).toHaveCount(0)
  await hear(
    page,
    saved({
      articleId: 'another-article',
      path: '/mira/bus',
      title: null,
      writer: 'Mira Chen',
    })
  )
  await expect(savedButton(page)).toHaveText(
    'Your first tip is saved Not sent yet',
    { useInnerText: true }
  )
  await page.screenshot({ path: info.outputPath('bar-elsewhere.png') })
  await savedButton(page).click()
  await expect(
    sheet(page).getByRole('link', { name: 'Go to that article' })
  ).toHaveAttribute('href', '/mira/bus')
  await atRest(sheet(page))
  await page.screenshot({ path: info.outputPath('sheet-elsewhere.png') })
})

test('sent: said only on the server’s word, once, and the bar is the usual one', async ({
  page,
}, info) => {
  const calls = await openSaved(page, runOf(info), { record: true })
  await expect(savedButton(page)).toBeVisible()
  await hear(page, saved())
  await expect(page.locator('body')).not.toContainText(/was sent/)
  const sentAt = Date.now() - 2 * DAY
  await hear(page, saved({ state: 'sent', sentAt }))
  await expect(
    toasts(page).getByText(
      `Your saved $1 tip to Tomás Reyes was sent on ${dayOf(sentAt)}.`
    )
  ).toBeVisible()
  await expect(savedButton(page)).toHaveCount(0)
  await expect.poll(() => calls).toEqual(['savedTips:seen'])
  await hear(page, saved({ state: 'sent', sentAt }))
  await hear(page, null)
  await expect(toasts(page).getByText(/was sent on/)).toHaveCount(1)
  expect(calls).toEqual(['savedTips:seen'])
  await page.reload()
  await expect(bar(page)).toBeVisible()
  expect(
    await page.evaluate((key) => localStorage.getItem(key), RECORD)
  ).toBeNull()
})

test('ended without being sent: the bar says so and why, until another line is chosen', async ({
  page,
}, info) => {
  const calls = await openSaved(page, runOf(info), { record: true })
  await expect(savedButton(page)).toBeVisible()
  await hear(page, saved({ state: 'ended', reason: 'expired' }))
  const said = bar(page).locator('.qt-read__peek-words')
  await expect(said).toHaveText(
    'Your saved $1 tip to Tomás Reyes was not sent. Its 7 days ended before Quilltip could send it.'
  )
  await expect(savedButton(page)).toHaveCount(0)
  await expect.poll(() => calls).toEqual(['savedTips:seen'])
  await page.screenshot({ path: info.outputPath('ended.png') })
  await tapPesos(page)
  await expect(said).toHaveCount(0)
})

test('dropping it: said on the server’s answer, and nothing was sent', async ({
  page,
}, info) => {
  const calls = await openSaved(page, runOf(info), { record: true })
  await savedButton(page).click()
  await sheet(page).getByRole('button', { name: 'Drop this tip' }).click()
  await expect(toasts(page).getByText('Your tip was dropped.')).toBeVisible()
  await expect(sheet(page)).toBeHidden()
  await expect(savedButton(page)).toHaveCount(0)
  // The server is told at once that it was said, so a reload does not say
  // it again; nor does its word of the same end here.
  await expect.poll(() => calls).toEqual(['savedTips:drop', 'savedTips:seen'])
  await hear(page, saved({ state: 'ended', reason: 'dropped' }))
  await expect(bar(page)).not.toContainText('was not sent')
})

test('after a drop, while the server takes another first tip: the bar offers it signed in, and its press opens the start', async ({
  page,
}, info) => {
  await openSaved(page, runOf(info), {
    record: true,
    more: '&firstTip=fixture&firstTipMode=save',
  })
  const addMoney = bar(page).getByRole('button', { name: /^Add money/ })
  const offer = bar(page).getByRole('button', { name: 'Tip $1', exact: true })
  await hear(page, AGAIN)
  await expect(savedButton(page)).toHaveCount(0)
  await expect(offer).toBeVisible()
  await expect(addMoney).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('again.png') })
  // It came by itself: a tap meant for what stood there counts for nothing
  // in its first second.
  await page.waitForTimeout(1_100)
  await offer.click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await expect(page.getByRole('dialog')).toContainText(
    'This $1 will be saved, not sent.'
  )
  await expect(
    page.getByRole('button', { name: 'Save this $1', exact: true })
  ).toBeVisible()
  await page.screenshot({ path: info.outputPath('again-start.png') })
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toBeHidden()
  // It takes no other: the bar is any reader's.
  await hear(page, null)
  await expect(offer).toHaveCount(0)
})

/** An answer of the server that comes when the test says so. */
function later<T>() {
  let give!: (value: T) => void
  const answer = new Promise<T>((resolve) => (give = resolve))
  return { answer, give }
}
/** What the page draws from now on that matches `words`, frame by frame. */
async function drawn(page: Page, words: RegExp) {
  await page.evaluate((words) => {
    const seen: string[] = []
    Object.assign(window, { __drawn: seen })
    const look = () => {
      const text = document.body.innerText
      if (words.test(text)) seen.push(text)
      requestAnimationFrame(look)
    }
    look()
  }, words)
  return () =>
    page.evaluate(() => (window as unknown as { __drawn: string[] }).__drawn)
}
const reloadedWhileSaving = {
  record: 'saving' as const,
  more: '&firstTip=fixture&firstTipMode=save',
}

test('reloaded while its tip was being saved: the bar asks, and says that it is not saved only once the server closed it', async ({
  page,
}, info) => {
  const server = later<Released>()
  const calls = await openSaved(page, runOf(info), {
    ...reloadedWhileSaving,
    release: () => server.answer,
  })
  const addMoney = bar(page).getByRole('button', { name: /^Add money/ })
  const offer = bar(page).getByRole('button', { name: 'Tip $1', exact: true })
  await expect(bar(page)).toContainText('Checking')
  await expect(bar(page)).toContainText('Your first tip')
  await page.screenshot({ path: info.outputPath('asking.png') })
  // The server has none yet, and its signature may still be under way: that
  // is no answer, so there is no claim and no other offer.
  await hear(page, null)
  await hear(page, AGAIN)
  await page.waitForTimeout(1_500)
  await expect(bar(page)).toContainText('Checking')
  await expect(bar(page)).not.toContainText(NOT_SAVED)
  await expect(offer).toHaveCount(0)
  await expect(addMoney).toHaveCount(0)
  const takenBack = await drawn(page, /Saved, not sent/)
  server.give('none')
  await expect(bar(page)).toContainText(NOT_SAVED)
  await expect(offer).toBeVisible()
  await expect(addMoney).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('not-sent.png') })
  // Its signature comes now and is refused: the server's word stays.
  await hear(page, AGAIN)
  await page.waitForTimeout(1_100)
  await expect(bar(page)).toContainText(NOT_SAVED)
  await offer.click()
  await expect(page.getByRole('dialog')).toContainText(
    'This $1 will be saved, not sent.'
  )
  expect(await takenBack()).toEqual([])
  expect(calls).toEqual(['savedTips:release'])
})

test('reloaded while its tip was being saved, and it was: the bar says saved, never that it is not', async ({
  page,
}, info) => {
  const server = later<Released>()
  await openSaved(page, runOf(info), {
    ...reloadedWhileSaving,
    release: () => server.answer,
  })
  await expect(bar(page)).toContainText('Checking')
  const claimed = await drawn(page, /not charged|Tip \$1/)
  // The page looked first, then the signature landed, then it was asked.
  await hear(page, AGAIN)
  server.give('signed')
  await page.waitForTimeout(500)
  await expect(bar(page)).toContainText('Checking')
  await hear(page, saved())
  await expect(savedButton(page)).toContainText('Saved, not sent')
  await page.waitForTimeout(500)
  expect(await claimed()).toEqual([])
  await page.screenshot({ path: info.outputPath('saved.png') })
})

test('reloaded while its tip was being saved, with no answer at first: the bar asks again, and claims nothing before there is one', async ({
  page,
}, info) => {
  let asked = 0
  const calls = await openSaved(page, runOf(info), {
    ...reloadedWhileSaving,
    release: () => (++asked < 3 ? null : 'none'),
  })
  await expect(bar(page)).toContainText('Checking')
  await expect.poll(() => calls).toHaveLength(2)
  await expect(bar(page)).toContainText('Checking')
  await expect(bar(page)).not.toContainText(NOT_SAVED)
  await expect(bar(page)).toContainText(NOT_SAVED)
  await expect(
    bar(page).getByRole('button', { name: 'Tip $1', exact: true })
  ).toBeVisible()
  expect(calls).toEqual(Array(3).fill('savedTips:release'))
})

test('an account that did not open: the bar offers the first tip signed in, and its press asks for the account before the gift', async ({
  page,
}, info) => {
  await openSaved(page, runOf(info), { more: '&firstTip=fixture' })
  const word = (now: boolean) =>
    page.evaluate(
      (now) =>
        (
          window as unknown as { __firstTipAgain: (now: boolean) => void }
        ).__firstTipAgain(now),
      now
    )
  const asked = () => page.evaluate(() => window.__firstTip!.asked)
  const offer = bar(page).getByRole('button', { name: 'Tip $1', exact: true })
  await expect(offer).toHaveCount(0)
  await word(true)
  await expect(offer).toBeVisible()
  // The account opened meanwhile, or the gift is on its way.
  await word(false)
  await expect(offer).toHaveCount(0)
  await word(true)
  await expect(offer).toBeVisible()
  await page.screenshot({ path: info.outputPath('unopened.png') })
  // It came by itself: its first second takes no press.
  await page.waitForTimeout(1_100)
  await offer.click()
  // Not called ready: it did not open.
  await expect(start(page)).toContainText(
    'Quilltip gives you $5 of practice money. This $1 comes out of it, and the rest is ready to tip from this phone.'
  )
  await expect(start(page)).not.toContainText('account is ready')
  await atRest(start(page))
  await page.screenshot({ path: info.outputPath('unopened-start.png') })
  expect(await asked()).toEqual([])
  const gift = start(page).getByRole('button', { name: GIFT, exact: true })
  // It came by itself where its placeholder stood: its first second takes
  // no press.
  await seenFirst(page, gift)
  await gift.click()
  await expect(start(page)).toBeHidden()
  await expect.poll(asked).toEqual(['account', 'gift'])
  await expect(bar(page)).toContainText(/opening|adding/i)
  await expect(page.locator('body')).not.toContainText('Sent $1')
  await page.screenshot({ path: info.outputPath('unopened-under-way.png') })
  expect((await page.evaluate(() => window.__firstTip!)).creates).toBe(0)
})

test("an account that did not open: the gift's button comes where its placeholder stood, a tap 600 ms after it asks for nothing, and one after its first second asks once", async ({
  page,
}, info) => {
  await openSaved(page, runOf(info), { more: '&firstTip=fixture' })
  await page.evaluate(() =>
    (
      window as unknown as { __firstTipAgain: (now: boolean) => void }
    ).__firstTipAgain(true)
  )
  const asked = () => page.evaluate(() => window.__firstTip!.asked)
  const offer = bar(page).getByRole('button', { name: 'Tip $1', exact: true })
  await expect(offer).toBeVisible()
  // It came by itself: its first second takes no press.
  await page.waitForTimeout(1_100)
  await watchPrimary(page, GIFT)
  await offer.click()
  const gift = start(page).getByRole('button', { name: GIFT, exact: true })
  await untilAfterItCame(page, 0)
  const tap = await pointAt(page, gift)
  // Past every hold of the sheet's opening, and inside the button's own.
  await untilAfterItCame(page, 600)
  await tap()
  const held = (await sinceItCame(page)).presses
  info.annotations.push({
    type: 'the tap came after the button by',
    description: `${Math.round(held[0] ?? NaN)} ms`,
  })
  // Only a tap inside the second counts as a proof.
  expect(held).toHaveLength(1)
  expect(held[0]).toBeLessThan(1_000)
  // A held tap is not kept: its second over, nothing was asked for.
  await untilAfterItCame(page, 1_700)
  expect(await asked()).toEqual([])
  await expect(gift).toBeVisible()
  await tap()
  await expect(start(page)).toBeHidden()
  await expect.poll(asked).toEqual(['account', 'gift'])
  expect((await sinceItCame(page)).presses[1]).toBeGreaterThanOrEqual(1_000)
  await page.waitForTimeout(700)
  expect(await asked()).toEqual(['account', 'gift'])
})

// The reader gave the first tip in another tab while this one was asleep,
// and this tab's first answer after that is an account with money on it: the
// usual button comes in one draw where the first tip offered again stood.
// That button opened a sheet. This one sends.
// The pointer here is a mouse button: no test holds a finger down.
for (const how of ['Space', 'a mouse button'] as const)
  test(`the usual button comes by itself where the first tip offered again stood: ${how} held on the first and let go 1,200 ms after the change is no tip, and the next press is one`, async ({
    page,
  }, info) => {
    const run = runOf(info)
    await openSaved(page, run, { more: '&firstTip=fixture' })
    await page.evaluate(() =>
      (
        window as unknown as { __firstTipAgain: (now: boolean) => void }
      ).__firstTipAgain(true)
    )
    const offer = bar(page).locator('button[data-tips]')
    const usual = bar(page).locator(
      'button.qt-tip__button:not([data-wallet-tip-action])'
    )
    await expect(offer).toHaveText('Tip $1')
    await expect(usual).toHaveCount(0)
    // It came by itself: its first second takes no press.
    await page.waitForTimeout(1_100)
    // Every tip the server was asked for. The page's own list is empty again
    // as soon as the answer is there.
    const asked = async () => (await sent(page, run)).requests
    // Each click the page gets from here on, by what it is on.
    await page.evaluate(() => {
      const clicks: string[] = []
      Object.assign(window, { __clicks: clicks })
      addEventListener(
        'click',
        (event) => {
          const on = event.target as HTMLElement
          const button = on.closest('button')
          clicks.push(
            button
              ? `the button "${button.innerText.trim()}"`
              : on.tagName.toLowerCase()
          )
        },
        true
      )
    })
    const box = (await offer.boundingBox())!
    // Right of the middle: at 360 px the middle is the gap between the amounts
    // and the button that comes, and a press there goes to an amount.
    const at = { x: box.x + box.width * 0.75, y: box.y + box.height / 2 }
    if (how === 'Space') {
      await offer.focus()
      await page.keyboard.down('Space')
    } else {
      await page.mouse.move(at.x, at.y)
      await page.mouse.down()
    }
    await page.waitForTimeout(80)
    await page.evaluate(() =>
      (window as unknown as { __moneyArrives: () => void }).__moneyArrives()
    )
    await expect(usual).toContainText('Tip')
    await expect(offer).toHaveCount(0)
    // The mouse button comes up on the button that came.
    if (how === 'a mouse button')
      expect(
        await usual.evaluate(
          (button, { x, y }) =>
            button.contains(document.elementFromPoint(x, y)),
          at
        )
      ).toBe(true)
    await page.waitForTimeout(1_200)
    if (how === 'Space') await page.keyboard.up('Space')
    else await page.mouse.up()
    await page.waitForTimeout(700)
    const clicks = await page.evaluate(
      () => (window as unknown as { __clicks: string[] }).__clicks
    )
    // What this engine does with the click of a press whose button went.
    info.annotations.push({
      type: `the click of ${how}`,
      description: clicks.join(', ') || 'none',
    })
    expect(await asked()).toBe(0)
    await expect(bar(page)).not.toContainText(/Sending|Sent/)
    await expect(start(page)).toHaveCount(0)
    await page.screenshot({ path: info.outputPath('after-the-held-press.png') })
    // A press of its own, after that: one tip.
    if (how === 'Space') {
      await usual.focus()
      await page.keyboard.press('Space')
    } else await usual.click()
    await expect.poll(asked).toBe(1)
    await page.waitForTimeout(700)
    expect(await asked()).toBe(1)
  })

for (const after of [0, 300, 700])
  test(`the usual button comes by itself where the first tip offered again stood: a tap ${after} ms after it is no tip, and one 1,500 ms after it is`, async ({
    page,
  }, info) => {
    const run = runOf(info)
    await openSaved(page, run, { more: '&firstTip=fixture' })
    await page.evaluate(() =>
      (
        window as unknown as { __firstTipAgain: (now: boolean) => void }
      ).__firstTipAgain(true)
    )
    const offer = bar(page).locator('button[data-tips]')
    const usual = bar(page).locator(
      'button.qt-tip__button:not([data-wallet-tip-action])'
    )
    await expect(offer).toHaveText('Tip $1')
    await page.waitForTimeout(1_100)
    const box = (await offer.boundingBox())!
    // Right of the middle: at 360 px the middle is the gap between the amounts
    // and the button that comes, and a tap there goes to an amount.
    const at = { x: box.x + box.width * 0.75, y: box.y + box.height / 2 }
    // Every tip the server was asked for. The page's own list is empty again
    // as soon as the answer is there.
    const asked = async () => (await sent(page, run)).requests
    // The change and each tap are timed in the page, on its own clock: a
    // tap by its own event's time. The tap's place is the first button's,
    // and what stands there by then takes it.
    await page.evaluate(() => {
      const taps: { at: number; tips: boolean }[] = []
      Object.assign(window, { __taps: taps })
      addEventListener(
        'pointerdown',
        (event) =>
          taps.push({
            at: event.timeStamp,
            tips: !!(event.target as Element).closest(
              'button.qt-tip__button:not([data-wallet-tip-action])'
            ),
          }),
        { capture: true }
      )
      ;(window as unknown as { __moneyArrives: () => void }).__moneyArrives()
      Object.assign(window, { __changed: performance.now() })
    })
    await expect(usual).toContainText('Tip')
    /** How long after the change it is, and each tap came. */
    const since = () =>
      page.evaluate(() => {
        const { __changed, __taps } = window as unknown as {
          __changed: number
          __taps: { at: number; tips: boolean }[]
        }
        return {
          now: performance.now() - __changed,
          taps: __taps.map(({ at }) => at - __changed),
          tips: __taps.map(({ tips }) => tips),
        }
      })
    await page.waitForTimeout(Math.max(0, after - (await since()).now))
    await page.touchscreen.tap(at.x, at.y)
    const { taps: first, tips } = await since()
    info.annotations.push({
      type: 'the tap came after the change by',
      description: `${Math.round(first[0] ?? NaN)} ms`,
    })
    // Only a tap inside the second counts as a proof.
    expect(first).toHaveLength(1)
    expect(first[0]).toBeLessThan(1_000)
    // And only one that the button that came was given.
    expect(tips).toEqual([true])
    await page.waitForTimeout(700)
    expect(await asked()).toBe(0)
    await expect(bar(page)).not.toContainText(/Sending|Sent/)
    await expect(start(page)).toHaveCount(0)
    await page.waitForTimeout(Math.max(0, 1_500 - (await since()).now))
    await page.touchscreen.tap(at.x, at.y)
    await expect.poll(asked).toBe(1)
    await page.waitForTimeout(700)
    expect(await asked()).toBe(1)
    expect((await since()).taps[1]).toBeGreaterThanOrEqual(1_000)
  })

// The amounts come with that button, to stand where the left part of the
// first one stood. A tap meant for the first button that lands on an amount
// chooses nothing in the amounts' first second.
for (const taps of [[0], [300], [700], [120, 300]])
  test(`the usual button comes by itself where the first tip offered again stood: ${taps.length > 1 ? 'two taps' : 'a tap'} on an amount that came to stand there, ${taps.join(' and ')} ms after it, ${taps.length > 1 ? 'choose' : 'chooses'} nothing, and one 1,500 ms after it chooses that amount`, async ({
    page,
  }, info) => {
    const run = runOf(info)
    await openSaved(page, run, { more: '&firstTip=fixture' })
    await page.evaluate(() =>
      (
        window as unknown as { __firstTipAgain: (now: boolean) => void }
      ).__firstTipAgain(true)
    )
    const offer = bar(page).locator('button[data-tips]')
    const usual = bar(page).locator(
      'button.qt-tip__button:not([data-wallet-tip-action])'
    )
    await expect(offer).toHaveText('Tip $1')
    await page.waitForTimeout(1_100)
    const stood = (await offer.boundingBox())!
    // Every tip the server was asked for.
    const asked = async () => (await sent(page, run)).requests
    // The change and each tap are timed in the page, on its own clock: a
    // tap by its own event's time, with whether an amount was its target.
    await page.evaluate(() => {
      const taps: { at: number; amount: boolean }[] = []
      Object.assign(window, { __taps: taps })
      addEventListener(
        'pointerdown',
        (event) =>
          taps.push({
            at: event.timeStamp,
            amount: !!(event.target as Element).closest('.qt-tip__picks'),
          }),
        { capture: true }
      )
      ;(window as unknown as { __moneyArrives: () => void }).__moneyArrives()
      Object.assign(window, { __changed: performance.now() })
    })
    await expect(usual).toContainText('Tip')
    const since = () =>
      page.evaluate(() => {
        const { __changed, __taps } = window as unknown as {
          __changed: number
          __taps: { at: number; amount: boolean }[]
        }
        return {
          now: performance.now() - __changed,
          taps: __taps.map(({ at }) => at - __changed),
          amounts: __taps.map(({ amount }) => amount),
        }
      })
    /** The amount that is chosen, as it reads. */
    const chosen = () =>
      bar(page).locator('.qt-tip__picks label:has(input:checked)').innerText()
    // An amount that is not the chosen one, where the first button stood.
    const amount = bar(page).locator('.qt-tip__picks label', {
      hasText: '$5',
    })
    const box = (await amount.boundingBox())!
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    expect(at.x).toBeGreaterThan(stood.x)
    expect(at.x).toBeLessThan(stood.x + stood.width)
    expect(at.y).toBeGreaterThan(stood.y)
    expect(at.y).toBeLessThan(stood.y + stood.height)
    const words = await usual.innerText()
    expect(await chosen()).toBe('$1')
    for (const after of taps) {
      await page.waitForTimeout(Math.max(0, after - (await since()).now))
      await page.touchscreen.tap(at.x, at.y)
    }
    const first = await since()
    info.annotations.push({
      type: 'the taps came after the change by',
      description: first.taps.map((ms) => `${Math.round(ms)} ms`).join(', '),
    })
    // Only taps inside the second, each given to an amount, are a proof.
    expect(first.taps).toHaveLength(taps.length)
    for (const ms of first.taps) expect(ms).toBeLessThan(1_000)
    expect(first.amounts).toEqual(taps.map(() => true))
    await page.waitForTimeout(700)
    expect(await chosen()).toBe('$1')
    expect(await usual.innerText()).toBe(words)
    expect(await asked()).toBe(0)
    await expect(start(page)).toHaveCount(0)
    await page.waitForTimeout(Math.max(0, 1_500 - (await since()).now))
    await page.touchscreen.tap(at.x, at.y)
    await expect.poll(chosen).toBe('$5')
    await expect(usual).toContainText('$5')
    expect((await since()).taps[taps.length]).toBeGreaterThanOrEqual(1_000)
    // Choosing never sends.
    await page.waitForTimeout(700)
    expect(await asked()).toBe(0)
  })

// The tap that chose "$5" in CI: at half the first button's width. At 360 px
// that is the gap between the amounts and the button that came, and WebKit
// on Linux gives a tap there to the amount beside it. What the tap met is
// in the report; whatever it met, it chooses nothing and is no tip.
for (const after of [0, 300])
  test(`the usual button comes by itself where the first tip offered again stood: a tap at half the first button's width, ${after} ms after it, chooses no amount and is no tip`, async ({
    page,
  }, info) => {
    const run = runOf(info)
    await openSaved(page, run, { more: '&firstTip=fixture' })
    await page.evaluate(() =>
      (
        window as unknown as { __firstTipAgain: (now: boolean) => void }
      ).__firstTipAgain(true)
    )
    const offer = bar(page).locator('button[data-tips]')
    const usual = bar(page).locator(
      'button.qt-tip__button:not([data-wallet-tip-action])'
    )
    await expect(offer).toHaveText('Tip $1')
    await page.waitForTimeout(1_100)
    const box = (await offer.boundingBox())!
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    // Every tip the server was asked for.
    const asked = async () => (await sent(page, run)).requests
    // The change is timed in the page, on its own clock, and so is the tap,
    // by its own event's time. What the finger and its click were given.
    await page.evaluate(() => {
      const met: { type: string; at: number; on: string }[] = []
      Object.assign(window, { __met: met })
      for (const type of ['pointerdown', 'click'])
        addEventListener(
          type,
          (event) => {
            const on = event.target as Element
            met.push({
              type,
              at: event.timeStamp,
              on: on.closest('.qt-tip__picks')
                ? `the amount "${on.closest('label')?.innerText.trim() ?? ''}"`
                : on.closest('button')
                  ? 'the button'
                  : on.tagName.toLowerCase(),
            })
          },
          { capture: true }
        )
      ;(window as unknown as { __moneyArrives: () => void }).__moneyArrives()
      Object.assign(window, { __changed: performance.now() })
    })
    await expect(usual).toContainText('Tip')
    const since = () =>
      page.evaluate(() => {
        const { __changed, __met } = window as unknown as {
          __changed: number
          __met: { type: string; at: number; on: string }[]
        }
        return {
          now: performance.now() - __changed,
          met: __met.map(({ type, at, on }) => ({
            type,
            on,
            after: at - __changed,
          })),
        }
      })
    const chosen = () =>
      bar(page).locator('.qt-tip__picks label:has(input:checked)').innerText()
    const words = await usual.innerText()
    expect(await chosen()).toBe('$1')
    await page.waitForTimeout(Math.max(0, after - (await since()).now))
    await page.touchscreen.tap(at.x, at.y)
    await page.waitForTimeout(700)
    const { met } = await since()
    info.annotations.push({
      type: 'the tap met',
      description:
        met
          .map(
            ({ type, on, after }) => `${type} on ${on}, ${Math.round(after)} ms`
          )
          .join('; ') || 'nothing',
    })
    // Only a tap inside the second counts as a proof.
    const downs = met.filter(({ type }) => type === 'pointerdown')
    expect(downs).toHaveLength(1)
    expect(downs[0]!.after).toBeLessThan(1_000)
    expect(await chosen()).toBe('$1')
    expect(await usual.innerText()).toBe(words)
    expect(await asked()).toBe(0)
    await expect(bar(page)).not.toContainText(/Sending|Sent/)
    await expect(start(page)).toHaveCount(0)
  })

for (const [reason, said, tries] of [
  ['account-failed', 'could not open your account', ['account', 'gift']],
  ['account-fee', 'fees are higher than Quilltip can pay', ['account', 'gift']],
  ['paused', 'Practice money is paused right now', []],
  ['price', 'Dollar amounts are not available right now', []],
  ['refused', 'Practice money could not be given to your account', []],
] as const)
  test(`refused (${reason}) with nothing left to press: once the bar offers the tip again, its press opens a new start and never shows the old answer`, async ({
    page,
  }, info) => {
    await openSaved(page, runOf(info), {
      more: `&firstTip=fixture&firstTipGift=${reason}`,
    })
    await page.evaluate(() =>
      (
        window as unknown as { __firstTipAgain: (now: boolean) => void }
      ).__firstTipAgain(true)
    )
    const asked = () => page.evaluate(() => window.__firstTip!.asked)
    const offer = bar(page).getByRole('button', { name: 'Tip $1', exact: true })
    const button = (name: string) =>
      start(page).getByRole('button', { name, exact: true })
    const press = async () => {
      await expect(offer).toBeVisible()
      // It came by itself: its first second takes no press.
      await page.waitForTimeout(1_100)
      await offer.click()
    }
    const ask = ['account', 'gift']
    await press()
    // It came by itself where its placeholder stood: its first second takes
    // no press.
    await seenFirst(page, button(GIFT))
    await button(GIFT).click()
    // Its one "Try again", where it has one. It came by itself too.
    if (tries.length) {
      await seenFirst(page, button('Try again'))
      await button('Try again').click()
    }
    await expect(start(page)).toContainText(said)
    await expect(button('Try again')).toHaveCount(0)
    await expect.poll(asked).toEqual([...ask, ...tries])
    await atRest(start(page))
    await button('Keep reading').click()
    await expect(start(page)).toBeHidden()

    // Every text the sheet draws from here on.
    await page.evaluate(() => {
      const drawn: string[] = []
      Object.assign(window, { __drawn: drawn })
      const look = () => {
        const sheet = document.querySelector<HTMLElement>('dialog[open]')
        const text = sheet?.innerText ?? ''
        if (text && text !== drawn.at(-1)) drawn.push(text)
        requestAnimationFrame(look)
      }
      look()
    })
    await press()
    await expect(button(GIFT)).toBeVisible()
    await atRest(start(page))
    const drawn = await page.evaluate(
      () => (window as unknown as { __drawn: string[] }).__drawn
    )
    expect(drawn.length).toBeGreaterThan(0)
    expect(drawn.filter((text) => text.includes('was not sent'))).toEqual([])
    await page.screenshot({ path: info.outputPath('again-start.png') })
    // It asks as a first press does, once the reader has seen it.
    await seenFirst(page, button(GIFT))
    await button(GIFT).click()
    await expect.poll(asked).toEqual([...ask, ...tries, ...ask])
    if (tries.length) await expect(button('Try again')).toBeVisible()
  })

test('a browser that keeps nothing: the saved tip is on the bar once the server says so', async ({
  page,
}, info) => {
  await page.addInitScript((key) => {
    const { setItem } = Storage.prototype
    Storage.prototype.setItem = function (name, value) {
      if (name === key) throw new DOMException('Full.', 'QuotaExceededError')
      setItem.call(this, name, value)
    }
  }, RECORD)
  await openSaved(page, runOf(info))
  await hear(page, saved({ here: false }))
  await expect(savedButton(page)).toContainText('Saved, not sent')
  expect(
    await page.evaluate((key) => localStorage.getItem(key), RECORD)
  ).toBeNull()
})

test('ended before this visit: the article’s bar says so, and no notice does too', async ({
  page,
}, info) => {
  const calls = await openSaved(page, runOf(info))
  await hear(page, saved({ state: 'ended', reason: 'expired' }))
  await expect(bar(page)).toContainText(
    'Your saved $1 tip to Tomás Reyes was not sent. Its 7 days ended before Quilltip could send it.'
  )
  await expect(toasts(page).getByText('was not sent')).toHaveCount(0)
  await expect.poll(() => calls).toEqual(['savedTips:seen'])
})

test('dropped too late: Quilltip sent it first, and the page never says it was dropped', async ({
  page,
}, info) => {
  await openSaved(page, runOf(info), { record: true, drop: 'sent' })
  await savedButton(page).click()
  await sheet(page).getByRole('button', { name: 'Drop this tip' }).click()
  await hear(page, saved({ state: 'sent', sentAt: Date.now() }))
  await expect(
    toasts(page).getByText('Your saved $1 tip to Tomás Reyes was sent.')
  ).toBeVisible()
  await expect(page.locator('body')).not.toContainText('was dropped')
  await expect(sheet(page)).toBeHidden()
})

for (const [font, wide] of FONTS)
  test(`dropped, and the answer is lost, at 320 by 568 and 200% text in ${font}: the sheet claims nothing, and the end is said once it is known`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: 320, height: 568 })
    await page.addInitScript(() => {
      addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = '200%'
      })
    })
    const calls = await openSaved(page, runOf(info), {
      record: true,
      drop: 'lost',
    })
    if (wide) await setInAWideFont(page)
    await savedButton(page).click()
    const drop = sheet(page).getByRole('button', { name: 'Drop this tip' })
    await drop.click()
    const note = sheet(page).locator('.qt-newcomer__note[role=status]')
    await expect(note).toHaveText(
      'No answer came, so your tip may still be saved. Try again.'
    )
    await atRest(sheet(page))
    // With no scroll since the press.
    for (const part of [note, drop]) {
      await expect(part).toBeInViewport({ ratio: 0.99 })
      expect(await fits(part)).toEqual(WHOLE_ON_SCREEN)
    }
    await page.screenshot({ path: info.outputPath('no-answer.png') })
    await expect(toasts(page)).not.toContainText(/dropped|sent/)
    // The server has no such tip any more: it was dropped.
    await hear(page, null)
    await expect(sheet(page)).toBeHidden()
    await expect(toasts(page).getByText('Your tip was dropped.')).toBeVisible()
    await expect
      .poll(() => calls)
      .toEqual(['savedTips:drop', 'savedTips:drop', 'savedTips:seen'])
  })

for (const [font, wide] of FONTS)
  test(`the first receipt at 320 by 568 and 200% text in ${font}: where the money came from is whole and in reach`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: 320, height: 568 })
    await page.addInitScript(() => {
      addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = '200%'
      })
    })
    if (wide) await wideFromTheStart(page)
    await cold(page, runOf(info), '&exact=1', async (page) => {
      if (wide) await setInAWideFont(page)
    })
    await tip(page).scrollIntoViewIfNeeded()
    await tip(page).tap()
    await expect.poll(async () => (await passkey(page)).asked).toBe(1)
    await answer(page, 'make')
    const small = receipt(page).locator('.qt-receipt__small')
    await expect(small).toContainText('$4.00 left of $5.00 from Quilltip.', {
      timeout: 15_000,
    })
    await atRest(receipt(page))
    await small.scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath('first-receipt-large.png') })
    expect(await fits(small)).toEqual(WHOLE_ON_SCREEN)
  })

test('a tap where the saved tip stood does not tip when it goes', async ({
  page,
}, info) => {
  await openSaved(page, runOf(info), { record: true })
  await expect(savedButton(page)).toBeVisible()
  const from = await page.evaluate(() => {
    const dock = document.querySelector<HTMLElement>('.qt-read__dock')!
    return Number(dock.dataset.tipsFrom ?? 0)
  })
  expect(from).toBe(0)
  await hear(page, saved({ state: 'sent', sentAt: Date.now() }))
  await expect(savedButton(page)).toHaveCount(0)
  const held = await page.evaluate(() => {
    const dock = document.querySelector<HTMLElement>('.qt-read__dock')!
    return Number(dock.dataset.tipsFrom ?? 0)
  })
  expect(held).toBeGreaterThan(0)
})

for (const [font, wide] of FONTS)
  for (const screen of [
    { width: 320, height: 568 },
    { width: 390, height: 844 },
  ])
    test(`a saved tip at ${screen.width} by ${screen.height} and 200% text in ${font}: every word of the bar and the sheet is whole`, async ({
      page,
    }, info) => {
      await page.setViewportSize(screen)
      await page.addInitScript(() => {
        addEventListener('DOMContentLoaded', () => {
          document.documentElement.style.fontSize = '200%'
        })
      })
      await openSaved(page, runOf(info), { record: true })
      if (wide) await setInAWideFont(page)
      const button = savedButton(page)
      await button.scrollIntoViewIfNeeded()
      await expect(button).toBeVisible()
      expect(await fits(button)).toEqual(WHOLE_ON_SCREEN)
      await page.screenshot({ path: info.outputPath('bar-large.png') })
      await button.click()
      await expect(sheet(page)).toBeVisible()
      for (const part of [
        sheet(page).getByRole('button', { name: 'Keep reading' }),
        sheet(page).getByRole('button', { name: 'Drop this tip' }),
        sheet(page).locator('.qt-testnet'),
      ]) {
        await part.scrollIntoViewIfNeeded()
        await expect(part).toBeInViewport({ ratio: 0.99 })
        expect(await fits(part)).toEqual(WHOLE_ON_SCREEN)
      }
      await page.screenshot({ path: info.outputPath('sheet-large.png') })
    })

// The press while the network costs too much for a first gift
// (`gift=save`): what it does is said before the passkey.

const start = (page: Page) => page.getByRole('dialog')
const SAVE = 'Save this $1 with a passkey'
/** A signed-in start's button: it names the gift, and its press sends with
 * no prompt. */
const GIFT = 'Get $5 and tip $1'

test('a signed-out press at a high network price: the sheet says saved, not sent, before any passkey, with the way to tip now', async ({
  page,
}, info) => {
  await cold(page, runOf(info), '&gift=save')
  await tip(page).tap()
  await expect(start(page)).toBeVisible()
  await expect(start(page)).toContainText(
    'This $1 will be saved, not sent. The network is too expensive for a first tip right now.'
  )
  await expect(start(page)).toContainText(
    'If that does not happen within 7 days, or if you sign out here or link a wallet, the tip is dropped.'
  )
  await expect(
    start(page).getByText(
      'To tip now, create an account and link a Stellar wallet'
    )
  ).toBeVisible()
  expect((await passkey(page)).asked).toBe(0)
  await atRest(start(page))
  await page.screenshot({ path: info.outputPath('start-save.png') })
  await start(page).getByRole('button', { name: SAVE }).tap()
  await expect.poll(() => passkey(page)).toEqual({ asked: 1, inTap: [true] })
  await expect(page.locator('body')).not.toContainText('Sending')
})

/** The passkey is made: the account opens, and the tip is saved or not. */
async function pressToSave(page: Page, run: string, query = '') {
  await cold(page, run, `&gift=save${query}`)
  await tip(page).tap()
  await start(page).getByRole('button', { name: SAVE }).tap()
  await expect.poll(() => passkey(page)).toEqual({ asked: 1, inTap: [true] })
  await answer(page, 'make')
}

test('after the passkey the tip is saved: the bar says so, and nothing says it was sent', async ({
  page,
}, info) => {
  await pressToSave(page, runOf(info))
  await expect(bar(page)).toContainText('Saving your tip')
  await expect(start(page)).toBeHidden()
  await page.screenshot({ path: info.outputPath('saving.png') })
  await expect(savedButton(page)).toHaveText(
    `Saved, not sent Kept until ${dayOf(Date.now() + 7 * DAY)}`,
    { useInnerText: true }
  )
  await page.screenshot({ path: info.outputPath('saved.png') })
  // The account is there: nothing on the bar speaks to a signed-out reader.
  await expect(bar(page)).not.toContainText(
    /A passkey makes your account|I have an account|Use a wallet/,
    { useInnerText: true }
  )
  expect(
    await page.evaluate(
      () => (window as unknown as { passkey: { saved: unknown } }).passkey.saved
    )
  ).toMatchObject([{ articleId: ARTICLE._id, amountCents: 100 }])
  await expect(page.locator('body')).not.toContainText(/Sending|Sent \$1/)
  await savedButton(page).click()
  await expect(sheet(page)).toContainText(
    'Quilltip sends it when the network is cheaper, by '
  )
})

test('after the passkey the tip is not saved: the sheet says so, and that nothing was sent', async ({
  page,
}, info) => {
  await pressToSave(page, runOf(info), '&save=closed')
  await expect(start(page)).toContainText('Your tip was not saved')
  await expect(start(page)).toContainText(
    'Quilltip cannot save a tip right now. Nothing was sent.'
  )
  await atRest(start(page))
  await page.screenshot({ path: info.outputPath('not-saved.png') })
  await expect(savedButton(page)).toHaveCount(0)
})

test('the page goes away after the passkey, before the tip is saved: the next one has the server close it, says that it is not saved and offers the start signed in, until the server tells of a saved tip', async ({
  page,
}, info) => {
  await pressToSave(page, runOf(info), '&saveMs=600000')
  await expect(bar(page)).toContainText('Saving your tip')
  await expect
    .poll(() =>
      page.evaluate(
        (key) => JSON.parse(localStorage.getItem(key) ?? 'null'),
        RECORD
      )
    )
    .toMatchObject({
      articleId: ARTICLE._id,
      user: 'u1',
      credentialId: 'fixture-passkey',
      unopened: true,
    })
  // The same browser, signed in to the account that the passkey made.
  const server = later<Released>()
  await openSaved(page, runOf(info), {
    more: '&firstTip=fixture&firstTipMode=save',
    release: () => server.answer,
  })
  const offer = bar(page).getByRole('button', { name: 'Tip $1', exact: true })
  // The save may have reached the server: nothing is claimed or offered yet.
  await expect(bar(page)).toContainText('Checking')
  await expect(bar(page)).not.toContainText(NOT_SAVED)
  await expect(offer).toHaveCount(0)
  await hear(page, AGAIN)
  server.give('none')
  await expect(bar(page)).toContainText(NOT_SAVED)
  await expect(offer).toBeVisible()
  await expect(savedButton(page)).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('gone-before-saved.png') })
  // It came by itself: its first second takes no press.
  await page.waitForTimeout(1_100)
  // The start is open when the server tells of a tip saved elsewhere.
  await offer.click()
  await expect(start(page)).toContainText('This $1 will be saved, not sent.')
  await expect(
    start(page).getByRole('button', { name: 'Save this $1', exact: true })
  ).toBeVisible()
  await hear(page, saved({ requestId: 'another-press' }))
  await page.keyboard.press('Escape')
  await expect(start(page)).toBeHidden()
  await expect(savedButton(page)).toContainText('Saved, not sent')
  await expect(offer).toHaveCount(0)
  await expect(bar(page)).not.toContainText(NOT_SAVED)
  await page.screenshot({ path: info.outputPath('saved-after-all.png') })
})

/** What has the keyboard's focus now: the page, or a control by its words. */
const focusOn = (page: Page) =>
  page.evaluate(() => {
    const at = document.activeElement as HTMLElement | null
    return !at || at === document.body
      ? 'the page'
      : at.innerText.replace(/\s+/g, ' ').trim() || at.tagName
  })

/** The button of the bar that shows a first tip on its way. */
const taken = (page: Page) =>
  bar(page).locator('[data-focus-slot] button').filter({ visible: true })

/** Everything that takes the focus from now on, by its words, in order. */
const noteFocus = (page: Page) =>
  page.addInitScript(() => {
    const took: string[] = []
    Object.assign(window, { took })
    document.addEventListener('focusin', ({ target }) =>
      took.push((target as HTMLElement).innerText.replace(/\s+/g, ' ').trim())
    )
  })
const tookFocus = (page: Page) =>
  page.evaluate(() => (window as unknown as { took: string[] }).took)

for (const [name, kept, words] of [
  ['saved', { saving: SAVED.requestId }, 'Checking $1 Your first tip'],
  [
    'checked',
    { held: { requestId: 'press', until: Date.now() + 600_000 } },
    'Sending $1 Your first tip is still on its way.',
  ],
] as const)
  test(`the page reloaded while its first tip is being ${name}: the focus stays on the page, and no button of the bar takes it`, async ({
    page,
    browserName,
  }, info) => {
    // The server has not said what became of the tip.
    await page.route('**/fixture/api/query', (route) =>
      route.fulfill({
        json: { status: 'success', value: { status: 'held', lifeMs: 0 } },
      })
    )
    await noteFocus(page)
    await openSaved(page, runOf(info), {
      record: kept,
      more: '&firstTip=fixture&firstTipMode=save',
      release: () => later<Released>().answer,
    })
    await expect(taken(page)).toHaveText(words, { useInnerText: true })
    // Once a focus that the bar moves by itself would have come.
    await page.waitForTimeout(500)
    expect(await focusOn(page)).toBe('the page')
    expect(await tookFocus(page)).toEqual([])
    await page.screenshot({ path: info.outputPath('reloaded.png') })
    // The first Tab starts at the top of the page, not in the bar.
    await page.keyboard.press(tabTo(browserName))
    expect(await focusOn(page)).not.toBe('the page')
    await expect(bar(page).locator(':focus')).toHaveCount(0)
  })

/** What the bar says to a screen reader, apart from its buttons. */
const spoken = (page: Page) => bar(page).locator('.qt-read__said')

for (const [name, note] of [
  ['at once', false],
  ['after it had none', true],
] as const)
  test(`the page reloaded while its first tip is being saved, and the server has it ${name}: that is said once, and the focus stays on the page`, async ({
    page,
  }, info) => {
    const server = later<Released>()
    await openSaved(page, runOf(info), {
      record: 'saving',
      more: '&firstTip=fixture&firstTipMode=save',
      release: () => server.answer,
    })
    await expect(taken(page)).toContainText('Checking')
    await expect(spoken(page)).toHaveText('')
    if (note) {
      server.give('none')
      await expect(spoken(page)).toHaveText(NOT_SAVED)
    }
    await hear(page, note ? saved({ requestId: 'another-press' }) : saved())
    await expect(savedButton(page)).toBeVisible()
    await expect(spoken(page)).toHaveText('Saved, not sent')
    expect(await focusOn(page)).toBe('the page')
    // Its words go with it.
    await hear(page, saved({ state: 'sent', sentAt: Date.now() }))
    await expect(savedButton(page)).toHaveCount(0)
    await expect(spoken(page)).toHaveText('')
  })

test('a tip that was not saved is pressed again: the bar no longer holds the old sentence while the new one is on its way', async ({
  page,
}, info) => {
  await openSaved(page, runOf(info), reloadedWhileSaving)
  await expect(spoken(page)).toHaveText(NOT_SAVED)
  await hear(page, AGAIN)
  await page.waitForTimeout(1_100)
  await bar(page).getByRole('button', { name: 'Tip $1', exact: true }).tap()
  const save = start(page).getByRole('button', { name: 'Save this $1' })
  // It came by itself where its placeholder stood: its first second takes
  // no press.
  await seenFirst(page, save)
  await save.tap()
  await expect(taken(page)).toContainText('Saving your tip')
  await expect(bar(page)).not.toContainText(NOT_SAVED)
  await expect(spoken(page)).toHaveText('')
  await page.screenshot({ path: info.outputPath('saving-again.png') })
})

test('the first tip is refused at the price of its press: the bar says that it was not sent, on the screen and to a screen reader', async ({
  page,
}, info) => {
  await cold(page, runOf(info), '&thenPay=price-at-press')
  await tip(page).tap()
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  await answer(page, 'make')
  const words = 'The tip was not sent. You were not charged.'
  await expect(bar(page).locator('.qt-read__peek')).toHaveText(words)
  await expect(spoken(page)).toHaveText(words)
  await page.screenshot({ path: info.outputPath('not-sent.png') })
})

test('the page opens with a tip saved before: its button says so, and nothing is said on top', async ({
  page,
}, info) => {
  await openSaved(page, runOf(info), { record: true })
  await expect(savedButton(page)).toBeVisible()
  await hear(page, saved())
  await page.waitForTimeout(1_000)
  await expect(spoken(page)).toHaveText('')
  expect(await focusOn(page)).toBe('the page')
})

/** The page turns signed in while a tip is on its way, and the bar shows the
 * other copy of its button: the focus is on that one, and stays. */
const keepsFocus = async (page: Page, words: string) => {
  await expect(page.locator('html')).toHaveAttribute('data-session', 'held')
  await page.waitForTimeout(500)
  await expect(taken(page)).toContainText(words, { useInnerText: true })
  expect(await focusOn(page)).toContain(words)
}

for (const how of ['a tap', 'the keyboard'] as const)
  test(`the sheet closes over a press by ${how}: the focus goes to the tip in the bar, and to its button when it is saved`, async ({
    page,
  }, info) => {
    const press = (button: Locator) =>
      how === 'a tap' ? button.tap() : button.press('Enter')
    await noteFocus(page)
    await cold(page, runOf(info), '&gift=save&saveMs=3500')
    await press(tip(page))
    await press(start(page).getByRole('button', { name: SAVE }))
    await expect.poll(() => passkey(page)).toEqual({ asked: 1, inTap: [true] })
    await answer(page, 'make')
    await expect(start(page)).toBeHidden()
    await expect.poll(() => tookFocus(page)).toContain('Saving your tip')
    await keepsFocus(page, 'Saving your tip')
    await expect(savedButton(page)).toBeVisible()
    await expect(savedButton(page)).toBeFocused()
    // The focus reads it: it is not said a second time.
    await page.waitForTimeout(1_000)
    await expect(spoken(page)).toHaveText('')
  })

/** Presses the sheet's Save by script in the step that puts its button into
 * the document: with no pointer and no wait, so before anything a person
 * can do. `earlyPress.view`: the sheet's view at that press. */
const pressSaveAsItIsDrawn = (page: Page) =>
  page.addInitScript(() => {
    const earlyPress = { view: null as string | null, done: false }
    Object.assign(window, { earlyPress })
    new MutationObserver(() => {
      if (earlyPress.done) return
      const body = document.querySelector('.qt-newcomer')
      const button = Array.from(body?.querySelectorAll('button') ?? []).find(
        (each) => (each.textContent ?? '').trim().startsWith('Save this')
      )
      if (!body || !button) return
      earlyPress.done = true
      earlyPress.view = body.getAttribute('data-view')
      button.focus()
      button.click()
    }).observe(document, { subtree: true, childList: true })
  })

/** The page's ask for the first tip's tab lock gets no answer until the
 * sheet's button shows that a press waits; the answer goes out in that
 * step. So the press is before the answer with no timing guess, and no
 * time passes between them. `lockHeld`: how often the page asked, and what
 * stood when the answer went out. Every other lock request goes on. */
const answerTheLockOnceAPressWaits = (page: Page) =>
  page.addInitScript(() => {
    const lockHeld = {
      asks: 0,
      answered: null as { view: string | null; asked: number } | null,
    }
    Object.assign(window, { lockHeld })
    const waiting: (() => void)[] = []
    const locks = navigator.locks
    const real = locks.request.bind(locks) as (
      ...args: unknown[]
    ) => Promise<unknown>
    locks.request = ((...args: unknown[]) => {
      const [name, options] = args
      const first =
        name === 'quilltip:first-tip' &&
        typeof options === 'object' &&
        options !== null &&
        (options as { ifAvailable?: boolean }).ifAvailable === true
      if (!first || lockHeld.answered) return real(...args)
      lockHeld.asks += 1
      return new Promise<void>((go) => waiting.push(go)).then(() =>
        real(...args)
      )
    }) as typeof locks.request
    new MutationObserver(() => {
      if (lockHeld.answered) return
      const body = document.querySelector('.qt-newcomer')
      if (!body?.querySelector('button[aria-busy="true"]')) return
      lockHeld.answered = {
        view: body.getAttribute('data-view'),
        asked: (window as unknown as { passkey: Passkey }).passkey.asked,
      }
      waiting.splice(0).forEach((go) => go())
    }).observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['aria-busy'],
    })
  })

test('Save is pressed in the step that draws the sheet: the passkey is asked for, once', async ({
  page,
}, info) => {
  await pressSaveAsItIsDrawn(page)
  await cold(page, runOf(info), '&gift=save&saveMs=3500')
  await tip(page).tap()
  await expect.poll(() => passkey(page)).toMatchObject({ asked: 1 })
  // The button is in the sheet's first drawing, busy while the start is
  // prepared: the press was made there, and waited.
  expect(
    await page.evaluate(
      () => (window as unknown as { earlyPress: { view: string } }).earlyPress
    )
  ).toEqual({ view: 'preparing', done: true })
  await answer(page, 'make')
  await expect(start(page)).toBeHidden()
  await expect(taken(page)).toContainText('Saving your tip')
  expect((await passkey(page)).asked).toBe(1)
})

test('Save is pressed before the browser has answered the ask for the tab lock: the press waits for the answer, and the passkey is asked for once', async ({
  page,
}, info) => {
  await answerTheLockOnceAPressWaits(page)
  await cold(page, runOf(info), '&gift=save&saveMs=3500')
  await tip(page).tap()
  await start(page).getByRole('button', { name: SAVE }).tap()
  await expect.poll(() => passkey(page)).toMatchObject({ asked: 1 })
  // One ask, from the line's choice on; at its answer the press waited,
  // and nothing was asked for yet.
  expect(
    await page.evaluate(
      () => (window as unknown as { lockHeld: unknown }).lockHeld
    )
  ).toEqual({ asks: 1, answered: { view: 'preparing', asked: 0 } })
  await expect(start(page)).not.toContainText('another Quilltip tab')
  await answer(page, 'make')
  await expect(start(page)).toBeHidden()
  await expect(taken(page)).toContainText('Saving your tip')
  expect((await passkey(page)).asked).toBe(1)
})

test('a press by the keyboard in the bar itself, with no sheet: the focus stays on the tip while it is on its way', async ({
  page,
}, info) => {
  await noteFocus(page)
  await cold(page, runOf(info), '&giftMs=600000')
  await tip(page).press('Enter')
  await expect.poll(() => passkey(page)).toEqual({ asked: 1, inTap: [true] })
  await answer(page, 'make')
  await expect(taken(page)).toContainText('Sending')
  await keepsFocus(page, 'Sending $1')
})

for (const [font, wide] of FONTS)
  test(`the start of a saved tip at 320 by 568 and 200% text in ${font}: every word and every way is whole and in reach`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: 320, height: 568 })
    await page.addInitScript(() => {
      addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = '200%'
      })
    })
    if (wide) await wideFromTheStart(page)
    await cold(page, runOf(info), '&gift=save', async (page) => {
      if (wide) await setInAWideFont(page)
    })
    await tip(page).scrollIntoViewIfNeeded()
    await tip(page).tap()
    await expect(start(page)).toBeVisible()
    await atRest(start(page))
    await page.screenshot({ path: info.outputPath('start-save-large.png') })
    for (const [at, part] of [
      start(page).getByText('This $1 will be'),
      start(page).getByRole('button', { name: SAVE }),
      start(page).getByText('To tip now, create an account'),
    ].entries()) {
      await part.scrollIntoViewIfNeeded()
      await expect(part).toBeInViewport()
      await page.screenshot({ path: info.outputPath(`start-large-${at}.png`) })
      expect(await fits(part)).toEqual(WHOLE_ON_SCREEN)
    }
  })
