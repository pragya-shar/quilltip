/**
 * One browser, two accounts: one page load, one account. A page load acts
 * as the first account it takes, and signs in only while it holds none and
 * this browser stores none; any other sign-in loads it afresh. A token for
 * another account (stored by another tab), or its own token leaving this
 * browser (a sign-out in another tab), retires it: its connection is closed
 * before it sends anything more, the page shows its signed-out state, and it
 * asks once to load again, onto whatever account this browser now holds; if
 * the reader stays, the page offers that load as a button.
 *
 * The wire log records the type of every frame a page's connections send;
 * failure messages name the accounts X and Y, never their ids.
 *
 * The account a page acts as is read where the server reads it: the last
 * `Authenticate` the page's own connection sent (a user's token, or none).
 * A write through that connection lands under that account.
 *
 * Runs in the sign-in suite on a local backend (bun run test:e2e:auth).
 */
import { randomBytes } from 'crypto'
import {
  expect,
  type BrowserContext,
  type Page,
  type WebSocketRoute,
} from '@playwright/test'
import { ConvexHttpClient } from 'convex/browser'

import { api } from '../convex/_generated/api'
import { test } from './auth/test'

const CONVEX_URL = process.env.AUTH_E2E_CONVEX_URL
const localBackend =
  CONVEX_URL &&
  ['127.0.0.1', 'localhost'].includes(new URL(CONVEX_URL).hostname)
const X = {
  email: process.env.AUTH_E2E_EMAIL ?? '',
  password: process.env.AUTH_E2E_PASSWORD ?? '',
}

test.skip(
  !localBackend || !X.email || !X.password,
  'Needs the local backend: bun run test:e2e:auth'
)

const tokenKey = () =>
  `__convexAuthJWT_${CONVEX_URL!.replace(/[^a-zA-Z0-9]/g, '')}`
const refreshKey = () =>
  `__convexAuthRefreshToken_${CONVEX_URL!.replace(/[^a-zA-Z0-9]/g, '')}`

/** The user part of a session token's subject. */
const accountOf = (token: string | null | undefined): string | null =>
  token
    ? ((
        JSON.parse(
          Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')
        ) as { sub: string }
      ).sub.split('|')[0] ?? null)
    : null

/** A session token's whole subject: `<user>|<session>`. */
const subjectOf = (token: string | null | undefined): string | null =>
  token
    ? (
        JSON.parse(
          Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')
        ) as { sub: string }
      ).sub
    : null

type Tokens = { token: string; refreshToken: string }

/** The test's names for its accounts (X, Y): what failure messages say,
 * never an account id. */
const NAMES = new Map<string, string>()
const named = (id: string | null | undefined, name: string) => {
  if (id) NAMES.set(id, name)
  return id
}
/** An account as the test names it: X, Y, none, or another account. */
const as = (id: string | null | undefined): string =>
  id ? (NAMES.get(id) ?? 'another account') : 'none'
/** Wire log entries with each account named. */
const told = (entries: string[]): string =>
  entries
    .map((entry) =>
      entry.replace(/^authenticate (.+)$/, (_, id: string) =>
        id === 'none' ? entry : `authenticate ${as(id)}`
      )
    )
    .join(', ')

/** Signs in over HTTP on the local backend: the account's own new session. */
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

/** A second account for this test, on the local backend. */
async function newAccount(): Promise<{ email: string; password: string }> {
  const account = {
    email: `second-${randomBytes(6).toString('hex')}@example.test`,
    password: `Aa1${randomBytes(12).toString('hex')}`,
  }
  const client = new ConvexHttpClient(CONVEX_URL!)
  for (let attempt = 1; ; attempt++) {
    try {
      await client.action(api.auth.signIn, {
        provider: 'password',
        params: { ...account, flow: 'signUp', name: 'Second reader' },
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

/** The drafts a session's account owns, by title. */
async function draftTitles(tokens: Tokens): Promise<string[]> {
  const client = new ConvexHttpClient(CONVEX_URL!)
  client.setAuth(tokens.token)
  const drafts = (await client.query(api.articles.getUserDrafts, {})) as {
    title: string
  }[]
  return drafts.map((draft) => draft.title)
}

/**
 * The page's connection to the backend, as the server sees it: `account()`
 * is the account of the last `Authenticate` on the newest socket (null:
 * none), `log` what went out in order, and `write` sends a mutation on that
 * same connection, as the page's own code would.
 */
type Wire = {
  account: () => string | null | undefined
  /** The full subject (`<user>|<session>`) the connection last sent. */
  subject: () => string | null | undefined
  log: string[]
  /** Takes the page off the network (its connection drops, and new ones
   * fail) or back on. */
  offline: (off: boolean) => Promise<void>
  /** What the server sent the page, each with the length of `log` then. */
  received: { at: number; message: string }[]
  write: (
    udfPath: string,
    args: Record<string, unknown>
  ) => Promise<{ success: boolean; result?: unknown }>
}

async function watchWire(page: Page): Promise<Wire> {
  const log: string[] = []
  const received: { at: number; message: string }[] = []
  let newest: {
    server: WebSocketRoute
    account?: string | null
    subject?: string | null
  } | null = null
  const answers = new Map<number, (answer: { success: boolean }) => void>()
  let requestId = 1_000_000
  let cut = false
  let current: WebSocketRoute | null = null
  await page.routeWebSocket(/\/api\/[^/]+\/sync/, (ws) => {
    if (cut) {
      // Off the network: the connection fails, and the client keeps what
      // it would send.
      log.push('socket refused')
      void ws.close({ code: 4000, reason: 'offline' })
      return
    }
    current = ws
    const server = ws.connectToServer()
    const socket: {
      server: WebSocketRoute
      account?: string | null
      subject?: string | null
    } = { server }
    newest = socket
    log.push('socket')
    ws.onMessage((message) => {
      if (typeof message === 'string') {
        const sent = JSON.parse(message) as {
          type: string
          tokenType?: string
          value?: string
          udfPath?: string
        }
        if (sent.type === 'Authenticate') {
          socket.account =
            sent.tokenType === 'User' ? accountOf(sent.value) : null
          socket.subject =
            sent.tokenType === 'User' ? subjectOf(sent.value) : null
          log.push(`authenticate ${socket.account ?? 'none'}`)
        } else if (sent.type === 'Action' || sent.type === 'Mutation') {
          log.push(`${sent.type.toLowerCase()} ${sent.udfPath}`)
        } else {
          // Every other frame, by its type (a query set, a connect, an event).
          log.push(sent.type.toLowerCase())
        }
      }
      server.send(message)
    })
    server.onMessage((message) => {
      if (typeof message === 'string')
        received.push({ at: log.length, message })
      if (typeof message === 'string' && message.includes('MutationResponse')) {
        const answer = JSON.parse(message) as {
          requestId: number
          success: boolean
        }
        const done = answers.get(answer.requestId)
        if (done) {
          // Ours, not the page's: kept from the page.
          answers.delete(answer.requestId)
          done(answer)
          return
        }
      }
      ws.send(message)
    })
  })
  return {
    log,
    received,
    offline: async (off) => {
      cut = off
      if (off && current) {
        const ws = current
        current = null
        newest = null
        await ws.close({ code: 4000, reason: 'offline' })
      }
    },
    account: () => newest?.account,
    subject: () => newest?.subject,
    write: (udfPath, args) =>
      new Promise((resolve) => {
        const id = requestId++
        answers.set(id, resolve)
        newest!.server.send(
          JSON.stringify({
            type: 'Mutation',
            requestId: id,
            udfPath,
            args: [args],
          })
        )
      }),
  }
}

/** A mark that survives anything but a page load. */
const markPage = (page: Page) =>
  page.evaluate(() => {
    ;(window as { __sameLoad?: boolean }).__sameLoad = true
  })
const sameLoad = (page: Page) =>
  page.evaluate(() => (window as { __sameLoad?: boolean }).__sameLoad === true)

// The page may be loading again when it is read (a retired page reloads), so
// a read that a navigation interrupts is made again once the new load is in.
const storedAccount = async (
  page: Page
): Promise<ReturnType<typeof accountOf>> => {
  const read = () =>
    page.evaluate((key) => localStorage.getItem(key), tokenKey())
  try {
    return accountOf(await read())
  } catch (error) {
    if (!/Execution context was destroyed/.test(String(error))) throw error
    await page.waitForLoadState()
    return accountOf(await read())
  }
}

async function signInWithForm(
  page: Page,
  account: { email: string; password: string }
) {
  await page.getByLabel('Email').fill(account.email)
  await page.getByLabel('Password', { exact: true }).fill(account.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
}

/** Writes a session into this browser's storage from another page, as a
 * tab of this browser signing in or refreshing would: the storage event
 * reaches every other page. */
async function storeFromAnotherPage(context: BrowserContext, tokens: Tokens) {
  const other = await context.newPage()
  await other.goto('/robots.txt')
  await other.evaluate(
    ([jwtKey, refresh, value]) => {
      localStorage.setItem(jwtKey, value.token)
      localStorage.setItem(refresh, value.refreshToken)
    },
    [tokenKey(), refreshKey(), tokens] as const
  )
  await other.close()
}

/** What a sign-out in another tab of this browser leaves here: its
 * session removed from storage, which every other page hears. */
async function signOutFromAnotherPage(context: BrowserContext) {
  const other = await context.newPage()
  await other.goto('/robots.txt')
  await other.evaluate(
    ([jwtKey, refresh]) => {
      localStorage.removeItem(jwtKey)
      localStorage.removeItem(refresh)
    },
    [tokenKey(), refreshKey()] as const
  )
  await other.close()
}

/** Signs in with whichever form is showing: the sign-in sheet over the
 * page, or the sign-in page. */
async function signInWithShownForm(
  page: Page,
  account: { email: string; password: string }
) {
  const form = page.locator('form').filter({ has: page.getByLabel('Email') })
  await expect(form).toBeVisible({ timeout: 15_000 })
  await form.getByLabel('Email').fill(account.email)
  await form.getByLabel('Password', { exact: true }).fill(account.password)
  await form.getByRole('button', { name: 'Sign in', exact: true }).click()
}

/** Whether any field on the page holds `text`. */
const fieldHolds = (page: Page, text: string) =>
  page.evaluate(
    (t) =>
      [...document.querySelectorAll('input, textarea')].some((field) =>
        (field as HTMLInputElement).value.includes(t)
      ),
    text
  )

/** Opens a new draft signed in as `account`, with `title` and words typed
 * in, and the editor's "Leave page?" standing as while words are unsent.
 * Returns how often the page asked, and a switch for the reader's answer. */
async function editorWithWords(
  page: Page,
  account: { email: string; password: string },
  title: string
) {
  await page.goto('/signin?returnTo=%2Fwrite%2Fnew')
  await signInWithForm(page, account)
  await page.waitForURL(
    (url) =>
      /^\/write\/[^/]+$/.test(url.pathname) && !url.pathname.endsWith('/new')
  )
  await page.getByLabel('Title').fill(title)
  await page.getByRole('textbox', { name: 'Article' }).click()
  await page.keyboard.type('Words of this draft.')
  await expect(page.locator('.qt-write__status-text')).toHaveText('Saved', {
    timeout: 15_000,
  })
  await page.evaluate(() =>
    window.addEventListener('beforeunload', (event) => {
      event.preventDefault()
      event.returnValue = ''
    })
  )
  const reader = { asked: 0, stay: true }
  page.on('dialog', (dialog) => {
    if (dialog.type() !== 'beforeunload') return void dialog.dismiss()
    reader.asked += 1
    void (reader.stay ? dialog.dismiss() : dialog.accept())
  })
  return reader
}

test('a sign-in form left open while another tab signs in as X: submitting Y there signs nothing in; that page loads afresh, as X, and the other page stays as it is', async ({
  page,
  context,
}) => {
  const Y = await newAccount()
  const a = await context.newPage()
  const wireA = await watchWire(a)
  const wireB = await watchWire(page)

  // A: the sign-in page, opened signed out. B: signs in as X.
  await a.goto('/signin')
  await expect(a.getByLabel('Email')).toBeVisible()
  await page.goto('/signin?returnTo=%2Fpocket')
  await signInWithForm(page, X)
  await page.waitForURL((url) => url.pathname === '/pocket')
  named(await storedAccount(page), 'X')
  // A takes X's session from storage, and its form stays.
  await expect.poll(() => as(wireA.account()), { timeout: 15_000 }).toBe('X')
  await expect(a.getByLabel('Email')).toBeVisible()

  await markPage(a)
  await markPage(page)
  let loadsA = 0
  let loadsB = 0
  a.on('load', () => (loadsA += 1))
  page.on('load', () => (loadsB += 1))
  const fromA = wireA.log.length
  const fromB = wireB.log.length
  await signInWithForm(a, Y)

  // A signs nothing in: it loads afresh, still as X.
  await expect
    .poll(() => sameLoad(a).catch(() => true), { timeout: 15_000 })
    .toBe(false)
  await expect.poll(() => as(wireA.account()), { timeout: 15_000 }).toBe('X')
  const sentA = wireA.log.slice(fromA)
  expect(sentA, told(sentA)).not.toContain('action auth:signIn')
  expect(as(await storedAccount(a))).toBe('X')
  // B is as it was: the same load, as X.
  await page.waitForTimeout(3_000)
  expect([loadsA, loadsB]).toEqual([1, 0])
  expect(await sameLoad(page)).toBe(true)
  expect(as(wireB.account())).toBe('X')
  const sentB = wireB.log.slice(fromB)
  expect(sentB, told(sentB)).not.toContain('action auth:signIn')
})

test('a session token that moves to another account under a live page: the connection never takes it, and the page loads once, onto that account', async ({
  page,
  context,
}) => {
  const Y = await newAccount()
  const wire = await watchWire(page)
  await page.goto('/signin?returnTo=%2Fpocket')
  await signInWithForm(page, X)
  await page.waitForURL((url) => url.pathname === '/pocket')
  const x = named(await storedAccount(page), 'X')
  await expect.poll(() => as(wire.account()), { timeout: 15_000 }).toBe(as(x))
  let loads = 0
  page.on('load', () => (loads += 1))
  await markPage(page)

  // Another tab stores Y's session over X's, with no sign-out between.
  const ySession = await sessionOf(Y)
  const y = named(accountOf(ySession.token), 'Y')
  const from = wire.log.length
  await storeFromAnotherPage(context, ySession)

  await expect.poll(() => as(wire.account()), { timeout: 15_000 }).toBe(as(y))
  expect(await sameLoad(page)).toBe(false)
  // The page's first connection never sent Y's token: Y arrived only on
  // the connection of the new load.
  const sent = wire.log.slice(from)
  const reloaded = sent.indexOf('socket')
  expect(reloaded, told(sent)).toBeGreaterThanOrEqual(0)
  expect(sent.slice(0, reloaded), told(sent)).not.toContain(`authenticate ${y}`)
  // Once: still one load a while later.
  await page.waitForTimeout(3_000)
  expect(loads).toBe(1)
  expect(as(wire.account())).toBe(as(y))
  await expect(page.getByRole('main').getByText('Ready to tip')).toBeVisible()
})

test('a token for another account under the editor, its reload refused: the wire records no frame from its first connection after, the page says it is signed out, and a save and a publish on it land under neither account', async ({
  page,
  context,
}) => {
  const X = await newAccount()
  const Y = await newAccount()
  const wire = await watchWire(page)
  await page.goto('/signin?returnTo=%2Fwrite%2Fnew')
  await signInWithForm(page, X)
  await page.waitForURL(
    (url) =>
      /^\/write\/[^/]+$/.test(url.pathname) && !url.pathname.endsWith('/new')
  )
  const stamp = randomBytes(4).toString('hex')
  await page.getByLabel('Title').fill(`Kept ${stamp}`)
  await page.getByRole('textbox', { name: 'Article' }).click()
  await page.keyboard.type('Words written as X.')
  await expect(page.locator('.qt-write__status-text')).toHaveText('Saved', {
    timeout: 15_000,
  })
  const x = named(await storedAccount(page), 'X')
  await expect.poll(() => as(wire.account()), { timeout: 15_000 }).toBe(as(x))
  // The editor's "Leave page?", as it stands while words are unsent; the
  // reader answers Stay.
  await page.evaluate(() =>
    window.addEventListener('beforeunload', (event) => {
      event.preventDefault()
      event.returnValue = ''
    })
  )
  let asked = 0
  let stay = true
  page.on('dialog', (dialog) => {
    if (dialog.type() !== 'beforeunload') return void dialog.dismiss()
    asked += 1
    void (stay ? dialog.dismiss() : dialog.accept())
  })
  await markPage(page)
  const from = wire.log.length

  // Another tab stores Y's session over X's, with no sign-out between.
  const ySession = await sessionOf(Y)
  const y = named(accountOf(ySession.token), 'Y')
  await storeFromAnotherPage(context, ySession)

  // The page asked to load again; the reader stayed. Its first connection
  // is closed, and its new one acts as nobody.
  await expect.poll(() => asked, { timeout: 15_000 }).toBeGreaterThanOrEqual(1)
  await expect
    .poll(() => wire.log.slice(from).includes('socket'), {
      timeout: 15_000,
      message: told(wire.log.slice(from)),
    })
    .toBe(true)
  expect(wire.account() ?? null).toBeNull()
  expect(await sameLoad(page)).toBe(true)

  // The editor says so, with the words kept on this device, and offers no
  // save or publish.
  const main = page.getByRole('main')
  await expect(main.getByText('You are signed out')).toBeVisible()
  await expect(main.getByText('Your words are kept.')).toBeVisible()
  await expect(page.getByLabel('Title')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Publish' })).toHaveCount(0)
  // A save and a publish sent through the page's own connection: refused.
  const asX = new ConvexHttpClient(CONVEX_URL!)
  asX.setAuth((await sessionOf(X)).token)
  const drafts = (await asX.query(api.articles.getUserDrafts, {})) as {
    _id: string
    title: string
    updatedAt: number
  }[]
  const draft = drafts.find((d) => d.title === `Kept ${stamp}`)!
  const id = draft._id
  const save = await wire.write('articles:updateArticle', {
    id,
    title: `Moved ${stamp}`,
  })
  // Arguments the Publish sheet would send for this draft, so only the
  // connection's identity can refuse it.
  const publish = await wire.write('write:publish', {
    id,
    baseUpdatedAt: draft.updatedAt,
    shown: { cover: null, tags: [] },
  })
  expect(
    [save.success, publish.success],
    JSON.stringify([save.result, publish.result])
  ).toEqual([false, false])

  // Nothing went out as X or as Y on this load: the wire records no frame
  // from the first connection after, and no session on the one new one.
  const sent = wire.log.slice(from)
  expect(sent.slice(0, sent.indexOf('socket')), told(sent)).toEqual([])
  expect(
    sent.filter((s) => s.startsWith('socket')),
    told(sent)
  ).toEqual(['socket'])
  expect(sent, told(sent)).not.toContain(`authenticate ${x}`)
  expect(sent, told(sent)).not.toContain(`authenticate ${y}`)
  expect(await sameLoad(page)).toBe(true)
  // X's draft on the server is as it was; Y has nothing of it.
  const article = (await asX.query(api.articles.getArticleById, {
    id: id as never,
  })) as { title: string; published: boolean } | null
  expect(article).toMatchObject({ title: `Kept ${stamp}`, published: false })
  const yTitles = await draftTitles(await sessionOf(Y))
  expect(yTitles.filter((title) => title.includes(stamp))).toEqual([])

  // Focused or shown again, the page asks nothing more: the load is the
  // notice's button. The reader presses it and leaves; it loads onto Y.
  const before = asked
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'))
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await page.waitForTimeout(1_000)
  expect(asked).toBe(before)
  stay = false
  await main.getByRole('button', { name: 'Load the page again' }).click()
  await expect.poll(() => asked, { timeout: 15_000 }).toBeGreaterThan(before)
  await expect
    .poll(() => sameLoad(page).catch(() => true), {
      timeout: 15_000,
    })
    .toBe(false)
  await expect.poll(() => as(wire.account()), { timeout: 15_000 }).toBe(as(y))
})

test('a refresh, or a new session of the same account, under a live page: no reload and no signed-out moment', async ({
  page,
  context,
}) => {
  const wire = await watchWire(page)
  await page.goto('/signin?returnTo=%2Fpocket')
  await signInWithForm(page, X)
  await page.waitForURL((url) => url.pathname === '/pocket')
  const x = named(await storedAccount(page), 'X')
  await expect.poll(() => as(wire.account()), { timeout: 15_000 }).toBe(as(x))
  await expect(page.getByRole('main').getByText('Ready to tip')).toBeVisible()
  // Watches for any moment the page draws the balance as signed out, and
  // notes any moment the balance is not drawn at all (loading again).
  await page.evaluate(() => {
    const w = window as { __signedOutSeen?: boolean; __balanceGone?: number }
    w.__signedOutSeen = false
    w.__balanceGone = 0
    new MutationObserver(() => {
      const text = document.body.innerText
      if (text.includes('Sign in to see your balance')) w.__signedOutSeen = true
      if (!text.includes('Ready to tip')) w.__balanceGone! += 1
    }).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    })
  })
  await markPage(page)
  const from = wire.log.length

  // A refresh made by another tab: the same session, a new token.
  const stored = await page.evaluate(
    ([jwt, refresh]) => ({
      token: localStorage.getItem(jwt)!,
      refreshToken: localStorage.getItem(refresh)!,
    }),
    [tokenKey(), refreshKey()] as const
  )
  const refreshed = (await new ConvexHttpClient(CONVEX_URL!).action(
    api.auth.signIn,
    { refreshToken: stored.refreshToken }
  )) as { tokens?: Tokens | null }
  expect(refreshed.tokens).toBeTruthy()
  expect(as(accountOf(refreshed.tokens!.token))).toBe('X')
  await storeFromAnotherPage(context, refreshed.tokens!)
  // A new session of the same account, signed in by another tab.
  await page.waitForTimeout(1_000)
  const replacement = await sessionOf(X)
  await storeFromAnotherPage(context, replacement)
  // The connection takes the new session, on the same connection.
  await expect
    .poll(() => wire.subject(), { timeout: 15_000 })
    .toBe(subjectOf(replacement.token))
  await page.waitForTimeout(2_000)

  expect(await sameLoad(page)).toBe(true)
  expect(
    await page.evaluate(
      () => (window as { __signedOutSeen?: boolean }).__signedOutSeen
    )
  ).toBe(false)
  const sent = wire.log.slice(from)
  expect(sent, told(sent)).not.toContain('authenticate none')
  expect(as(wire.account())).toBe(as(x))
  await expect(page.getByRole('main').getByText('Ready to tip')).toBeVisible()
  test.info().annotations.push({
    type: 'changes drawn without the balance label',
    description: String(
      await page.evaluate(
        () => (window as { __balanceGone?: number }).__balanceGone
      )
    ),
  })
  expect(sent, told(sent)).not.toContain('socket')
  expect(wire.subject()).toBe(subjectOf(replacement.token))
})

test('asking for a reset code while signed in keeps the session, and a refused code changes nothing', async ({
  page,
}) => {
  const Y = await newAccount()
  const wire = await watchWire(page)
  await page.goto('/signin?returnTo=%2Fpocket')
  await signInWithForm(page, X)
  await page.waitForURL((url) => url.pathname === '/pocket')
  const x = named(await storedAccount(page), 'X')

  await page.goto('/signin/reset')
  await expect.poll(() => as(wire.account()), { timeout: 15_000 }).toBe(as(x))
  await markPage(page)
  await page.getByLabel('Email', { exact: true }).fill(Y.email)
  const from = wire.log.length
  await page.getByRole('button', { name: 'Send a code' }).click()
  // Sent or not (a local backend sends no email), the screen says a code
  // was sent if the address has an account; nothing about the session.
  await expect(
    page
      .getByText('Check your email')
      .or(page.getByText('no code was sent', { exact: false }))
  ).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText('signed out', { exact: false })).toHaveCount(0)
  expect(wire.log.slice(from)).toContain('action auth:signIn')
  expect(wire.log.slice(from)).not.toContain('action auth:signOut')
  expect(as(await storedAccount(page))).toBe('X')
  expect(as(wire.account())).toBe(as(x))

  // A refused code: still X, on the same load.
  await page
    .getByRole('button', { name: /^(Enter it|Enter your code)$/ })
    .click()
  await page.getByLabel('Email', { exact: true }).fill(Y.email)
  await page.getByLabel('Code from the email').fill('00000000')
  await page.getByLabel('New password').fill('a new passphrase for this run')
  const check = wire.log.length
  await page.getByRole('button', { name: 'Change password' }).click()
  await expect(page.getByText('That code didn’t work.')).toBeVisible()
  expect(wire.log.slice(check)).not.toContain('action auth:signOut')
  expect(as(await storedAccount(page))).toBe('X')
  expect(as(wire.account())).toBe(as(x))
  expect(await sameLoad(page)).toBe(true)
})

test('a draft creation held back off the network under X never reaches the server once the browser moves to Y; Y never sees its words, and X is offered them again', async ({
  page,
  context,
}) => {
  test.setTimeout(120_000)
  const X = await newAccount()
  const Y = await newAccount()
  const wire = await watchWire(page)
  await page.goto('/signin?returnTo=%2Fwrite%2Fnew')
  await signInWithForm(page, X)
  await page.waitForURL(
    (url) =>
      /^\/write\/[^/]+$/.test(url.pathname) && !url.pathname.endsWith('/new')
  )
  const x = named(await storedAccount(page), 'X')
  await expect.poll(() => as(wire.account()), { timeout: 15_000 }).toBe(as(x))
  // The editor's "Leave page?", as it stands while words are unsent; the
  // reader answers Stay, so the page holds what it queued.
  await page.evaluate(() =>
    window.addEventListener('beforeunload', (event) => {
      event.preventDefault()
      event.returnValue = ''
    })
  )
  page.on('dialog', (dialog) => void dialog.dismiss())

  // Off the network, X writes a new draft: the editor's creation of it in
  // the account waits in the client.
  await wire.offline(true)
  const stamp = randomBytes(4).toString('hex')
  const title = `Offline ${stamp}`
  await page.getByLabel('Title').fill(title)
  await page.getByRole('textbox', { name: 'Article' }).click()
  await page.keyboard.type('Words written as X, off the network.')
  await page.waitForTimeout(2_000)
  await expect(page.locator('.qt-write__status-text')).not.toHaveText('Saved')
  const from = wire.log.length

  // Another tab stores Y's session; the page is retired and says so.
  const ySession = await sessionOf(Y)
  const y = named(accountOf(ySession.token), 'Y')
  await storeFromAnotherPage(context, ySession)
  await expect(
    page.getByRole('main').getByText('You are signed out')
  ).toBeVisible({ timeout: 15_000 })

  // Back on the network: only a new connection comes, as nobody; nothing
  // held back is sent, as X or as Y.
  await wire.offline(false)
  await expect
    .poll(() => wire.log.slice(from).includes('socket'), { timeout: 30_000 })
    .toBe(true)
  await page.waitForTimeout(3_000)
  const sent = wire.log.slice(from)
  const fresh = sent.indexOf('socket')
  // Nothing from the first connection; on the new one, no session, and
  // nothing held back.
  expect(
    sent.slice(0, fresh).filter((s) => s !== 'socket refused'),
    told(sent)
  ).toEqual([])
  expect(
    sent.filter(
      (s) =>
        s.startsWith('action') ||
        s.startsWith('mutation') ||
        (s.startsWith('authenticate') && s !== 'authenticate none')
    ),
    told(sent)
  ).toEqual([])
  expect(
    sent.filter((s) => s === 'socket'),
    told(sent)
  ).toEqual(['socket'])
  expect(wire.account() ?? null).toBeNull()
  expect(
    (await draftTitles(await sessionOf(X))).filter((t) => t.includes(stamp))
  ).toEqual([])
  expect(
    (await draftTitles(await sessionOf(Y))).filter((t) => t.includes(stamp))
  ).toEqual([])

  // A fresh load as Y: X's words are not on Y's screen or in Y's drafts.
  const other = await context.newPage()
  const otherWire = await watchWire(other)
  await other.goto('/write')
  await expect
    .poll(() => as(otherWire.account()), { timeout: 15_000 })
    .toBe(as(y))
  await other.waitForTimeout(2_000)
  expect(await other.locator('body').innerText()).not.toContain(title)
  expect(await fieldHolds(other, title)).toBe(false)

  // X signs in again, from a fresh load once Y is signed out: X's words are
  // offered.
  // The page loads again by itself for the sign-out: a `goto` before that
  // load would be cut off by it.
  const loadedAgain = other.waitForEvent('load', { timeout: 15_000 })
  await signOutFromAnotherPage(context)
  await loadedAgain
  await other.goto('/signin?returnTo=%2Fwrite')
  await signInWithForm(other, X)
  await expect
    .poll(() => as(otherWire.account()), { timeout: 15_000 })
    .toBe(as(x))
  await other.waitForURL((url) => url.pathname === '/write')
  await expect(other.getByText(title)).toBeVisible({ timeout: 15_000 })
})

for (const next of ['Y', 'X'] as const)
  test(`X signs out in another tab while the editor holds words and its reload is refused: the page says it is signed out and keeps them; then its load, offered on the page, and signing in as ${next} land there${next === 'Y' ? ', with none of X’s words' : ', with X’s words'}`, async ({
    page,
    context,
  }) => {
    const X = await newAccount()
    const Y = await newAccount()
    const wire = await watchWire(page)
    const stamp = randomBytes(4).toString('hex')
    const title = `Mine ${stamp}`
    const reader = await editorWithWords(page, X, title)
    const x = named(await storedAccount(page), 'X')
    await expect.poll(() => as(wire.account()), { timeout: 15_000 }).toBe(as(x))
    await markPage(page)
    const from = wire.log.length

    await signOutFromAnotherPage(context)

    // The page asked to load again; the reader stayed. It says it is signed
    // out, with the words kept, and the wire records no frame from its first
    // connection after.
    await expect
      .poll(() => reader.asked, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(1)
    const main = page.getByRole('main')
    await expect(main.getByText('You are signed out')).toBeVisible()
    await expect(main.getByText('Your words are kept.')).toBeVisible()
    expect(await sameLoad(page)).toBe(true)
    const sent = wire.log.slice(from)
    expect(sent.slice(0, sent.indexOf('socket')), told(sent)).toEqual([])

    // The page offers its load, not a sign-in on this page; the reader
    // presses it and leaves when asked, then signs in on the new load.
    await expect(
      main.getByRole('button', { name: 'Sign in', exact: true })
    ).toHaveCount(0)
    reader.stay = false
    await main.getByRole('button', { name: 'Load the page again' }).click()
    await expect
      .poll(() => sameLoad(page).catch(() => true), { timeout: 15_000 })
      .toBe(false)
    await page
      .getByRole('main')
      .getByRole('button', { name: 'Sign in', exact: true })
      .click()
    const who = next === 'Y' ? Y : X
    await signInWithShownForm(page, who)
    const expected =
      next === 'Y' ? named(accountOf((await sessionOf(Y)).token), 'Y') : x
    await expect
      .poll(() => as(wire.account()), { timeout: 15_000 })
      .toBe(as(expected))
    await page.waitForURL((url) => url.pathname.startsWith('/write'))
    if (next === 'Y') {
      await page.waitForTimeout(2_000)
      expect(await page.locator('body').innerText()).not.toContain(title)
      expect(await fieldHolds(page, title)).toBe(false)
    } else {
      await expect
        .poll(() => fieldHolds(page, title), { timeout: 15_000 })
        .toBe(true)
      await expect(
        page.getByRole('textbox', { name: 'Article' })
      ).toContainText('Words of this draft.')
    }
  })

test('a page holding no words: a sign-out in another tab loads it again once, and never again', async ({
  page,
  context,
}) => {
  let loads = 0
  page.on('load', () => (loads += 1))
  const wire = await watchWire(page)
  await page.goto('/signin?returnTo=%2Fpocket')
  await signInWithForm(page, X)
  await page.waitForURL((url) => url.pathname === '/pocket')
  const x = named(await storedAccount(page), 'X')
  await expect.poll(() => as(wire.account()), { timeout: 15_000 }).toBe(as(x))
  const before = loads

  await signOutFromAnotherPage(context)

  await expect.poll(() => loads, { timeout: 15_000 }).toBe(before + 1)
  await page.waitForTimeout(5_000)
  expect(loads).toBe(before + 1)
  expect(await storedAccount(page)).toBeNull()
  expect(wire.account() ?? null).toBeNull()
})

test('a refresh under way when another tab signs out, answered once the page has retired and the reader chose to stay: this browser stores no session again, and the page loads afterwards signed out', async ({
  page,
  context,
}) => {
  let loads = 0
  page.on('load', () => (loads += 1))
  const wire = await watchWire(page)
  // On a page that starts with a stored token, the client fetches a fresh
  // one once the server confirms it: the auth library's refresh, over HTTP,
  // inside its refresh lock. The first is held until the test lets it go;
  // any later one is counted.
  let reached!: () => void
  let release!: () => void
  const held = new Promise<void>((done) => (reached = done))
  const free = new Promise<void>((done) => (release = done))
  let refreshes = 0
  const action = new URL('/api/action', CONVEX_URL).href
  await page.route(
    (url) => url.href === action,
    async (route) => {
      const body = route.request().postData() ?? ''
      if (
        body.includes('"path":"auth:signIn"') &&
        body.includes('"refreshToken"')
      ) {
        refreshes += 1
        if (refreshes === 1) {
          reached()
          await free
        }
      }
      await route.continue()
    }
  )
  // While it refreshes, the auth library asks before the page is left. The
  // reader stays: the page asked for its load, and is still running.
  let asked = 0
  page.on('dialog', (dialog) => {
    if (dialog.type() === 'beforeunload') asked += 1
    void dialog.dismiss()
  })
  await page.goto('/signin?returnTo=%2Fpocket')
  await signInWithForm(page, X)
  await page.waitForURL((url) => url.pathname === '/pocket')
  const x = named(await storedAccount(page), 'X')
  // The page of the sign-in keeps its token. A load of it starts with that
  // token stored, and refreshes.
  expect(refreshes).toBe(0)
  await page.reload()
  await expect.poll(() => as(wire.account()), { timeout: 15_000 }).toBe(as(x))
  await held
  // Another page of this browser notes every session stored from now on.
  const other = await context.newPage()
  await other.goto('/robots.txt')
  await other.evaluate((key) => {
    const seen: string[] = []
    ;(window as { __stored?: string[] }).__stored = seen
    window.addEventListener('storage', (event) => {
      if (event.key === key && event.newValue !== null) seen.push('session')
    })
  }, tokenKey())
  const before = loads
  const mark = wire.log.length

  await signOutFromAnotherPage(context)
  // The page has retired: it asks to be left for its load only once it is.
  await expect.poll(() => asked, { timeout: 15_000 }).toBe(1)
  release()
  // The library stores a refresh's answer inside its refresh lock: once
  // the page holds that lock, the answer is in.
  const storedOnceAnswered = await page.evaluate(
    (key) =>
      navigator.locks.request('__convexAuthRefreshToken', () =>
        localStorage.getItem(key)
      ),
    tokenKey()
  )
  expect(accountOf(storedOnceAnswered)).toBeNull()
  expect(
    await other.evaluate(() => (window as { __stored?: string[] }).__stored)
  ).toEqual([])
  expect(loads).toBe(before)

  // The reader loads the page later: it starts signed out.
  await page.reload()
  await expect.poll(() => loads, { timeout: 15_000 }).toBe(before + 1)
  await page.waitForTimeout(2_000)
  expect(loads).toBe(before + 1)
  expect(await storedAccount(page)).toBeNull()
  expect(wire.account() ?? null).toBeNull()
  const sent = wire.log.slice(mark)
  expect(
    sent.filter(
      (entry) =>
        entry.startsWith('authenticate') && entry !== 'authenticate none'
    ),
    told(sent)
  ).toEqual([])
  expect(refreshes).toBe(1)
  expect(asked).toBe(1)
  await other.close()
})

test('an editor with nothing unsaved: a sign-out in another tab loads it once, signed out, showing nothing of the draft; X signs in there and the draft opens with X’s words', async ({
  page,
  context,
}) => {
  const X = await newAccount()
  let loads = 0
  page.on('load', () => (loads += 1))
  const wire = await watchWire(page)
  const title = `Mine ${randomBytes(4).toString('hex')}`
  await page.goto('/signin?returnTo=%2Fwrite%2Fnew')
  await signInWithForm(page, X)
  await page.waitForURL(
    (url) =>
      /^\/write\/[^/]+$/.test(url.pathname) && !url.pathname.endsWith('/new')
  )
  await page.getByLabel('Title').fill(title)
  await page.getByRole('textbox', { name: 'Article' }).click()
  await page.keyboard.type('Words of this draft.')
  await expect(page.locator('.qt-write__status-text')).toHaveText('Saved', {
    timeout: 15_000,
  })
  await page.waitForURL((url) => !url.pathname.startsWith('/write/l-'))
  const address = new URL(page.url()).pathname
  const x = named(await storedAccount(page), 'X')
  await expect.poll(() => as(wire.account()), { timeout: 15_000 }).toBe(as(x))
  const before = loads

  await signOutFromAnotherPage(context)

  // One load, by itself, signed out, at the draft's address: it asks for
  // sign-in and shows nothing of the draft.
  await expect.poll(() => loads, { timeout: 15_000 }).toBe(before + 1)
  expect(new URL(page.url()).pathname).toBe(address)
  const main = page.getByRole('main')
  await expect(main.getByText('You are signed out')).toBeVisible({
    timeout: 15_000,
  })
  expect(await page.locator('body').innerText()).not.toContain(title)
  expect(await fieldHolds(page, title)).toBe(false)
  await page.waitForTimeout(2_000)
  expect(loads).toBe(before + 1)

  await main.getByRole('button', { name: 'Sign in', exact: true }).click()
  await signInWithShownForm(page, X)
  await expect.poll(() => as(wire.account()), { timeout: 15_000 }).toBe(as(x))
  await expect
    .poll(() => fieldHolds(page, title), { timeout: 15_000 })
    .toBe(true)
  await expect(page.getByRole('textbox', { name: 'Article' })).toContainText(
    'Words of this draft.'
  )

  // The desk lists it once, as X's, with its words.
  await page.goto('/write')
  await expect(page.getByText(title)).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText('Add to your account')).toHaveCount(0)
  expect(
    (await draftTitles(await sessionOf(X))).filter((t) => t === title)
  ).toEqual([title])
})

test('a copy an earlier version left under an account draft, with words written on it: on the next load it is a draft of this device, and the account draft opens with its own words', async ({
  page,
}) => {
  const X = await newAccount()
  const title = `Theirs ${randomBytes(4).toString('hex')}`
  const left = `Left ${randomBytes(4).toString('hex')}`
  await page.goto('/signin?returnTo=%2Fwrite%2Fnew')
  await signInWithForm(page, X)
  await page.waitForURL(
    (url) =>
      /^\/write\/[^/]+$/.test(url.pathname) && !url.pathname.endsWith('/new')
  )
  await page.getByLabel('Title').fill(title)
  await page.getByRole('textbox', { name: 'Article' }).click()
  await page.keyboard.type('Words of the account draft.')
  await expect(page.locator('.qt-write__status-text')).toHaveText('Saved', {
    timeout: 15_000,
  })
  await page.waitForURL((url) => !url.pathname.startsWith('/write/l-'))
  const address = new URL(page.url()).pathname
  const serverId = address.slice('/write/'.length)

  // What an earlier version stored after a signed-out visit to this
  // address, and the words written on it then.
  await page.evaluate(
    ({ serverId, left }) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('quilltip-drafts', 1)
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const tx = open.result.transaction('drafts', 'readwrite')
          tx.objectStore('drafts').put({
            localId: `s-${serverId}`,
            serverId,
            ownerId: null,
            title: left,
            doc: {
              type: 'doc',
              content: [
                {
                  type: 'paragraph',
                  content: [{ type: 'text', text: 'Words on the copy.' }],
                },
              ],
            },
            rev: 3,
            baseUpdatedAt: null,
            baseFingerprint: null,
            shareLine: null,
            savedAt: Date.now(),
            syncedRev: null,
          })
          tx.oncomplete = () => {
            open.result.close()
            resolve()
          }
          tx.onerror = () => reject(tx.error)
        }
      }),
    { serverId, left }
  )

  // The account draft opens with its own words: no copy is taken for it.
  await page.goto(address)
  await expect
    .poll(() => fieldHolds(page, title), { timeout: 15_000 })
    .toBe(true)
  await expect(page.getByRole('textbox', { name: 'Article' })).toContainText(
    'Words of the account draft.'
  )
  expect(await page.locator('body').innerText()).not.toContain(left)

  // The desk lists both: the account's draft, and the copy as a draft of
  // this device, which reaches the account only when added.
  await page.goto('/write')
  await expect(page.getByText(title)).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText(left)).toBeVisible()
  await expect(page.getByText('1 draft on this device')).toBeVisible()
  const titles = await draftTitles(await sessionOf(X))
  expect(titles.filter((t) => t === title)).toEqual([title])
  expect(titles).not.toContain(left)
})

test('a sign-out that ends on this device only, its load refused: the page reads signed out, and back on the network nothing is sent as the account', async ({
  page,
}) => {
  test.setTimeout(90_000)
  const X = await newAccount()
  const wire = await watchWire(page)
  await page.goto('/signin?returnTo=%2Fyou')
  await signInWithForm(page, X)
  await page.waitForURL((url) => url.pathname === '/you')
  const x = named(await storedAccount(page), 'X')
  await expect.poll(() => as(wire.account()), { timeout: 15_000 }).toBe(as(x))
  const signOut = page.getByRole('button', { name: 'Sign out', exact: true })
  await expect(signOut).toBeVisible({ timeout: 15_000 })
  // The reader answers Stay when the sign-out asks for its load.
  await page.evaluate(() =>
    window.addEventListener('beforeunload', (event) => {
      event.preventDefault()
      event.returnValue = ''
    })
  )
  page.on('dialog', (dialog) => void dialog.dismiss())

  // Off the network the server never answers: past its limit the sign-out
  // ends on this device, and the load it asks for is refused.
  await wire.offline(true)
  await signOut.click()
  await expect.poll(() => storedAccount(page), { timeout: 15_000 }).toBeNull()
  await page.waitForTimeout(2_000)
  expect(new URL(page.url()).pathname).toBe('/you')
  const from = wire.log.length

  // Back on the network: a new connection, as nobody; nothing as X.
  await wire.offline(false)
  await expect
    .poll(() => wire.log.slice(from).includes('socket'), { timeout: 30_000 })
    .toBe(true)
  await page.waitForTimeout(3_000)
  const sent = wire.log.slice(from)
  expect(
    sent.filter(
      (s) =>
        s.startsWith('action') ||
        s.startsWith('mutation') ||
        (s.startsWith('authenticate') && s !== 'authenticate none')
    ),
    told(sent)
  ).toEqual([])
  expect(wire.account() ?? null).toBeNull()
  await expect(page.getByText('Sign in to see your account.')).toBeVisible({
    timeout: 15_000,
  })
  expect(await storedAccount(page)).toBeNull()
})
