/**
 * A sheet that is open when its sign-in ends (shell/sheets/sheetOwner.ts), in
 * two real tabs of one browser on the local backend:
 *
 * 1. Another tab signs out, or signs in as somebody else, and this page does
 *    not load again: its reader stays on "Leave page?", the same change comes
 *    twice within a minute, the load hangs or brings nothing. Nothing of the
 *    first account is left in an open sheet, also not while it closes.
 * 2. The sign-in is checked and the check has no answer: the sheet stays and
 *    shows nothing of the account, for as long as that takes. It closes when
 *    the answer is no. When it is yes, the sheet is there as it was, and
 *    takes no press for a second.
 * 3. An ordinary renewal, a new session of the same account, a look into
 *    another window and a short time offline change nothing.
 *
 * The receipt is that of a tip which waits for its reader's press. The test
 * writes that tip into the browser's storage, in the form in which the app
 * keeps one of its own; no tip is made, signed or sent here. The rest is the
 * app itself: Balance and the Shelf read the tip, draw it and open its
 * receipt. The accounts are new and have no balance, so the receipt says that
 * the tip cannot go out and offers no Send. Send in a receipt that was covered
 * like this one: e2e/pocket.spec.ts.
 *
 * Runs in the sign-in suite (bun run test:e2e:auth).
 */
import { randomBytes, randomUUID } from 'crypto'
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
/** Where the app keeps the tips of this browser (lib/payments/storedTips.ts). */
const TIPS_KEY = 'quilltip-balance-tips'
const HOUR = 60 * 60 * 1_000

type Tokens = { token: string; refreshToken: string }

const claims = (token: string) =>
  JSON.parse(
    Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')
  ) as { sub: string; iat: number }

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

async function newAccount(name: string) {
  const account = {
    email: `sheets-${randomBytes(6).toString('hex')}@example.test`,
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
      // A busy machine can time the hashing out after the account was made.
      try {
        await sessionOf(account)
        return account
      } catch {
        if (attempt >= 3) throw error
      }
    }
  }
}

/** Another tab of this browser: a page that runs nothing of the app. What it
 * stores reaches the app's page as a storage event. */
async function inAnotherTab<A>(
  context: BrowserContext,
  run: (arg: A) => void,
  arg: A
) {
  const other = await context.newPage()
  await other.goto('/robots.txt')
  await other.evaluate(run as never, arg as never)
  await other.close()
}

const storeSession = ([jwt, refresh, value]: readonly [
  string,
  string,
  Tokens,
]) => {
  localStorage.setItem(jwt, value.token)
  localStorage.setItem(refresh, value.refreshToken)
  localStorage.setItem('quilltip:shell:signed-in', '1')
}

/** Another tab signs in, over whatever session this browser holds. The first
 * page of a test starts with the session that is stored so. */
async function signIn(context: BrowserContext, tokens: Tokens) {
  // The page asks for a new token as it opens. Within the second in which this
  // one was issued it would get the same text again, and watch for no end.
  const left = (claims(tokens.token).iat + 1) * 1_000 + 50 - Date.now()
  if (left > 0) await new Promise((resolve) => setTimeout(resolve, left))
  await inAnotherTab(context, storeSession, [
    tokenKey(),
    refreshKey(),
    tokens,
  ] as const)
}

const signOut = (context: BrowserContext) =>
  inAnotherTab(
    context,
    (keys: readonly string[]) => {
      for (const key of keys) localStorage.removeItem(key)
    },
    [tokenKey(), refreshKey(), 'quilltip:shell:signed-in']
  )

/** What the test sees and steers in the page, from before its first script. */
async function prepare(context: BrowserContext) {
  await context.addInitScript(() => {
    const w = window as unknown as {
      /** The mark of this page load (lib/payments/pageLoad.ts). */
      __load: string
      __clockOffsetMs: number
      /** The timers for more than half an hour from now. */
      __far: (() => void)[]
    }
    // The page tells its mark to nobody, and a tip that is not from its own
    // load waits for no press. So every random id of one load is the same
    // here.
    const load = crypto.randomUUID()
    w.__load = load
    Object.defineProperty(crypto, 'randomUUID', { value: () => load })
    w.__clockOffsetMs = 0
    const now = Date.now.bind(Date)
    Date.now = () => now() + w.__clockOffsetMs
    w.__far = []
    const real = window.setTimeout.bind(window)
    window.setTimeout = ((
      run: TimerHandler,
      ms?: number,
      ...rest: unknown[]
    ) => {
      if (typeof run === 'function' && (ms ?? 0) > 30 * 60 * 1_000)
        w.__far.push(() => (run as (...args: unknown[]) => void)(...rest))
      return real(run, ms, ...rest)
    }) as typeof setTimeout
  })
}

/** What the page says of itself, five times a second. A test cannot ask while
 * a new load hangs: Chromium answers nothing then. */
type Report = {
  load: string
  /** Open sheets. */
  sheets: number
  /** The focus stands on something of the page, outside every sheet. */
  focused: boolean
  text: string
}

/** One moment of the page: whether an open or closing sheet holds a word of
 * the account (`sheet`), whether the page around it does (`page`). */
type Moment = 'sheet and page' | 'sheet' | 'page' | 'nothing'

/**
 * Every moment of the page from `watch.start` on, over its loads too, looked
 * at after each change of the document, before it is drawn, and in each frame.
 * Equal neighbours count once. Looked at: text, attributes (links, names),
 * what stands in a field, and the page's title.
 */
async function watchWords(page: Page) {
  const moments: Moment[] = []
  const reports: Report[] = []
  await page.exposeFunction('__moment', (moment: Moment) => {
    if (moments.at(-1) !== moment) moments.push(moment)
  })
  await page.exposeFunction('__report', (report: Report) => {
    reports.push(report)
  })
  await page.addInitScript(() => {
    const w = window as unknown as {
      __moment: (moment: string) => void
      __report: (report: Report) => void
      /** When the words last came back into a sheet. */
      __backAt?: number
    }
    const holds = (root: Element, words: string[], skip?: Element[]) => {
      const elements = [root, ...root.querySelectorAll('*')]
      for (const element of elements) {
        if (/^(SCRIPT|STYLE|TEMPLATE)$/.test(element.tagName)) continue
        if (skip?.some((other) => other.contains(element))) continue
        const said = [...element.attributes].map(({ value }) => value)
        for (const node of element.childNodes)
          if (node instanceof Text) said.push(node.data)
        if ('value' in element && typeof element.value === 'string')
          said.push(element.value)
        if (said.some((text) => words.some((word) => text.includes(word))))
          return true
      }
      return false
    }
    let last = ''
    const look = () => {
      const asked = sessionStorage.getItem('__words')
      if (!asked || !document.documentElement) return
      const words = JSON.parse(asked) as { sheet: string[]; page: string[] }
      const sheets = [...document.querySelectorAll('dialog')]
      const sheet = sheets.some((dialog) => holds(dialog, words.sheet))
      const around = holds(document.documentElement, words.page, sheets)
      const moment = sheet
        ? around
          ? 'sheet and page'
          : 'sheet'
        : around
          ? 'page'
          : 'nothing'
      if (moment === last) return
      if (sheet && !last.startsWith('sheet')) w.__backAt = performance.now()
      last = moment
      w.__moment(moment)
    }
    new MutationObserver(look).observe(document, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    })
    const frame = () => {
      look()
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
    const load = crypto.randomUUID()
    setInterval(() => {
      const at = document.activeElement
      if (document.body)
        w.__report({
          load,
          sheets: document.querySelectorAll('dialog[open]').length,
          focused:
            !!at && at !== document.body && !at.closest('dialog, [inert]'),
          text: document.body.innerText,
        })
    }, 200)
  })
  /** What the page says after this moment. */
  const report = async () => {
    const before = reports.length
    // One can be under way.
    await expect
      .poll(() => reports.length, { timeout: 15_000, intervals: [100] })
      .toBeGreaterThan(before + 1)
    return reports.at(-1)!
  }
  return {
    moments,
    report,
    /** `sheet`: words of the account in the open sheet. `page`: words that
     * the page around it shows while it knows its reader. `first`: where
     * they stand now. */
    start: async (
      words: { sheet: string[]; page: string[] },
      first: Moment = 'sheet and page'
    ) => {
      await page.evaluate(
        (asked) => sessionStorage.setItem('__words', asked),
        JSON.stringify(words)
      )
      await expect.poll(() => moments).toEqual([first])
    },
  }
}

/** The words of one tip, each found nowhere else. */
function tipWords() {
  const stamp = randomBytes(4).toString('hex')
  return {
    title: `The title ${stamp}`,
    writer: `Writer ${stamp}`,
    line: `The line that was tipped ${stamp}.`,
    href: `/writer-${stamp}/the-article-${stamp}`,
    /** "$7": no other amount on these pages. */
    amount: '$7',
  }
}
type TipWords = ReturnType<typeof tipWords>

/** A tip of the page's own load that waits for its reader's press on Send. */
async function putWaitingTip(
  context: BrowserContext,
  page: Page,
  { token }: Tokens,
  words: TipWords,
  createdAt = Date.now()
) {
  const requestId = randomUUID()
  const pair = claims(token).sub
  const entry = {
    requestId,
    userId: pair.split('|')[0]!,
    articleId: `article-${requestId}`,
    passage: { text: words.line, startOffset: 0, endOffset: words.line.length },
    amountCents: 700,
    estimate: '70000000',
    createdAt,
    meta: {
      articleTitle: words.title,
      writerName: words.writer,
      href: words.href,
    },
    pressedFor: pair,
    waiting: true,
    load: await page.evaluate(
      () => (window as unknown as { __load: string }).__load
    ),
  }
  await inAnotherTab(
    context,
    ([key, value]: readonly [string, string]) =>
      localStorage.setItem(key, value),
    [TIPS_KEY, JSON.stringify([entry])] as const
  )
  return requestId
}

const storedTip = (page: Page, requestId: string) =>
  page.evaluate(
    ([key, id]) =>
      (
        JSON.parse(localStorage.getItem(key!) ?? '[]') as {
          requestId: string
          waiting?: boolean
          pressedAt?: number
        }[]
      ).find((entry) => entry.requestId === id) ?? null,
    [TIPS_KEY, requestId]
  )

/** A press on something that has just come: a sheet takes no pointer's press
 * for its first 400 ms. */
async function pressWhenSettled(target: Locator) {
  await expect(target).toBeVisible({ timeout: 15_000 })
  await target.page().waitForTimeout(500)
  await target.click()
}

/** Where a control stands once its sheet no longer moves: the same place
 * twice, a while apart. Two looks in one frame say nothing. */
async function restingBox(page: Page, target: Locator) {
  for (let last = await target.boundingBox(), looks = 0; looks < 25; looks++) {
    await page.waitForTimeout(200)
    const now = await target.boundingBox()
    if (now && JSON.stringify(now) === JSON.stringify(last)) return now
    last = now
  }
  throw new Error('the control does not come to rest')
}

const openSheets = (page: Page) => page.locator('dialog[open]')
const placeholder = (page: Page) => page.locator('[data-sheet-checked]')

type From = 'Balance' | 'the Shelf' | 'the balance sheet'
const PATHS: Record<From, string> = {
  Balance: '/pocket',
  'the Shelf': '/shelf',
  'the balance sheet': '/',
}

/** What the receipt of a tip that waits says to a reader with no balance. */
const NO_BALANCE =
  'You have no testnet balance for tips. This tip won’t be sent automatically.'

/** The receipt is open and shows its tip, and why that cannot go out. */
async function expectReceipt(page: Page, words: TipWords) {
  // Over the balance sheet it is the second one.
  const receipt = openSheets(page).last()
  await expect(receipt.getByText(NO_BALANCE, { exact: true })).toBeVisible({
    timeout: 15_000,
  })
  await expect(receipt.locator('[data-modal-title]')).toHaveText('Receipt')
  await expect(receipt.getByText('Not sent', { exact: true })).toBeVisible()
  for (const text of [words.writer, words.line, words.title])
    await expect(receipt.getByText(text)).toBeVisible()
  await expect(receipt).toContainText(words.amount)
  await expect(receipt.getByRole('button', { name: /send|tip/i })).toHaveCount(
    0
  )
}

/** Opens the receipt of the waiting tip where a reader opens it. */
async function openReceipt(page: Page, from: From, words: TipWords) {
  if (from === 'the balance sheet')
    await pressWhenSettled(
      page
        .getByRole('link', { name: /Open balance$/ })
        .filter({ visible: true })
    )
  const list =
    from === 'the balance sheet' ? openSheets(page) : page.getByRole('main')
  await pressWhenSettled(
    from === 'the Shelf'
      ? list.getByRole('button').filter({ hasText: words.line })
      : list.getByRole('button', {
          // By its writer: a tip from before a sign-out has no name.
          name: new RegExp(`^${words.writer}, .*open receipt$`),
        })
  )
  await expectReceipt(page, words)
}

/** A page signed in as a new account, with its receipt open and watched. */
async function readerWithReceipt(
  context: BrowserContext,
  page: Page,
  from: From,
  { tipAt }: { tipAt?: number } = {}
) {
  await prepare(context)
  const watch = await watchWords(page)
  const refresh = await holdNextRefresh(page)
  const account = await newAccount('First Reader')
  const tokens = await sessionOf(account)
  await signIn(context, tokens)
  await page.goto(PATHS[from])
  await refresh.settled(1)
  const words = tipWords()
  const requestId = await putWaitingTip(context, page, tokens, words, tipAt)
  await openReceipt(page, from, words)
  await watch.start(
    {
      sheet: Object.values(words),
      page: [words.title, words.writer, words.line, words.href],
    },
    // Balance is a sheet there itself.
    from === 'the balance sheet' ? 'sheet' : 'sheet and page'
  )
  return { account, words, requestId, watch, refresh }
}

/** Holds the page's next request for a new token until `release`, and counts
 * the ones that were answered. */
async function holdNextRefresh(page: Page) {
  const isRefresh = (url: string, body: string | null) =>
    url.includes('/api/action') &&
    (body ?? '').includes('"path":"auth:signIn"') &&
    (body ?? '').includes('refreshToken')
  let held: Route | null = null
  let armed = false
  let answered = 0
  page.on('response', (response) => {
    const request = response.request()
    if (isRefresh(request.url(), request.postData())) answered += 1
  })
  await page.route('**/api/action', async (route) => {
    const request = route.request()
    if (armed && isRefresh(request.url(), request.postData())) {
      armed = false
      held = route
      return
    }
    await route.continue()
  })
  return {
    answered: () => answered,
    /** So many were answered, and none came for a moment after. */
    settled: async (count: number) => {
      await expect
        .poll(() => answered, { timeout: 15_000 })
        .toBeGreaterThanOrEqual(count)
      await page.waitForTimeout(500)
    },
    arm: () => {
      armed = true
    },
    reached: () =>
      expect.poll(() => held !== null, { timeout: 15_000 }).toBe(true),
    release: async () => {
      const route = held
      held = null
      await route?.continue()
    },
  }
}

/** The device wakes two hours later: the page's token is past its end, and the
 * page asks whether the sign-in still stands. */
const wakeLater = (page: Page) =>
  page.evaluate((later) => {
    const w = window as unknown as { __clockOffsetMs: number }
    w.__clockOffsetMs += later
    document.dispatchEvent(new Event('visibilitychange'))
  }, 2 * HOUR)

/** "Leave page?" stands, as while words are unsent, and the reader stays. */
async function stayOnThePage(page: Page) {
  await page.evaluate(() =>
    window.addEventListener('beforeunload', (event) => {
      event.preventDefault()
      event.returnValue = ''
    })
  )
  const reader = { asked: 0 }
  page.on('dialog', (dialog) => {
    if (dialog.type() === 'beforeunload') reader.asked += 1
    void dialog.dismiss()
  })
  return reader
}

type Watch = Awaited<ReturnType<typeof watchWords>>

/** No open sheet, no word of the account in any moment since its sheet left,
 * and the focus on something that is there. */
async function expectClosed(
  page: Page,
  watch: Watch,
  words: { amount?: string } = {}
) {
  await expect
    .poll(async () => (await watch.report()).sheets, { timeout: 15_000 })
    .toBe(0)
  // Past the closing animation, and past a late answer.
  await page.waitForTimeout(1_500)
  const after = await watch.report()
  expect(after.sheets).toBe(0)
  expect(watch.moments.at(-1)).toBe('nothing')
  if (words.amount) expect(after.text).not.toContain(words.amount)
  expect(after.focused, 'the focus is on the page').toBe(true)
}

/** While its page knew its reader no longer, no sheet held a word of them. */
const expectNeverAlone = (moments: Moment[]) =>
  expect(moments).not.toContain('sheet')

const CHANGES = {
  'signs out': (context: BrowserContext) => signOut(context),
  'signs in as somebody else': async (context: BrowserContext) =>
    signIn(context, await sessionOf(await newAccount('Second Reader'))),
}
type Change = keyof typeof CHANGES
const EACH_CHANGE = Object.keys(CHANGES) as Change[]

for (const change of EACH_CHANGE)
  for (const from of Object.keys(PATHS) as From[])
    test(`a receipt opened from ${from} closes when another tab ${change} and the reader stays on the page`, async ({
      context,
      page,
    }) => {
      const { words, watch } = await readerWithReceipt(context, page, from)
      const reader = await stayOnThePage(page)
      const { load } = await watch.report()
      await CHANGES[change](context)
      await expect
        .poll(() => reader.asked, { timeout: 15_000 })
        .toBeGreaterThanOrEqual(1)
      // The balance sheet stays: it says by itself that nobody is signed in.
      if (from === 'the balance sheet') {
        await expect(
          openSheets(page).getByText('Sign in to see your balance')
        ).toBeVisible({ timeout: 15_000 })
        await expect(openSheets(page)).toHaveCount(1)
        await page.waitForTimeout(1_500)
        expect(watch.moments).toEqual(['sheet', 'nothing'])
        // The row that opened the receipt is gone too. The focus is in the
        // sheet that stays, not behind it.
        const title = openSheets(page).locator('[data-modal-title]')
        await expect(title).toHaveText('Balance')
        await expect(title).toBeFocused()
      } else {
        await expectClosed(page, watch, words)
        expectNeverAlone(watch.moments)
      }
      expect((await watch.report()).load).toBe(load)
    })

for (const width of [768, 1440])
  test(`at ${width} px the receipt closes too`, async ({ context, page }) => {
    await page.setViewportSize({ width, height: 900 })
    const { words, watch } = await readerWithReceipt(context, page, 'Balance')
    const reader = await stayOnThePage(page)
    await signOut(context)
    await expect
      .poll(() => reader.asked, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(1)
    await expectClosed(page, watch, words)
    expectNeverAlone(watch.moments)
  })

test('the second sign-out within a minute, for which the page does not load again, closes the receipt', async ({
  context,
  page,
}) => {
  const { account, words, watch } = await readerWithReceipt(
    context,
    page,
    'Balance'
  )
  // The first one: the page loads again, signed out.
  const { load } = await watch.report()
  await signOut(context)
  await expect
    .poll(async () => (await watch.report()).load, { timeout: 15_000 })
    .not.toBe(load)
  await page.waitForLoadState()
  await expect.poll(() => watch.moments.at(-1)).toBe('nothing')

  // The same account comes back, and its receipt is opened again.
  const again = await sessionOf(account)
  await signIn(context, again)
  await page.goto('/pocket')
  await expect(page.getByRole('main').getByText('Ready to tip')).toBeVisible({
    timeout: 15_000,
  })
  await page.waitForTimeout(1_000)
  await putWaitingTip(context, page, again, words)
  await openReceipt(page, 'Balance', words)
  await expect.poll(() => watch.moments.at(-1)).toBe('sheet and page')
  const from = watch.moments.length

  const second = await watch.report()
  await signOut(context)
  await expectClosed(page, watch, words)
  expectNeverAlone(watch.moments.slice(from))
  // It is the page that was open: nothing was loaded.
  expect((await watch.report()).load).toBe(second.load)
})

for (const [load, answer] of [
  ['hangs', null],
  ['brings nothing', 204],
] as const)
  for (const change of EACH_CHANGE)
    test(`the receipt closes when another tab ${change} and the new load ${load}`, async ({
      context,
      page,
    }) => {
      const { words, watch } = await readerWithReceipt(context, page, 'Balance')
      const before = await watch.report()
      let asked = 0
      const held: Route[] = []
      await page.route('**/*', async (route) => {
        const request = route.request()
        if (
          !request.isNavigationRequest() ||
          request.frame() !== page.mainFrame()
        )
          return route.fallback()
        asked += 1
        if (answer === null) held.push(route)
        else await route.fulfill({ status: answer })
      })
      try {
        await CHANGES[change](context)
        await expect
          .poll(() => asked, { timeout: 15_000 })
          .toBeGreaterThanOrEqual(1)
        await expectClosed(page, watch, words)
        expectNeverAlone(watch.moments)
        expect((await watch.report()).load).toBe(before.load)
      } finally {
        for (const route of held) await route.abort().catch(() => {})
      }
    })

/** What the sheet shows while the sign-in is checked, with no word of its
 * account anywhere in the document. */
async function expectChecked(page: Page, moments: Moment[], words: TipWords) {
  await expect(placeholder(page)).toBeVisible({ timeout: 15_000 })
  await expect(openSheets(page)).toHaveCount(1)
  await expect(
    openSheets(page).getByRole('status').filter({ hasText: /./ })
  ).toHaveText('Checking your sign-in.')
  expect(moments.at(-1)).toBe('nothing')
  await expect(page.getByText(words.amount, { exact: false })).toHaveCount(0)
  // Where the keyboard and a screen reader are: in the sheet.
  expect(
    await page.evaluate(
      () => !!document.activeElement?.closest('dialog[open]')
    ),
    'the focus is in the sheet'
  ).toBe(true)
}

test('a check of the sign-in with no answer leaves nothing in the open receipt, and a sign-in that ended closes it', async ({
  context,
  page,
}) => {
  test.setTimeout(90_000)
  const { words, watch, refresh } = await readerWithReceipt(
    context,
    page,
    'Balance',
    { tipAt: Date.now() + 2 * HOUR }
  )
  await stayOnThePage(page)
  const { token } = await page.evaluate(
    (key) => ({ token: localStorage.getItem(key)! }),
    tokenKey()
  )
  refresh.arm()
  await wakeLater(page)
  await refresh.reached()
  await expectChecked(page, watch.moments, words)
  // Past the ten seconds after which other parts of the page give up asking.
  await page.waitForTimeout(11_000)
  await expectChecked(page, watch.moments, words)
  expect(watch.moments).toEqual(['sheet and page', 'nothing'])

  // The session was ended elsewhere meanwhile; the page learns it now.
  const elsewhere = new ConvexHttpClient(CONVEX_URL!)
  elsewhere.setAuth(token)
  await elsewhere.action(api.auth.signOut, {})
  await refresh.release()
  await expectClosed(page, watch, words)
  // Not for one moment there again.
  expect(watch.moments).toEqual(['sheet and page', 'nothing'])
})

/** A press as it goes down: when, counted from the receipt's return, and the
 * link or button it is on. */
type Down = { by: string; at: number; on: string }

test('offline while the sign-in is checked: nothing in the open receipt; when it still stands the receipt is back as it was, and takes no press for a second', async ({
  context,
  page,
}) => {
  test.setTimeout(90_000)
  const { words, requestId, watch, refresh } = await readerWithReceipt(
    context,
    page,
    'Balance',
    { tipAt: Date.now() + 2 * HOUR }
  )
  const calls: string[] = []
  page.on('websocket', (socket) =>
    socket.on('framesent', ({ payload }) => {
      const sent = JSON.parse(String(payload)) as { udfPath?: string }
      if (/(prepareTip|submitTip|savedTips)/.test(sent.udfPath ?? ''))
        calls.push(sent.udfPath!)
    })
  )
  await page.evaluate(() => {
    const w = window as unknown as {
      __backAt: number
      __downs: Down[]
    }
    w.__downs = []
    for (const by of ['pointerdown', 'keydown'])
      window.addEventListener(
        by,
        ({ target }) =>
          w.__downs.push({
            by,
            at: performance.now() - w.__backAt,
            on: (target as Element).closest('a, button')?.textContent ?? '',
          }),
        true
      )
  })
  // The one control in this receipt: it leaves for the article.
  const readMore = openSheets(page).getByRole('link', { name: 'Read more' })
  const middle = async () => {
    await readMore.scrollIntoViewIfNeeded()
    const { x, y, width, height } = await restingBox(page, readMore)
    return [x + width / 2, y + height / 2] as const
  }
  const place = await middle()

  await context.setOffline(true)
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false)
  await wakeLater(page)
  await expectChecked(page, watch.moments, words)
  await page.waitForTimeout(11_000)
  await expectChecked(page, watch.moments, words)
  // A press where that link stood reaches nothing.
  await page.touchscreen.tap(...place)
  expect(watch.moments).toEqual(['sheet and page', 'nothing'])

  // The network is back, and with it the check's answer: still signed in.
  refresh.arm()
  await context.setOffline(false)
  await refresh.reached()
  await refresh.release()
  // Where the link stands once the receipt says all that it said: until the
  // balance is read again its last sentence is another one.
  const back = await page.waitForFunction(
    (sentence) => {
      const sheet = document.querySelector<HTMLElement>('dialog[open]')
      const link = [...(sheet?.querySelectorAll('a') ?? [])].find(
        ({ textContent }) => textContent === 'Read more'
      )
      if (!link || !sheet!.innerText.includes(sentence)) return null
      const { x, y, width, height } = link.getBoundingClientRect()
      return [x + width / 2, y + height / 2] as const
    },
    NO_BALANCE,
    { timeout: 15_000 }
  )
  await page.touchscreen.tap(...(await back.jsonValue())!)
  // By key too: no hold that is for fingers alone can stop this press, only
  // that of what came back. The link is there, or the tap has led away.
  await readMore.focus({ timeout: 2_000 })
  await page.keyboard.press('Enter')
  const downs = () =>
    page.evaluate(() => (window as unknown as { __downs: Down[] }).__downs)
  // One while the sign-in was checked, two as soon as the receipt was back.
  const [whileChecked, ...early] = await downs()
  expect(whileChecked!.on).toBe('')
  expect(early.map(({ by, on }) => [by, on])).toEqual([
    ['pointerdown', 'Read more'],
    ['keydown', 'Read more'],
  ])
  for (const { by, at } of early) {
    test.info().annotations.push({
      type: `the early ${by}, ms after the receipt was back`,
      description: String(Math.round(at)),
    })
    expect(at).toBeGreaterThanOrEqual(0)
    expect(at, 'the press came inside the second').toBeLessThan(1_000)
  }
  await page.waitForTimeout(1_500)
  // It led nowhere: the receipt stands as it was, and its tip waits as before.
  expect(new URL(page.url()).pathname).toBe('/pocket')
  await expect(openSheets(page)).toHaveCount(1)
  await expectReceipt(page, words)
  expect(await storedTip(page, requestId)).toMatchObject({ waiting: true })
  expect(await storedTip(page, requestId)).not.toHaveProperty('pressedAt')
  expect(calls).toEqual([])
  // They left the sheet and the page together, and came back once.
  expect(watch.moments.slice(0, 2)).toEqual(['sheet and page', 'nothing'])
  expect(watch.moments.at(-1)).toBe('sheet and page')
  expect(watch.moments.slice(2)).not.toContain('nothing')

  // The next press is taken: the reader leaves for the article.
  await page.touchscreen.tap(...(await middle()))
  await page.waitForURL(({ pathname }) => pathname === words.href, {
    timeout: 15_000,
  })
  await expect(openSheets(page)).toHaveCount(0)
  expect(calls).toEqual([])
})

test('a renewal, a new session of the same account, another window and a short time offline leave the open receipt as it is', async ({
  context,
  page,
}) => {
  const { account, words, watch, refresh } = await readerWithReceipt(
    context,
    page,
    'Balance'
  )
  const { load } = await watch.report()
  // Not for one moment out of the sheet.
  const stands = (after: string) => {
    test.info().annotations.push({
      type: `moments after ${after}`,
      description: watch.moments.join(', '),
    })
    expect(watch.moments, after).not.toContain('page')
    expect(watch.moments, after).not.toContain('nothing')
  }

  // The page's own renewal, shortly before its token ends: its timer, now.
  const before = refresh.answered()
  await page.evaluate(() => {
    const { __far } = window as unknown as { __far: (() => void)[] }
    for (const run of __far.splice(0)) run()
  })
  await refresh.settled(before + 1)
  stands('a renewal')

  // The reader is in another window, as for a wallet's question, and back.
  await page.evaluate(async () => {
    const show = (state: 'hidden' | 'visible') => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => state,
      })
      document.dispatchEvent(new Event('visibilitychange'))
    }
    window.dispatchEvent(new Event('blur'))
    show('hidden')
    await new Promise((resolve) => setTimeout(resolve, 1_000))
    show('visible')
    window.dispatchEvent(new Event('focus'))
  })
  await page.waitForTimeout(1_000)
  stands('another window')

  await context.setOffline(true)
  await page.waitForTimeout(2_000)
  await context.setOffline(false)
  await page.waitForTimeout(2_000)
  stands('a short time offline')

  await signIn(context, await sessionOf(account))
  await page.waitForTimeout(3_000)
  stands('a new session of the same account')
  await expect(placeholder(page)).toHaveCount(0)
  await expectReceipt(page, words)
  expect((await watch.report()).load).toBe(load)
})

for (const change of EACH_CHANGE)
  for (const { sheet, row, field } of [
    {
      sheet: 'Profile',
      row: /name and handle|Name, handle/,
      field: 'One line about you',
    },
    { sheet: 'Feedback', row: 'Send feedback', field: 'Tell us more' },
  ])
    test(`the ${sheet} sheet with typed words closes when another tab ${change} and the reader stays on the page`, async ({
      context,
      page,
    }) => {
      const stamp = randomBytes(4).toString('hex')
      const name = `Reader ${stamp}`
      const typed = `Typed words ${stamp}`
      await prepare(context)
      const watch = await watchWords(page)
      await signIn(context, await sessionOf(await newAccount(name)))
      await page.goto('/you')
      await expect(page.getByRole('main').getByText(name).first()).toBeVisible({
        timeout: 15_000,
      })
      await pressWhenSettled(
        page.getByRole('main').getByRole('button', { name: row })
      )
      const words = openSheets(page).getByLabel(field)
      await expect(words).toBeVisible({ timeout: 15_000 })
      await words.fill(typed)
      await watch.start({ sheet: [typed], page: [name] })
      const reader = await stayOnThePage(page)
      const { load } = await watch.report()
      await CHANGES[change](context)
      await expect
        .poll(() => reader.asked, { timeout: 15_000 })
        .toBeGreaterThanOrEqual(1)
      await expectClosed(page, watch)
      expectNeverAlone(watch.moments)
      expect((await watch.report()).load).toBe(load)
    })
