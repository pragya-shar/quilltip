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
import { spawnSync } from 'child_process'
import { randomBytes } from 'crypto'
import {
  expect,
  type BrowserContext,
  type Page,
  type WebSocketRoute,
} from '@playwright/test'
import { ConvexHttpClient } from 'convex/browser'

import { api } from '../convex/_generated/api'
import { AUTH_MESSAGES } from '../lib/auth/authErrors'
import { SIGNED_OUT_THIS_DEVICE } from '../shell/signOut/note'
import { SELF_CLOSE_HOLD_MS } from '../system/pressGuard'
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
  /** Waits on the wire until the current document's newest Authenticate has a
   * confirming server Transition (`endVersion.identity > baseVersion`) and any
   * initial/in-flight token refresh (`refetchToken`) has finished settling. */
  authSettled: () => Promise<void>
  /** Delivers an expired-token AuthError on the current socket once its fresh
   * token is confirmed, triggering Convex's real refresh path
   * (`forceRefreshToken: true`). */
  expireAuth: () => Promise<void>
  write: (
    udfPath: string,
    args: Record<string, unknown>
  ) => Promise<{ success: boolean; result?: unknown }>
}

type SocketState = {
  server: WebSocketRoute
  client: WebSocketRoute
  epoch: number
  account?: string | null
  subject?: string | null
  authBaseVersion?: number
  authToken?: string | null
  confirmedIdentity: number
  chunks: { id: string; total: number; parts: string[] } | null
}

function noteServerIdentity(socket: SocketState, message: string) {
  const parsed = JSON.parse(message) as {
    type?: string
    startVersion?: { identity?: number }
    endVersion?: { identity?: number }
    transitionId?: string
    partNumber?: number
    totalParts?: number
    chunk?: string
  }
  if (parsed.type === 'Transition') {
    socket.chunks = null
    if (
      typeof parsed.startVersion?.identity === 'number' &&
      typeof parsed.endVersion?.identity === 'number' &&
      parsed.endVersion.identity > parsed.startVersion.identity
    ) {
      socket.confirmedIdentity = Math.max(
        socket.confirmedIdentity,
        parsed.endVersion.identity
      )
    }
    return
  }
  if (
    parsed.type === 'TransitionChunk' &&
    typeof parsed.transitionId === 'string' &&
    typeof parsed.partNumber === 'number' &&
    typeof parsed.totalParts === 'number' &&
    typeof parsed.chunk === 'string'
  ) {
    if (
      !socket.chunks ||
      socket.chunks.id !== parsed.transitionId ||
      socket.chunks.total !== parsed.totalParts ||
      parsed.partNumber !== socket.chunks.parts.length
    ) {
      socket.chunks =
        parsed.partNumber === 0
          ? {
              id: parsed.transitionId,
              total: parsed.totalParts,
              parts: [parsed.chunk],
            }
          : null
    } else {
      socket.chunks.parts.push(parsed.chunk)
    }
    if (socket.chunks && socket.chunks.parts.length === socket.chunks.total) {
      const full = socket.chunks.parts.join('')
      socket.chunks = null
      noteServerIdentity(socket, full)
    }
    return
  }
  socket.chunks = null
}

async function watchWire(page: Page): Promise<Wire> {
  const log: string[] = []
  const received: { at: number; message: string }[] = []
  let newest: SocketState | null = null
  const answers = new Map<number, (answer: { success: boolean }) => void>()
  let requestId = 1_000_000
  let cut = false
  let current: WebSocketRoute | null = null
  const actionUrl = new URL('/api/action', CONVEX_URL!).href
  let docEpoch = 0
  let docRefreshesDone = 0
  let pendingFreshToken: string | null = null
  let pendingRefreshToken: string | null = null
  const refreshRequests = new Map<unknown, number>()
  const hasRefreshInFlight = () => {
    for (const epoch of refreshRequests.values())
      if (epoch === docEpoch) return true
    return false
  }

  // Mirrors GatedConvexClient's startsSignedOut() check at document load: a
  // page that starts with a stored token uses initialAuthTokenReuse=false and
  // immediately runs refetchToken() after its first Transition.
  await page.addInitScript((prefix: string) => {
    let held = false
    try {
      for (let i = 0; i < localStorage.length; i++) {
        if (localStorage.key(i)?.startsWith(prefix)) {
          held = true
          break
        }
      }
    } catch {
      held = true
    }
    ;(window as { __startedWithToken?: boolean }).__startedWithToken = held
  }, '__convexAuthJWT')

  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      docEpoch += 1
      docRefreshesDone = 0
      pendingFreshToken = null
      pendingRefreshToken = null
      return
    }
    if (request.method() !== 'POST' || request.url() !== actionUrl) return
    const body = request.postData() ?? ''
    if (
      body.includes('"path":"auth:signIn"') &&
      body.includes('"refreshToken"')
    ) {
      refreshRequests.set(request, docEpoch)
    }
  })

  page.on('requestfailed', (request) => {
    refreshRequests.delete(request)
  })

  page.on('response', (response) => {
    const request = response.request()
    const epoch = refreshRequests.get(request)
    if (epoch === undefined) return
    void response
      .json()
      .catch(() => null)
      .then(
        (
          json: {
            status?: string
            value?: {
              tokens?: { token?: string; refreshToken?: string } | null
            }
          } | null
        ) => {
          if (epoch !== docEpoch) return
          docRefreshesDone += 1
          const tokens =
            json?.status === 'success' ? (json.value?.tokens ?? null) : null
          pendingFreshToken = tokens?.token ?? null
          pendingRefreshToken = tokens?.refreshToken ?? null
        }
      )
      .finally(() => {
        refreshRequests.delete(request)
      })
  })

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
    const socket: SocketState = {
      server,
      client: ws,
      epoch: docEpoch,
      confirmedIdentity: 0,
      chunks: null,
    }
    newest = socket
    log.push('socket')
    ws.onMessage((message) => {
      if (typeof message === 'string') {
        const sent = JSON.parse(message) as {
          type: string
          tokenType?: string
          value?: string
          baseVersion?: number
          udfPath?: string
        }
        if (sent.type === 'Authenticate') {
          socket.account =
            sent.tokenType === 'User' ? accountOf(sent.value) : null
          socket.subject =
            sent.tokenType === 'User' ? subjectOf(sent.value) : null
          socket.authToken =
            sent.tokenType === 'User' ? (sent.value ?? null) : null
          if (typeof sent.baseVersion === 'number')
            socket.authBaseVersion = sent.baseVersion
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
      if (typeof message === 'string') noteServerIdentity(socket, message)
    })
  })

  const startedWithToken = async (): Promise<boolean | undefined> => {
    try {
      return await page.evaluate(
        () => (window as { __startedWithToken?: boolean }).__startedWithToken
      )
    } catch (error) {
      if (!/Execution context was destroyed/.test(String(error))) throw error
      return undefined
    }
  }

  const waitForAuthSettled = async (): Promise<SocketState> => {
    let settled: SocketState | null = null
    await expect
      .poll(
        async () => {
          const socket = newest
          if (!socket || socket.epoch !== docEpoch) return false
          if (!socket.account || socket.authBaseVersion === undefined)
            return false
          // The newest Authenticate must have its confirming server Transition
          // (`endVersion.identity > baseVersion`), otherwise Convex ignores
          // `AuthError` (`authUpdateAttempted: false`) while waiting for
          // confirmation of the cached or fresh token.
          if (socket.confirmedIdentity < socket.authBaseVersion + 1)
            return false
          if (hasRefreshInFlight()) return false
          const initialRefreshExpected = await startedWithToken()
          if (initialRefreshExpected === undefined) return false
          if (initialRefreshExpected && docRefreshesDone === 0) return false
          const expectedFresh = pendingFreshToken
          const expectedRefresh = pendingRefreshToken
          if (expectedFresh !== null && socket.authToken !== expectedFresh)
            return false
          if (expectedRefresh !== null) {
            const synced = await page
              .evaluate(
                async ({ key, expected }) => {
                  if (localStorage.getItem(key) !== expected) return false
                  // Wait for Convex Auth's refresh mutex to release so
                  // refetchToken() finishes leaving
                  // waitingForServerConfirmationOfCachedToken even when the
                  // fresh JWT matches the cached JWT (same second, so Convex
                  // enters notRefetching without a second Authenticate).
                  if (navigator.locks) {
                    await navigator.locks.request(
                      '__convexAuthRefreshToken',
                      () => {}
                    )
                  }
                  await new Promise<void>((resolve) => {
                    const channel = new MessageChannel()
                    channel.port1.onmessage = () => resolve()
                    channel.port2.postMessage(null)
                  })
                  return true
                },
                { key: refreshKey(), expected: expectedRefresh }
              )
              .catch(() => false)
            if (!synced) return false
            if (
              newest !== socket ||
              socket.epoch !== docEpoch ||
              hasRefreshInFlight() ||
              socket.authBaseVersion === undefined ||
              socket.confirmedIdentity < socket.authBaseVersion + 1 ||
              (pendingFreshToken !== null &&
                socket.authToken !== pendingFreshToken)
            )
              return false
          }
          if (pendingFreshToken === expectedFresh) pendingFreshToken = null
          if (pendingRefreshToken === expectedRefresh)
            pendingRefreshToken = null
          settled = socket
          return true
        },
        { timeout: 15_000 }
      )
      .toBe(true)
    return settled!
  }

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
    authSettled: async () => {
      await waitForAuthSettled()
    },
    expireAuth: async () => {
      const socket = await waitForAuthSettled()
      socket.client.send(
        JSON.stringify({
          type: 'AuthError',
          error: 'Could not verify OIDC token claim',
          baseVersion: socket.authBaseVersion ?? 0,
          authUpdateAttempted: false,
        })
      )
    },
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

// The page may be loading again when it is asked (a retired page reloads, and
// so does an article whose session has ended), so a question that a navigation
// interrupts is asked again. One load can cut off two questions in a row: the
// wait between them can still answer for the page that is leaving. Three more
// tries at most.
const acrossALoad = async <T>(page: Page, ask: () => Promise<T>) => {
  for (let loads = 1; ; loads += 1)
    try {
      return await ask()
    } catch (error) {
      if (loads > 3 || !/Execution context was destroyed/.test(String(error)))
        throw error
      await page.waitForLoadState()
    }
}

const storedAccount = async (
  page: Page
): Promise<ReturnType<typeof accountOf>> =>
  accountOf(
    await acrossALoad(page, () =>
      page.evaluate((key) => localStorage.getItem(key), tokenKey())
    )
  )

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

test('a sign-in form left open while another tab signs in as X: shows the another-account choice without naming X; Continue loads afresh as X with zero signIn calls, and the other page stays as it is', async ({
  page,
  context,
}) => {
  const Y = await newAccount()
  const a = await context.newPage()
  const wireA = await watchWire(a)
  const wireB = await watchWire(page)

  // A: the sign-in page, opened signed out, with Y typed into it. B: signs in as X.
  await a.goto('/signin')
  await expect(a.getByLabel('Email')).toBeVisible()
  await a.getByLabel('Email').fill(Y.email)
  await a.getByLabel('Password', { exact: true }).fill(Y.password)

  await page.goto('/signin?returnTo=%2Fpocket')
  await signInWithForm(page, X)
  await page.waitForURL((url) => url.pathname === '/pocket')
  named(await storedAccount(page), 'X')

  // A reacts immediately with the explicit choice without naming X or silently navigating.
  await expect(a.getByText('This browser is signed in now.')).toBeVisible({
    timeout: 15_000,
  })
  await expect(a.getByLabel('Email')).toHaveCount(0)
  await expect(
    a.getByRole('button', { name: 'Sign out first', exact: true })
  ).toBeVisible()

  await markPage(a)
  await markPage(page)
  let loadsA = 0
  let loadsB = 0
  a.on('load', () => (loadsA += 1))
  page.on('load', () => (loadsB += 1))
  const fromA = wireA.log.length
  const fromB = wireB.log.length

  await a
    .getByRole('button', {
      name: 'Continue with the signed-in account',
      exact: true,
    })
    .click()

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

test('a refresh under way when another tab signs X out and signs B in, answered "no session" once the page has retired: B stays stored and alive in both tabs', async ({
  page,
  context,
}) => {
  const B = await newAccount()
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
  let asked = 0
  page.on('dialog', (dialog) => {
    if (dialog.type() === 'beforeunload') asked += 1
    void dialog.dismiss()
  })
  await page.goto('/signin?returnTo=%2Fpocket')
  await signInWithForm(page, X)
  await page.waitForURL((url) => url.pathname === '/pocket')
  const x = named(await storedAccount(page), 'X')
  await page.reload()
  await held

  // Another tab signs X out (ending X's session on the server) and signs B in.
  await signOutFromAnotherPage(context)
  await expect.poll(() => asked, { timeout: 15_000 }).toBe(1)
  const other = await context.newPage()
  await other.goto('/signin?returnTo=%2Fpocket')
  await signInWithForm(other, B)
  await other.waitForURL((url) => url.pathname === '/pocket', {
    timeout: 20_000,
  })
  const pairBefore = await other.evaluate(
    ({ jwtKey, refKey }) => [
      localStorage.getItem(jwtKey),
      localStorage.getItem(refKey),
    ],
    { jwtKey: tokenKey(), refKey: refreshKey() }
  )
  const idB = accountOf(pairBefore[0])
  expect(idB).toBeTruthy()
  expect(idB).not.toBe(x)

  // Release X's held refresh: the server answers "no session" ({ tokens: null }),
  // and Convex Auth calls removeItem on both keys inside its refresh lock.
  release()
  const pairAfter = await page.evaluate(
    ({ jwtKey, refKey }) =>
      navigator.locks.request('__convexAuthRefreshToken', () => [
        localStorage.getItem(jwtKey),
        localStorage.getItem(refKey),
      ]),
    { jwtKey: tokenKey(), refKey: refreshKey() }
  )
  expect(pairAfter).toEqual(pairBefore)

  await page.reload()
  expect(await storedAccount(page)).toBe(idB)
  expect(await storedAccount(other)).toBe(idB)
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
  await expect(page.getByText('1 draft on this device')).toBeVisible()
  // The notice names the copy, and nothing else, beside its button.
  const waiting = page.locator('.qt-write-desk__choose')
  await expect(waiting.getByRole('listitem')).toHaveCount(1)
  await expect(waiting).toContainText(left)
  // The copy was written last: it is the draft to go on with, and says
  // where it stands.
  await expect(
    page.getByRole('article', { name: left }).getByRole('link')
  ).toContainText('Written signed out')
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

/** Publishes one real article on the local backend and returns its path.
 * With `more` paragraphs after the first it is long enough to scroll. */
async function publishArticle(
  account: {
    email: string
    password: string
  },
  more = 0
): Promise<string> {
  const tokens = await sessionOf(account)
  const client = new ConvexHttpClient(CONVEX_URL!)
  client.setAuth(tokens.token)
  const user = (await client.query(api.users.getCurrentUser, {})) as {
    _id: string
    username: string
  }
  const saved = (await client.mutation(api.write.saveDraft, {
    title: 'A quiet chapter',
    content: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'First sentence of the chapter.' }],
        },
        ...Array.from({ length: more }, (_, at) => ({
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: `Paragraph ${at + 2} goes on for a while. It has a second sentence, so that the page has something to keep a place in.`,
            },
          ],
        })),
      ],
    },
    forAccount: user._id,
  })) as { id: string; updatedAt: number }
  const published = (await client.mutation(api.write.publish, {
    id: saved.id as never,
    baseUpdatedAt: saved.updatedAt,
    shown: { cover: null, tags: [] },
    forAccount: user._id,
  })) as { slug: string }
  return `/${user.username}/${published.slug}`
}

/** The articles this browser keeps a reading place in, by address. */
const placesHere = (page: Page): Promise<string[]> =>
  acrossALoad(page, () =>
    page.evaluate(() =>
      (
        JSON.parse(
          localStorage.getItem('quilltip:reading-position:v2') ?? '[]'
        ) as { href: string }[]
      ).map((place) => place.href)
    )
  )

/** The articles this browser tells the server it opened, by id. */
const openedHere = async (context: BrowserContext): Promise<string[]> =>
  (await context.cookies())
    .filter((cookie) => cookie.name === 'qt_opened')
    .flatMap((cookie) => decodeURIComponent(cookie.value).split(','))
    .filter(Boolean)

/** Reads down the article at `path` until this browser keeps the place. */
async function readDown(page: Page, path: string) {
  await expect(
    page
      .getByRole('region', { name: 'Article text' })
      .getByText('First sentence of the chapter.')
  ).toBeVisible({ timeout: 15_000 })
  await expect
    .poll(
      async () => {
        await page.evaluate(() => window.scrollBy(0, 160))
        await page.waitForTimeout(250)
        return placesHere(page)
      },
      { timeout: 15_000 }
    )
    .toContain(path)
}

/** Lets this page's sign-out reach the server and keeps the answer back
 * until `answer()`. `asked` resolves once the server has been asked. With
 * `unsent` the sign-out does not leave the page before `answer()`. */
async function holdSignOutAnswer(page: Page, { unsent = false } = {}) {
  let reached!: () => void
  let answer!: () => void
  const asked = new Promise<void>((done) => (reached = done))
  const free = new Promise<void>((done) => (answer = done))
  await page.routeWebSocket(/\/api\/[^/]+\/sync/, (ws) => {
    const server = ws.connectToServer()
    const held = new Set<number>()
    ws.onMessage((message) => {
      if (
        typeof message === 'string' &&
        message.includes('"udfPath":"auth:signOut"')
      ) {
        held.add((JSON.parse(message) as { requestId: number }).requestId)
        reached()
        if (unsent) return void free.then(() => server.send(message))
      }
      server.send(message)
    })
    server.onMessage((message) => {
      if (
        typeof message === 'string' &&
        message.includes('"ActionResponse"') &&
        held.has((JSON.parse(message) as { requestId: number }).requestId)
      )
        return void free.then(() => ws.send(message))
      ws.send(message)
    })
  })
  return { asked, answer }
}

// Reading places belong to this browser, not to an account. The page that
// signs out is loaded again for the account that signs in meanwhile. While
// its sign-out has no answer the browser asks first ("Leave page?"): a reader
// who leaves gets the new load, and with "Stay" the sign-out runs on to its
// end.
for (const stays of [false, true])
  test(`X signs out and the server answers late; Y signs in and reads meanwhile${stays ? ', and X’s page stays' : ''}: Y never gets X’s reading place and keeps their own`, async ({
    page,
    context,
  }) => {
    test.setTimeout(90_000)
    const author = await newAccount()
    const Y = await newAccount()
    const [readByX, readByY] = [
      await publishArticle(author, 40),
      await publishArticle(author, 40),
    ]
    const yTokens = await sessionOf(Y)
    named(accountOf(yTokens.token), 'Y')
    const held = await holdSignOutAnswer(page)

    await page.goto(`/signin?returnTo=${encodeURIComponent(readByX)}`)
    await signInWithForm(page, X)
    await page.waitForURL((url) => url.pathname === readByX, {
      timeout: 20_000,
    })
    named(await storedAccount(page), 'X')
    await readDown(page, readByX)
    const openedByX = await openedHere(context)
    expect(openedByX).toHaveLength(1)

    await page.goto('/you')
    const signOut = page.getByRole('button', { name: 'Sign out', exact: true })
    await expect(signOut).toBeVisible({ timeout: 15_000 })
    if (stays)
      await page.evaluate(() =>
        window.addEventListener('beforeunload', (event) => {
          event.preventDefault()
          event.returnValue = ''
        })
      )
    let asked = 0
    page.on('dialog', (dialog) => {
      asked += 1
      void (stays ? dialog.dismiss() : dialog.accept())
    })
    await markPage(page)
    const other = await context.newPage()
    await other.goto('/robots.txt')
    expect(await placesHere(other)).toEqual([readByX])

    await signOut.click()
    await held.asked
    // The server has not answered: X's session is still stored here, and
    // X's reading is gone already.
    expect(as(await storedAccount(other))).toBe('X')
    expect(await placesHere(other)).toEqual([])
    expect(await openedHere(context)).toEqual([])

    // Y signs in in another tab of this browser, and reads.
    await other.evaluate(
      ([jwtKey, refresh, value]) => {
        localStorage.setItem(jwtKey, value.token)
        localStorage.setItem(refresh, value.refreshToken)
      },
      [tokenKey(), refreshKey(), yTokens] as const
    )
    await other.goto(readByY)
    await readDown(other, readByY)
    expect(await placesHere(other)).toEqual([readByY])
    const openedByY = await openedHere(context)
    expect(openedByY).toHaveLength(1)
    expect(openedByY).not.toEqual(openedByX)

    // The late answer, and well past the limit a sign-out waits for one.
    held.answer()
    await other.waitForTimeout(6_000)
    expect(await sameLoad(page)).toBe(stays)
    if (stays) expect(asked).toBeGreaterThan(0)
    expect(as(await storedAccount(other))).toBe('Y')
    expect(await placesHere(other)).toEqual([readByY])
    expect(await openedHere(context)).toEqual(openedByY)
    // And after a load, as Y's own next visit would find it.
    await other.reload()
    expect(await placesHere(other)).toEqual([readByY])
    expect(await openedHere(context)).toEqual(openedByY)
    await other.close()
  })

// A key and a wheel are actual reader input. A synthetic scroll alone
// can never show whether the article starts saving again after sign-out.
async function moveArticle(page: Page, how: 'key' | 'wheel' | 'fresh') {
  const start = await page.evaluate(() => scrollY)
  const engine = page.context().browser()?.browserType().name()
  // Playwright has no wheel for a phone in WebKit. A second key moves it there.
  if (how === 'wheel' && engine !== 'webkit') {
    await page.mouse.move(140, 230)
    await page.mouse.wheel(0, start > 500 ? -440 : 440)
  } else {
    const key = how === 'key' ? 'End' : start > 1500 ? 'PageUp' : 'PageDown'
    await page.keyboard.press(key, { delay: 100 })
  }
  await expect.poll(() => page.evaluate(() => scrollY)).not.toBe(start)
}

async function noReadingHistory(page: Page, context: BrowserContext) {
  expect(await placesHere(page)).toEqual([])
  expect(await openedHere(context)).toEqual([])
  expect(
    (await context.cookies()).filter((c) => c.name === 'qt_finished' && c.value)
  ).toEqual([])
  expect(
    await page.evaluate(() =>
      JSON.parse(localStorage.getItem('quilltip:reading-progress:v1') ?? '[]')
    )
  ).toEqual([])
}

// The reading place is gone at the press. An article that is still open in
// another tab may have a save on its way at that moment, and its page can move
// by itself, or load again for the sign-out, after it.
test('X signs out while an article is open in another tab: that tab puts no reading place back, before the server answers or after', async ({
  page,
  context,
}) => {
  test.setTimeout(90_000)
  const readByX = await publishArticle(await newAccount(), 40)
  await page.goto(`/signin?returnTo=${encodeURIComponent(readByX)}`)
  await signInWithForm(page, X)
  await page.waitForURL((url) => url.pathname === readByX, {
    timeout: 20_000,
  })
  await readDown(page, readByX)
  expect(await openedHere(context)).toHaveLength(1)
  await markPage(page)

  const other = await context.newPage()
  // The article asks the server itself: once the session has ended there, it
  // loads again at once, and a key or a wheel is then a new reader's own. So
  // the sign-out itself waits. It gives up after 4 seconds
  // (SIGN_OUT_SERVER_LIMIT_MS): the moves below take about 2.
  const held = await holdSignOutAnswer(other, { unsent: true })
  await other.goto('/you')
  const signOut = other.getByRole('button', { name: 'Sign out', exact: true })
  await expect(signOut).toBeVisible({ timeout: 15_000 })
  const move = () =>
    acrossALoad(page, () =>
      page.evaluate(() => {
        if ((window as { __sameLoad?: boolean }).__sameLoad)
          window.scrollBy(0, 160)
      })
    )
  const nothingKept = async () => {
    // Longer than the article waits before it saves a place.
    await page.waitForTimeout(600)
    await noReadingHistory(page, context)
  }

  await move()
  await signOut.click()
  await held.asked
  expect(await storedAccount(other)).not.toBeNull()
  await nothingKept()
  await move()
  await nothingKept()
  await moveArticle(page, 'key')
  await moveArticle(page, 'wheel')
  await nothingKept()
  expect(await sameLoad(page)).toBe(true)

  held.answer()
  await expect.poll(() => storedAccount(other), { timeout: 15_000 }).toBeNull()
  // The article loads again, now for a reader who is signed out.
  await expect
    .poll(() => sameLoad(page).catch(() => true), { timeout: 15_000 })
    .toBe(false)
  await expect(page.getByRole('region', { name: 'Article text' })).toBeVisible({
    timeout: 15_000,
  })
  await nothingKept()
  await moveArticle(page, 'fresh')
  await expect.poll(() => placesHere(page)).toContain(readByX)
  expect(await openedHere(context)).toHaveLength(1)
  await other.close()
})

test('X leaves an article above the end that a link led to and signs out in another tab: Back finds no line of theirs, before the server answers or after', async ({
  page,
  context,
}) => {
  test.setTimeout(90_000)
  const readByX = await publishArticle(await newAccount(), 40)
  await page.goto(`/signin?returnTo=${encodeURIComponent(readByX)}`)
  await signInWithForm(page, X)
  await page.waitForURL((url) => url.pathname === readByX, {
    timeout: 20_000,
  })
  const article = page.getByRole('region', { name: 'Article text' })
  await expect(article).toBeVisible({ timeout: 15_000 })
  const last = await page.evaluate(
    () => [...document.querySelectorAll('#read-body [id^="s-"]')].at(-1)!.id
  )
  /** What this tab keeps of its visits to articles. */
  const visits = () =>
    acrossALoad(page, () =>
      page.evaluate(
        () =>
          JSON.parse(
            sessionStorage.getItem('quilltip:reading-visits:v1') ?? '[]'
          ) as { put?: number; place?: object; alone?: true }[]
      )
    )

  // A new visit: the link opens in a page of its own.
  await page.goto('about:blank')
  await page.goto(`${readByX}#${last}`)
  await expect
    .poll(async () => (await visits())[0]?.put, { timeout: 15_000 })
    .toBeDefined()
  await expect
    .poll(
      async () => {
        await page.keyboard.press('ArrowUp', { delay: 100 })
        await page.waitForTimeout(250)
        return (await visits())[0]
      },
      { timeout: 15_000 }
    )
    .toMatchObject({ alone: true, place: expect.anything() })
  expect(await placesHere(page)).toEqual([])
  await page.goto('/privacy')

  const other = await context.newPage()
  const held = await holdSignOutAnswer(other)
  await other.goto('/you')
  const signOut = other.getByRole('button', { name: 'Sign out', exact: true })
  await expect(signOut).toBeVisible({ timeout: 15_000 })
  await signOut.click()
  await held.asked
  expect(await storedAccount(other)).not.toBeNull()

  // The browser can bring its own scroll back. What must not come back is
  // the line that this visit kept, nor a place for the next one.
  const nothingOfTheirs = async () => {
    await expect(article).toBeVisible({ timeout: 15_000 })
    await expect
      .poll(async () => (await visits()).filter(({ place }) => place), {
        timeout: 15_000,
      })
      .toEqual([])
    await page.waitForTimeout(600)
    expect((await visits()).filter(({ place }) => place)).toEqual([])
    await noReadingHistory(page, context)
  }
  await page.goBack()
  await nothingOfTheirs()

  // The article asks the server itself: it can hear that the session has
  // ended, and load again for it, before this answer.
  held.answer()
  await expect.poll(() => storedAccount(other), { timeout: 15_000 }).toBeNull()
  // As the next load finds it. (The page's own load can cut this one off.)
  await expect(async () => {
    await page.reload()
  }).toPass({ timeout: 15_000 })
  await nothingOfTheirs()

  await other.close()
})

/** Ends the session currently held by `page` on the server (deleting both
 * the session and its refresh tokens without touching `page`'s storage),
 * then delivers an expired-token AuthError so Convex Auth runs its real
 * refresh and erases storage locally with no storage event. */
async function endSessionOnServer(page: Page, wire: Wire) {
  await wire.authSettled()
  const jwt = await page.evaluate(
    (key) => localStorage.getItem(key),
    tokenKey()
  )
  expect(jwt, 'page holds a session token before ending').toBeTruthy()
  const client = new ConvexHttpClient(CONVEX_URL!)
  client.setAuth(jwt!)
  await client.action(api.auth.signOut, {})
  await wire.expireAuth()
  await expect.poll(() => storedAccount(page), { timeout: 15_000 }).toBeNull()
}

/** Issues a real hashed reset code on the local anonymous backend for
 * `email` without requiring external mail delivery. */
function issueLocalResetCode(email: string, code: string) {
  const env = {
    ...process.env,
    CONVEX_AGENT_MODE: 'anonymous',
    CONVEX_DEPLOYMENT: 'anonymous:anonymous-agent',
  }
  let cursor: string | null = null
  let row: { accountId: string; storedId: string } | undefined
  while (!row) {
    const plan = spawnSync(
      'bunx',
      [
        'convex',
        'run',
        '--no-push',
        'auth:planEmailKeys',
        JSON.stringify({ paginationOpts: { numItems: 200, cursor } }),
      ],
      { encoding: 'utf8', env }
    )
    if (plan.status !== 0)
      throw new Error(`planEmailKeys failed: ${plan.stderr || plan.stdout}`)
    const page = JSON.parse(plan.stdout) as {
      rows: { accountId: string; storedId: string }[]
      isDone: boolean
      continueCursor: string | null
    }
    row = page.rows.find((r) => r.storedId === email)
    if (
      row ||
      page.isDone ||
      !page.continueCursor ||
      page.continueCursor === cursor
    )
      break
    cursor = page.continueCursor
  }
  if (!row) throw new Error(`no password account row for ${email}`)
  const created = spawnSync(
    'bunx',
    [
      'convex',
      'run',
      '--no-push',
      'auth:store',
      JSON.stringify({
        args: {
          type: 'createVerificationCode',
          provider: 'resend-password-reset',
          accountId: row.accountId,
          email,
          code,
          expirationTime: Date.now() + 15 * 60_000,
          allowExtraProviders: true,
        },
      }),
    ],
    { encoding: 'utf8', env }
  )
  if (created.status !== 0)
    throw new Error(
      `createVerificationCode failed: ${created.stderr || created.stdout}`
    )
}

test.describe('session ends by itself and password reset return', () => {
  test('(a) session ends by itself on an article: signing in from the sheet succeeds on the first press', async ({
    page,
  }) => {
    test.setTimeout(90_000)
    const author = await newAccount()
    const reader = await newAccount()
    const articlePath = await publishArticle(author)
    const wire = await watchWire(page)

    await page.goto(`/signin?returnTo=${encodeURIComponent(articlePath)}`)
    await signInWithForm(page, reader)
    await page.waitForURL((url) => url.pathname === articlePath, {
      timeout: 20_000,
    })
    const r = named(await storedAccount(page), 'R')
    await expect.poll(() => as(wire.account()), { timeout: 15_000 }).toBe(as(r))
    const articleText = page
      .getByRole('region', { name: 'Article text' })
      .getByText('First sentence of the chapter.')
    await expect(articleText).toBeVisible({ timeout: 15_000 })

    // Session ends on the server; real refresh answers null, clears storage,
    // and the article reloads itself once.
    await markPage(page)
    await endSessionOnServer(page, wire)
    await expect
      .poll(() => sameLoad(page).catch(() => true), { timeout: 15_000 })
      .toBe(false)
    await expect(articleText).toBeVisible({ timeout: 15_000 })

    // Tap the sentence, open the sign-in sheet via Keep, and sign in once.
    await articleText.click()
    await page
      .getByRole('button', { name: 'Keep this line', exact: true })
      .click()
    const sheet = page.getByRole('dialog', {
      name: 'Keep this line',
      exact: true,
    })
    await expect(sheet).toBeVisible({ timeout: 15_000 })
    const haveAccount = sheet.getByRole('button', {
      name: 'I have an account',
      exact: true,
    })
    if (await haveAccount.isVisible().catch(() => false)) {
      await haveAccount.click()
    }
    const from = wire.log.length
    await sheet.getByLabel('Email', { exact: true }).fill(reader.email)
    await sheet.getByLabel('Password', { exact: true }).fill(reader.password)
    await sheet.getByRole('button', { name: 'Sign in', exact: true }).click()

    await expect(sheet).toBeHidden({ timeout: 20_000 })
    await expect.poll(() => as(wire.account()), { timeout: 15_000 }).toBe(as(r))
    expect(new URL(page.url()).pathname).toBe(articlePath)
    expect(wire.log.slice(from)).toContain('action auth:signIn')
  })

  test('(b) session ends by itself on an article, then client-side to /signin: signs in on the first press', async ({
    page,
  }) => {
    test.setTimeout(90_000)
    const author = await newAccount()
    const articlePath = await publishArticle(author)
    const wire = await watchWire(page)

    // Sign in from /signin?returnTo=%2Fwrite (in-app push keeps /signin in
    // the same SPA history), then open the published article client-side.
    await page.goto('/signin?returnTo=%2Fwrite')
    await signInWithForm(page, author)
    await page.waitForURL((url) => url.pathname === '/write', {
      timeout: 20_000,
    })
    const a = named(await storedAccount(page), 'A')
    await expect.poll(() => as(wire.account()), { timeout: 15_000 }).toBe(as(a))
    const openArticle = page.locator(`a[href="${articlePath}"]`).first()
    await expect(openArticle).toBeVisible({ timeout: 15_000 })
    await openArticle.click()
    await page.waitForURL((url) => url.pathname === articlePath, {
      timeout: 20_000,
    })

    await markPage(page)
    await endSessionOnServer(page, wire)
    await expect
      .poll(() => sameLoad(page).catch(() => true), { timeout: 15_000 })
      .toBe(false)

    // Return from the article -> /write -> /signin and sign in once.
    await page.goBack()
    await page.waitForURL((url) => url.pathname === '/write', {
      timeout: 15_000,
    })
    await page.goBack()
    await page.waitForURL((url) => url.pathname === '/signin', {
      timeout: 15_000,
    })
    await expect(page.getByLabel('Email', { exact: true })).toBeVisible({
      timeout: 15_000,
    })

    const from = wire.log.length
    await signInWithForm(page, author)
    await page.waitForURL((url) => url.pathname === '/write', {
      timeout: 20_000,
    })
    await expect.poll(() => as(wire.account()), { timeout: 15_000 }).toBe(as(a))
    expect(wire.log.slice(from)).toContain('action auth:signIn')
  })

  test('(b2) session ends by itself on /pocket, then clicking Sign in to /signin: signs in on the first press', async ({
    page,
  }) => {
    test.setTimeout(90_000)
    const reader = await newAccount()
    const wire = await watchWire(page)

    await page.goto('/signin?returnTo=%2Fpocket')
    await signInWithForm(page, reader)
    await page.waitForURL((url) => url.pathname === '/pocket', {
      timeout: 20_000,
    })
    const r = named(await storedAccount(page), 'R')
    await expect.poll(() => as(wire.account()), { timeout: 15_000 }).toBe(as(r))

    await markPage(page)
    await endSessionOnServer(page, wire)
    await expect
      .poll(() => sameLoad(page).catch(() => true), { timeout: 15_000 })
      .toBe(false)

    await page.getByRole('link', { name: 'Sign in', exact: true }).click()
    await page.waitForURL((url) => url.pathname === '/signin', {
      timeout: 15_000,
    })
    await expect(page.getByLabel('Email', { exact: true })).toBeVisible({
      timeout: 15_000,
    })

    const from = wire.log.length
    await signInWithForm(page, reader)
    await page.waitForURL((url) => url.pathname === '/pocket', {
      timeout: 20_000,
    })
    await expect.poll(() => as(wire.account()), { timeout: 15_000 }).toBe(as(r))
    expect(wire.log.slice(from)).toContain('action auth:signIn')
  })

  for (const way of ['back-link', 'browser-back'] as const) {
    test(`(c) reset finished, then ${way}, then sign in: signs in on the first press and keeps reset rules`, async ({
      page,
    }) => {
      test.setTimeout(90_000)
      const reader = await newAccount()
      const earlierSession = await sessionOf(reader)
      const newPassword = `NewPass1${randomBytes(6).toString('hex')}`
      const code = String(
        10_000_000 + (randomBytes(4).readUInt32BE(0) % 90_000_000)
      )
      const wire = await watchWire(page)

      await page.goto('/signin?returnTo=%2Fyou')
      await page.getByRole('link', { name: 'Forgot your password?' }).click()
      await page.waitForURL((url) => url.pathname === '/signin/reset', {
        timeout: 15_000,
      })
      issueLocalResetCode(reader.email, code)

      await page.getByRole('button', { name: 'Enter it' }).click()
      await page.getByLabel('Email', { exact: true }).fill(reader.email)
      await page.getByLabel('Code from the email').fill(code)
      await page.getByLabel('New password').fill(newPassword)
      await page.getByRole('button', { name: 'Change password' }).click()
      await expect(
        page.getByText('Your password is changed. Sign in with it.')
      ).toBeVisible({ timeout: 20_000 })

      // Return to /signin through the back link or the browser's Back button.
      if (way === 'back-link') {
        await page.getByRole('link', { name: 'Back to sign in' }).click()
      } else {
        await page.goBack()
      }
      await page.waitForURL((url) => url.pathname === '/signin', {
        timeout: 15_000,
      })

      // Wait for Email field on the clean /signin page, then sign in once.
      await expect(page.getByLabel('Email', { exact: true })).toBeVisible({
        timeout: 15_000,
      })
      await signInWithForm(page, { email: reader.email, password: newPassword })
      await page.waitForURL((url) => url.pathname === '/you', {
        timeout: 20_000,
      })
      const r = named(await storedAccount(page), 'R')
      expect(r).toBeTruthy()
      await expect
        .poll(() => as(wire.account()), { timeout: 15_000 })
        .toBe(as(r))
      await expect(
        page.getByRole('button', { name: 'Sign out', exact: true })
      ).toBeVisible({ timeout: 15_000 })

      // Reset rules still hold: old password refused, used code refused,
      // and earlier session's refresh token is invalidated.
      const http = new ConvexHttpClient(CONVEX_URL!)
      await expect(
        http.action(api.auth.signIn, {
          provider: 'password',
          params: {
            email: reader.email,
            password: reader.password,
            flow: 'signIn',
          },
        })
      ).rejects.toThrow()
      await expect(
        http.action(api.auth.signIn, {
          provider: 'password',
          params: {
            email: reader.email,
            code,
            newPassword: `Third1${randomBytes(6).toString('hex')}`,
            flow: 'reset-verification',
          },
        })
      ).rejects.toThrow()
      const refreshed = (await http.action(api.auth.signIn, {
        refreshToken: earlierSession.refreshToken,
      })) as { tokens?: unknown }
      expect(refreshed.tokens).toBeNull()
    })
  }

  test('(d) signed in as X, reset another account B password: browser is signed out at the end', async ({
    page,
  }) => {
    test.setTimeout(90_000)
    const accX = await newAccount()
    const accB = await newAccount()
    const newPassword = `NewPassB1${randomBytes(6).toString('hex')}`
    const code = String(
      10_000_000 + (randomBytes(4).readUInt32BE(0) % 90_000_000)
    )

    await page.goto('/signin?returnTo=%2Fpocket')
    await signInWithForm(page, accX)
    await page.waitForURL((url) => url.pathname === '/pocket', {
      timeout: 20_000,
    })
    expect(await storedAccount(page)).toBeTruthy()

    await page.goto('/signin/reset')
    issueLocalResetCode(accB.email, code)
    await page.getByRole('button', { name: 'Enter it' }).click()
    await page.getByLabel('Email', { exact: true }).fill(accB.email)
    await page.getByLabel('Code from the email').fill(code)
    await page.getByLabel('New password').fill(newPassword)
    await page.getByRole('button', { name: 'Change password' }).click()
    await expect(
      page.getByText('Your password is changed. Sign in with it.')
    ).toBeVisible({ timeout: 20_000 })

    // Neither X nor B may remain stored after the reset finishes.
    await expect
      .poll(
        () =>
          page.evaluate(
            ({ jwtKey, refKey }) => [
              localStorage.getItem(jwtKey),
              localStorage.getItem(refKey),
            ],
            { jwtKey: tokenKey(), refKey: refreshKey() }
          ),
        { timeout: 10_000 }
      )
      .toEqual([null, null])

    await page.reload()
    expect(await storedAccount(page)).toBeNull()

    // B's password really changed on the server (old rejected, new accepted).
    const http = new ConvexHttpClient(CONVEX_URL!)
    await expect(
      http.action(api.auth.signIn, {
        provider: 'password',
        params: { email: accB.email, password: accB.password, flow: 'signIn' },
      })
    ).rejects.toThrow()
    const signedInNew = (await http.action(api.auth.signIn, {
      provider: 'password',
      params: { email: accB.email, password: newPassword, flow: 'signIn' },
    })) as { tokens?: { token?: string } }
    expect(accountOf(signedInNew?.tokens?.token)).toBeTruthy()
  })

  test('(e) signed in as X, X resets X own password: completes without hanging, ends X sessions, and signs out', async ({
    page,
  }) => {
    test.setTimeout(90_000)
    const accX = await newAccount()
    const newPassword = `NewPassX1${randomBytes(6).toString('hex')}`
    const code = String(
      10_000_000 + (randomBytes(4).readUInt32BE(0) % 90_000_000)
    )

    await page.goto('/signin?returnTo=%2Fpocket')
    await signInWithForm(page, accX)
    await page.waitForURL((url) => url.pathname === '/pocket', {
      timeout: 20_000,
    })
    const initialRefreshX = await page.evaluate(
      (key) => localStorage.getItem(key),
      refreshKey()
    )
    expect(initialRefreshX).toBeTruthy()
    if (!initialRefreshX) throw new Error('missing initial refresh token')

    await page.goto('/signin/reset')
    issueLocalResetCode(accX.email, code)
    await page.getByRole('button', { name: 'Enter it' }).click()
    await page.getByLabel('Email', { exact: true }).fill(accX.email)
    await page.getByLabel('Code from the email').fill(code)
    await page.getByLabel('New password').fill(newPassword)
    await page.getByRole('button', { name: 'Change password' }).click()
    await expect(
      page.getByText('Your password is changed. Sign in with it.')
    ).toBeVisible({ timeout: 20_000 })

    await expect
      .poll(
        () =>
          page.evaluate(
            ({ jwtKey, refKey }) => [
              localStorage.getItem(jwtKey),
              localStorage.getItem(refKey),
            ],
            { jwtKey: tokenKey(), refKey: refreshKey() }
          ),
        { timeout: 10_000 }
      )
      .toEqual([null, null])

    await page.reload()
    expect(await storedAccount(page)).toBeNull()

    const http = new ConvexHttpClient(CONVEX_URL!)
    const refreshedOld = (await http.action(api.auth.signIn, {
      refreshToken: initialRefreshX,
    })) as { tokens?: unknown }
    expect(refreshedOld.tokens).toBeNull()
    await expect(
      http.action(api.auth.signIn, {
        provider: 'password',
        params: { email: accX.email, password: accX.password, flow: 'signIn' },
      })
    ).rejects.toThrow()
    const signedInNew = (await http.action(api.auth.signIn, {
      provider: 'password',
      params: { email: accX.email, password: newPassword, flow: 'signIn' },
    })) as { tokens?: { token?: string } }
    expect(accountOf(signedInNew?.tokens?.token)).toBeTruthy()
  })

  // A draft's last words, typed while this browser's store waits for another
  // page, when the session is over and the writer moves to /signin inside
  // the app: /signin loads itself, and no question is asked first. The editor
  // is covered as the session ends, in the middle of the sentence: what it
  // held in that moment is what comes back, letter for letter, and a key
  // under the cover goes nowhere.
  for (const beside of ['', ', beside another draft’s unsaved words'] as const)
    test(`a draft’s last words, then to /signin inside the app while the store does not answer${beside}: kept, without a question`, async ({
      context,
      page,
    }) => {
      test.setTimeout(90_000)
      const author = await newAccount()
      // From before the first page, so that no socket of it is missed.
      const sent: string[] = []
      page.on('websocket', (socket) =>
        socket.on('framesent', ({ payload }) => sent.push(String(payload)))
      )

      await page.goto('/signin?returnTo=%2Fwrite%2Fnew')
      await signInWithForm(page, author)
      await page.waitForURL(
        (url) =>
          /^\/write\/[^/]+$/.test(url.pathname) &&
          !url.pathname.endsWith('/new'),
        { timeout: 20_000 }
      )
      const draftTitle = `Last words ${randomBytes(4).toString('hex')}`
      const body = page.getByRole('textbox', { name: 'Article' })
      await page.getByLabel('Title').fill(draftTitle)
      await body.click()
      await page.keyboard.type('First words.')
      await expect(page.locator('.qt-write__status-text')).toHaveText('Saved', {
        timeout: 15_000,
      })
      const draftUrl = new URL(page.url()).pathname

      const PLACE = 'quilltip:draft-emergency:v1'
      await expect
        .poll(() => page.evaluate((key) => localStorage.getItem(key), PLACE))
        .toBeNull()
      if (beside)
        await page.evaluate(async (key) => {
          const rows = await new Promise<Record<string, unknown>[]>((done) => {
            const open = indexedDB.open('quilltip-drafts')
            open.onsuccess = () => {
              const all = open.result
                .transaction('drafts')
                .objectStore('drafts')
                .getAll()
              all.onsuccess = () => {
                open.result.close()
                done(all.result as Record<string, unknown>[])
              }
            }
          })
          localStorage.setItem(
            key,
            JSON.stringify({
              ...rows[0]!,
              localId: 'l-00000000-0000-4000-8000-000000000001',
              serverId: null,
              syncedRev: null,
              rev: 1,
              title: 'Another draft',
            })
          )
        }, PLACE)

      // Another page of this browser holds the store until it is told.
      const holder = await context.newPage()
      await holder.goto('/robots.txt')
      await holder.evaluate(
        () =>
          new Promise<void>((held) => {
            const open = indexedDB.open('quilltip-drafts')
            open.onsuccess = () => {
              const store = open.result
                .transaction('drafts', 'readwrite')
                .objectStore('drafts')
              let on = true
              ;(window as unknown as { __release: () => void }).__release =
                () => (on = false)
              const hold = () => {
                if (on) store.get('none').onsuccess = hold
                else open.result.close()
              }
              store.get('none').onsuccess = () => {
                hold()
                held()
              }
            }
          })
      )

      // The writer is mid-sentence while the store does not answer when the
      // session ends on the server, types on, and moves to /signin inside the
      // app. The answer to the page's own question is held meanwhile, so the
      // cover stands until the test has looked.
      let answer = () => {}
      const released = new Promise<void>((resolve) => (answer = resolve))
      await page.route('**/api/action', async (route) => {
        const data = route.request().postData() ?? ''
        if (data.includes('"path":"auth:signIn"') && data.includes('refreshT'))
          await released
        await route.continue().catch(() => {})
      })
      await page.evaluate(() => {
        const w = window as { __atCover?: string | null; __since?: number }
        w.__atCover = null
        w.__since = 0
        const cover = document.querySelector(
          '.qt-write > .qt-write__cover-wrap > .qt-write__covered-body'
        )!
        new MutationObserver(() => {
          if (w.__atCover === null && cover.hasAttribute('inert'))
            w.__atCover = cover.querySelector('.ProseMirror')!.textContent
        }).observe(cover, { attributes: true, attributeFilter: ['inert'] })
        window.addEventListener(
          'input',
          () => {
            if (w.__atCover !== null) w.__since! += 1
          },
          true
        )
      })
      let asked = 0
      page.on('dialog', (dialog) => {
        asked += 1
        void dialog.accept()
      })
      await body.click()
      await page.keyboard.press('ControlOrMeta+End')
      await markPage(page)
      await page.keyboard.type(' Every last ')

      const jwt = await page.evaluate(
        (key) => localStorage.getItem(key),
        tokenKey()
      )
      const http = new ConvexHttpClient(CONVEX_URL!)
      http.setAuth(jwt!)
      const ended = http.action(api.auth.signOut, {})

      const atCover = () =>
        page.evaluate(() => (window as { __atCover?: string }).__atCover!)
      let typed = 'First words. Every last '
      let held: string | null = null
      const until = Date.now() + 20_000
      for (let i = 0; held === null && Date.now() < until; i++) {
        const letter = 'letter by letter, '[i % 18]!
        await page.keyboard.type(letter)
        typed += letter
        held = await atCover()
      }
      await ended
      // Every key before the cover is in it. The last one may have met it.
      expect([typed, typed.slice(0, -1)]).toContain(held)

      await page.keyboard.type(' NOWHERE')
      // The one that is drawn: a closed sheet of the editor has its own.
      await expect(
        page.getByRole('status').filter({ hasText: 'Checking your sign-in' })
      ).toBeVisible()
      // By its class: a covered field has no role.
      expect(
        await page
          .locator('.qt-write .ProseMirror')
          .evaluate((el) => el.textContent)
      ).toBe(held)
      expect(
        await page.evaluate(() => (window as { __since?: number }).__since)
      ).toBe(0)
      const storedHere = () =>
        page.evaluate((title) => {
          type Node = { text?: string; content?: Node[] }
          const text = (node: Node): string =>
            node.text ?? (node.content ?? []).map(text).join('')
          return Object.entries(localStorage).flatMap(([key, value]) => {
            if (!key.startsWith('quilltip:draft-emergency')) return []
            const record = JSON.parse(value) as { title: string; doc: Node }
            return record.title === title ? [text(record.doc)] : []
          })
        }, draftTitle)
      await expect.poll(storedHere).toEqual([held])

      await page.evaluate(
        ({ keys, to }) => {
          for (const key of keys) localStorage.removeItem(key)
          ;(
            window as unknown as {
              next: { router: { push(to: string): void } }
            }
          ).next.router.push(to)
        },
        {
          keys: [tokenKey(), refreshKey()],
          to: `/signin?returnTo=${encodeURIComponent(draftUrl)}`,
        }
      )
      answer()
      await page.waitForURL((url) => url.pathname === '/signin', {
        timeout: 15_000,
      })
      await expect
        .poll(() => sameLoad(page).catch(() => true), { timeout: 15_000 })
        .toBe(false)
      expect(asked).toBe(0)

      await holder.evaluate(() =>
        (window as unknown as { __release: () => void }).__release()
      )
      await expect(page.getByLabel('Email', { exact: true })).toBeVisible({
        timeout: 15_000,
      })
      await signInWithForm(page, author)
      await page.waitForURL((url) => url.pathname === draftUrl, {
        timeout: 20_000,
      })
      await expect(page.getByLabel('Title')).toHaveValue(draftTitle, {
        timeout: 15_000,
      })
      await expect
        .poll(() => body.evaluate((el) => el.textContent), { timeout: 15_000 })
        .toBe(held)
      expect(asked).toBe(0)
      expect(sent.join('\n')).toContain('First words.')
      expect(sent.join('\n')).not.toContain('NOWHERE')
    })

  test('(d) unsaved draft, session ends, Stay, then client-side to /signin: draft words stay while staying, /signin is not blank, and signs in on the first press', async ({
    page,
  }) => {
    test.setTimeout(90_000)
    const author = await newAccount()
    const wire = await watchWire(page)

    await page.goto('/signin?returnTo=%2Fwrite%2Fnew')
    await signInWithForm(page, author)
    await page.waitForURL(
      (url) =>
        /^\/write\/[^/]+$/.test(url.pathname) && !url.pathname.endsWith('/new'),
      { timeout: 20_000 }
    )
    const draftUrl = new URL(page.url()).pathname
    const stamp = randomBytes(4).toString('hex')
    const draftTitle = `Stay draft ${stamp}`
    const savedWords = 'Words kept in this draft.'
    const unsavedWords = ' Added right before session end.'

    await page.getByLabel('Title').fill(draftTitle)
    await page.getByRole('textbox', { name: 'Article' }).click()
    await page.keyboard.type(savedWords)
    await expect(page.locator('.qt-write__status-text')).toHaveText('Saved', {
      timeout: 15_000,
    })

    const a = named(await storedAccount(page), 'A')
    await expect.poll(() => as(wire.account()), { timeout: 15_000 }).toBe(as(a))

    // Guard the draft with beforeunload (as while latest words are unsent)
    // and press Stay when the session-end reload asks to leave.
    await page.evaluate(() => {
      const guard = (event: BeforeUnloadEvent) => {
        event.preventDefault()
        event.returnValue = ''
      }
      ;(window as unknown as { __dropStayGuard?: () => void }).__dropStayGuard =
        () => window.removeEventListener('beforeunload', guard)
      window.addEventListener('beforeunload', guard)
    })
    let asked = 0
    page.on('dialog', (dialog) => {
      if (dialog.type() !== 'beforeunload') return void dialog.dismiss()
      asked += 1
      void dialog.dismiss()
    })

    // Type additional words right before the session ends.
    await page.getByRole('textbox', { name: 'Article' }).click()
    await page.keyboard.type(unsavedWords)
    await markPage(page)

    // End the session on the server; checked() reconciles and asks to reload,
    // which the writer refuses by pressing Stay.
    await endSessionOnServer(page, wire)
    await expect.poll(() => asked, { timeout: 15_000 }).toBe(1)
    expect(await sameLoad(page)).toBe(true)
    await expect(
      page.getByRole('main').getByText('You are signed out')
    ).toBeVisible({ timeout: 15_000 })
    await expect(
      page.getByRole('main').getByText('Your words are kept.')
    ).toBeVisible()

    // While the writer stays, no second reload fires and the draft's words
    // stay preserved on this device.
    await page.waitForTimeout(1_500)
    expect(asked).toBe(1)
    expect(await sameLoad(page)).toBe(true)
    const deviceDraftText = await page.evaluate(async () => {
      const dbs = await indexedDB.databases()
      const found = dbs.find((d) => d.name && /draft/i.test(d.name))
      if (!found?.name) return ''
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(found.name!)
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
      const names = Array.from(db.objectStoreNames)
      const chunks: string[] = []
      for (const storeName of names) {
        const rows = await new Promise<unknown[]>((resolve, reject) => {
          const tx = db.transaction(storeName, 'readonly')
          const req = tx.objectStore(storeName).getAll()
          req.onsuccess = () => resolve(req.result as unknown[])
          req.onerror = () => reject(req.error)
        })
        chunks.push(JSON.stringify(rows))
      }
      db.close()
      return chunks.join('\n')
    })
    expect(deviceDraftText).toContain(draftTitle)
    expect(deviceDraftText).toContain(savedWords)
    expect(deviceDraftText).toContain(unsavedWords.trim())

    // Leave the editor client-side (the editor unmounts its own beforeunload
    // listener on leave), then go client-side to /signin?returnTo=<draft>.
    await page.evaluate(() =>
      (
        window as unknown as { __dropStayGuard?: () => void }
      ).__dropStayGuard?.()
    )
    await page.getByRole('link', { name: 'Close the editor' }).click()
    await page.waitForURL((url) => url.pathname === '/write', {
      timeout: 15_000,
    })
    expect(await sameLoad(page)).toBe(true)

    await page.evaluate(
      (to) => {
        ;(
          window as unknown as { next: { router: { push(to: string): void } } }
        ).next.router.push(to)
      },
      `/signin?returnTo=${encodeURIComponent(draftUrl)}`
    )
    await page.waitForURL((url) => url.pathname === '/signin', {
      timeout: 15_000,
    })

    // /signin must reload cleanly instead of getting stuck blank with the
    // form hidden, and must sign in on the first press.
    await expect(page.getByLabel('Email', { exact: true })).toBeVisible({
      timeout: 15_000,
    })
    expect(asked).toBe(1)

    const from = wire.log.length
    await signInWithForm(page, author)
    await page.waitForURL((url) => url.pathname === draftUrl, {
      timeout: 20_000,
    })
    await expect.poll(() => as(wire.account()), { timeout: 15_000 }).toBe(as(a))
    expect(wire.log.slice(from)).toContain('action auth:signIn')

    // Back on the draft after sign-in, every word is still there.
    await expect(page.getByLabel('Title')).toHaveValue(draftTitle, {
      timeout: 15_000,
    })
    await expect(page.getByRole('textbox', { name: 'Article' })).toContainText(
      savedWords
    )
    await expect(page.getByRole('textbox', { name: 'Article' })).toContainText(
      unsavedWords.trim()
    )
  })
})

test.describe('blocked or full browser storage', () => {
  const SIGN_IN_STORAGE_NOTE =
    'This browser cannot save your sign-in. Allowing site data for Quilltip, or another browser, may fix this.'

  type StorageMode =
    | 'reads-fail'
    | 'write-security'
    | 'write-quota'
    | 'large-write'

  function onLocalhost(path: string): string {
    const base = new URL(test.info().project.use.baseURL ?? 'http://127.0.0.1')
    base.hostname = 'localhost'
    return new URL(path, base).toString()
  }

  async function installStorageAndCredentialGuards(
    context: BrowserContext,
    initial: StorageMode
  ) {
    await context.addInitScript((mode: StorageMode) => {
      const w = window as unknown as {
        __storageMode: StorageMode | 'open'
        __credPrompts: string[]
      }
      w.__storageMode = mode
      w.__credPrompts = []

      // Count WebAuthn prompts on the prototype so WebKit wrapper GC cannot
      // lose the counter, and delete any own methods that could shadow it.
      if (navigator.credentials) {
        const proto = Object.getPrototypeOf(navigator.credentials) as Record<
          string,
          unknown
        >
        for (const method of ['get', 'create'] as const) {
          const own = Object.getOwnPropertyDescriptor(
            navigator.credentials,
            method
          )
          const base =
            (own?.value as
              | ((opts?: unknown) => Promise<unknown>)
              | undefined) ??
            (proto[method] as
              | ((opts?: unknown) => Promise<unknown>)
              | undefined)
          if (typeof base === 'function') {
            if (own?.configurable)
              delete (
                navigator.credentials as unknown as Record<string, unknown>
              )[method]
            proto[method] = function (this: unknown, opts?: unknown) {
              w.__credPrompts.push(method)
              return base.call(this, opts)
            }
          }
        }
      }

      const realLocal = window.localStorage
      const origSet = Storage.prototype.setItem
      Storage.prototype.setItem = function (key: string, value: string) {
        if (this === realLocal) {
          if (w.__storageMode === 'write-security')
            throw new DOMException(
              'The operation is insecure.',
              'SecurityError'
            )
          if (w.__storageMode === 'write-quota')
            throw new DOMException(
              'The quota has been exceeded.',
              'QuotaExceededError'
            )
          if (w.__storageMode === 'large-write' && String(value).length > 1024)
            throw new DOMException(
              'The quota has been exceeded.',
              'QuotaExceededError'
            )
        }
        return origSet.call(this, key, value)
      }
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        get() {
          if (w.__storageMode === 'reads-fail')
            throw new DOMException(
              'The operation is insecure.',
              'SecurityError'
            )
          return realLocal
        },
      })
    }, initial)
  }

  test('public routes (/terms and a published article) load cleanly when browser storage is completely blocked', async ({
    browser,
  }) => {
    const author = await newAccount()
    const articlePath = await publishArticle(author)
    const context = await browser.newContext()
    try {
      await context.addInitScript(() => {
        const blocked = () => {
          throw new DOMException('The operation is insecure.', 'SecurityError')
        }
        Object.defineProperty(window, 'localStorage', {
          configurable: true,
          get: blocked,
        })
        Object.defineProperty(window, 'sessionStorage', {
          configurable: true,
          get: blocked,
        })
      })
      const pageErrors: string[] = []
      for (const check of [
        async (p: Page) => {
          await p.goto('/terms')
          await expect(
            p.getByRole('heading', { level: 1, name: 'Terms of Service' })
          ).toBeVisible({ timeout: 15_000 })
          await expect(p.getByText("This page couldn't load")).toHaveCount(0)
        },
        async (p: Page) => {
          await p.goto(articlePath)
          await expect(
            p.getByRole('heading', { level: 1, name: 'A quiet chapter' })
          ).toBeVisible({ timeout: 15_000 })
          await expect(
            p
              .getByRole('region', { name: 'Article text' })
              .getByText('First sentence of the chapter.')
          ).toBeVisible()
          await expect(p.getByText("This page couldn't load")).toHaveCount(0)
        },
      ]) {
        const p = await context.newPage()
        p.on('pageerror', (error) => pageErrors.push(error.message))
        await check(p)
        await p.close()
      }
      expect(pageErrors).toEqual([])
    } finally {
      await context.close()
    }
  })

  for (const mode of [
    'reads-fail',
    'write-security',
    'write-quota',
    'large-write',
  ] as const) {
    test(`sign-in, sign-up, and email code refuse on ${mode} with 0 backend calls and 0 device prompts, then recover once storage works`, async ({
      browser,
    }) => {
      const context = await browser.newContext()
      try {
        await installStorageAndCredentialGuards(context, mode)
        const page = await context.newPage()
        const wire = await watchWire(page)
        const httpActions: string[] = []
        page.on('request', (req) => {
          if (
            req.url().includes('/api/action') ||
            req.url().includes('/api/mutation')
          )
            httpActions.push(req.url())
        })
        const credPrompts = () =>
          page.evaluate(
            () =>
              (window as unknown as { __credPrompts: string[] }).__credPrompts
          )

        // 1. Sign-in (/signin): password + passkey (when supported in browser).
        await page.goto(onLocalhost('/signin?returnTo=%2Fterms'))
        const email = page.getByLabel('Email', { exact: true })
        const password = page.getByLabel('Password', { exact: true })
        await expect(email).toBeVisible({ timeout: 15_000 })
        await email.fill(X.email)
        await password.fill(X.password)
        const logBeforeSignIn = wire.log.length
        const httpBeforeSignIn = httpActions.length
        await page.getByRole('button', { name: 'Sign in', exact: true }).click()
        await expect(page.getByText(SIGN_IN_STORAGE_NOTE)).toBeVisible()
        await expect(email).toHaveValue(X.email)
        await expect(password).toHaveValue(X.password)
        expect(
          wire.log
            .slice(logBeforeSignIn)
            .filter((entry) => entry.startsWith('action auth:'))
        ).toEqual([])
        expect(httpActions.slice(httpBeforeSignIn)).toEqual([])
        expect(await credPrompts()).toEqual([])

        const passkeyBtn = page.getByRole('button', {
          name: 'Sign in with a passkey',
        })
        if ((await passkeyBtn.count()) > 0) {
          await expect(passkeyBtn).not.toHaveAttribute('aria-busy', 'true', {
            timeout: 15_000,
          })
          const logBeforePasskey = wire.log.length
          const httpBeforePasskey = httpActions.length
          await passkeyBtn.click()
          await expect(page.getByText(SIGN_IN_STORAGE_NOTE)).toBeVisible()
          expect(
            wire.log
              .slice(logBeforePasskey)
              .filter((entry) => entry.startsWith('action auth:'))
          ).toEqual([])
          expect(httpActions.slice(httpBeforePasskey)).toEqual([])
          expect(await credPrompts()).toEqual([])
        }

        // 2. Sign-up (/signin?mode=create): password create.
        await page.goto(onLocalhost('/signin?mode=create&returnTo=%2Fterms'))
        const upEmail = page.getByLabel('Email', { exact: true })
        const upPassword = page.getByLabel('Password', { exact: true })
        await expect(upEmail).toBeVisible({ timeout: 15_000 })
        const candidateEmail = `blocked-${randomBytes(4).toString('hex')}@example.test`
        await upEmail.fill(candidateEmail)
        await upPassword.fill('Synthetic-pass-123')
        const logBeforeSignUp = wire.log.length
        const httpBeforeSignUp = httpActions.length
        await page
          .getByRole('button', { name: 'Create account', exact: true })
          .click()
        await expect(page.getByText(SIGN_IN_STORAGE_NOTE)).toBeVisible()
        await expect(upEmail).toHaveValue(candidateEmail)
        await expect(upPassword).toHaveValue('Synthetic-pass-123')
        expect(
          wire.log
            .slice(logBeforeSignUp)
            .filter((entry) => entry.startsWith('action auth:'))
        ).toEqual([])
        expect(httpActions.slice(httpBeforeSignUp)).toEqual([])
        expect(await credPrompts()).toEqual([])

        // 3. Email code (/signin/reset): request code & verify code.
        await page.goto(onLocalhost('/signin/reset'))
        const resetEmail = page.getByLabel('Email', { exact: true })
        await expect(resetEmail).toBeVisible({ timeout: 15_000 })
        await resetEmail.fill(X.email)
        const logBeforeResetReq = wire.log.length
        await page.getByRole('button', { name: 'Send a code' }).click()
        await expect(page.getByText(SIGN_IN_STORAGE_NOTE)).toBeVisible()
        await expect(resetEmail).toHaveValue(X.email)
        expect(
          wire.log
            .slice(logBeforeResetReq)
            .filter((entry) => entry.startsWith('action auth:'))
        ).toEqual([])

        await page.getByRole('button', { name: 'Enter it' }).click()
        const codeInput = page.getByLabel('Code from the email')
        const newPassInput = page.getByLabel('New password')
        await codeInput.fill('12345678')
        await newPassInput.fill('Synthetic-reset-99')
        const logBeforeResetVerify = wire.log.length
        await page.getByRole('button', { name: 'Change password' }).click()
        await expect(page.getByText(SIGN_IN_STORAGE_NOTE)).toBeVisible()
        await expect(codeInput).toHaveValue('12345678')
        await expect(newPassInput).toHaveValue('Synthetic-reset-99')
        expect(
          wire.log
            .slice(logBeforeResetVerify)
            .filter((entry) => entry.startsWith('action auth:'))
        ).toEqual([])
        expect(await credPrompts()).toEqual([])

        // 4. Unlock storage in-place and confirm the next press signs in
        // without reloading (all four modes, including reads-fail).
        await page.goto(onLocalhost('/signin?returnTo=%2Fterms'))
        await expect(page.getByLabel('Email', { exact: true })).toBeVisible({
          timeout: 15_000,
        })
        await page.getByLabel('Email', { exact: true }).fill(X.email)
        await page.getByLabel('Password', { exact: true }).fill(X.password)
        await page.getByRole('button', { name: 'Sign in', exact: true }).click()
        await expect(page.getByText(SIGN_IN_STORAGE_NOTE)).toBeVisible()
        await page.evaluate(() => {
          ;(window as unknown as { __storageMode: string }).__storageMode =
            'open'
        })
        await page.getByRole('button', { name: 'Sign in', exact: true }).click()
        await page.waitForURL((url) => url.pathname === '/terms', {
          timeout: 20_000,
        })
        await page.close()
      } finally {
        await context.close()
      }
    })
  }
})

test.describe('Release 72: kept press bound to its account', () => {
  async function userOf(tokens: Tokens) {
    const client = new ConvexHttpClient(CONVEX_URL!)
    client.setAuth(tokens.token)
    return (await client.query(api.users.getCurrentUser, {})) as {
      _id: string
      username: string
      name?: string
    }
  }

  async function expectRefusalCode(
    run: () => Promise<unknown>,
    expectedCode: string
  ) {
    let caught: unknown = null
    try {
      await run()
    } catch (error) {
      caught = error
    }
    expect(caught, `expected refusal ${expectedCode}`).not.toBeNull()
    const err = caught as {
      name?: unknown
      message?: unknown
      data?: { code?: unknown }
    }
    const detail =
      caught instanceof Error
        ? `${caught.name}: ${caught.message}`
        : `${String(err?.name ?? typeof caught)}: ${String(err?.message ?? caught)}`
    expect(err?.data?.code, `caught (${detail})`).toBe(expectedCode)
  }

  async function publishArticleInfo(account: {
    email: string
    password: string
  }) {
    const tokens = await sessionOf(account)
    const client = new ConvexHttpClient(CONVEX_URL!)
    client.setAuth(tokens.token)
    const user = await userOf(tokens)
    const saved = (await client.mutation(api.write.saveDraft, {
      title: 'A release seventy two article',
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: 'First clear sentence of this published article.',
              },
            ],
          },
        ],
      },
      forAccount: user._id,
    })) as { id: string; updatedAt: number }
    const published = (await client.mutation(api.write.publish, {
      id: saved.id as never,
      baseUpdatedAt: saved.updatedAt,
      shown: { cover: null, tags: [] },
      forAccount: user._id,
    })) as { slug: string }
    return {
      articleId: saved.id,
      path: `/${user.username}/${published.slug}`,
      writerId: user._id,
      writerUsername: user.username,
      writerName: user.name ?? user.username,
    }
  }

  test('old R71 page against new R72 backend: omitted forAccount refused on all five mutations with zero cross-account writes', async () => {
    const writerAcc = await newAccount()
    const article = await publishArticleInfo(writerAcc)
    const accA = await newAccount()
    const accB = await newAccount()
    const tokensA = await sessionOf(accA)
    const tokensB = await sessionOf(accB)
    const userA = await userOf(tokensA)
    const userB = await userOf(tokensB)

    const clientA = new ConvexHttpClient(CONVEX_URL!)
    clientA.setAuth(tokensA.token)
    const clientB = new ConvexHttpClient(CONVEX_URL!)
    clientB.setAuth(tokensB.token)

    // 1. highlights.createHighlight without forAccount -> WRONG_ACCOUNT
    await expectRefusalCode(
      () =>
        clientB.mutation(api.highlights.createHighlight, {
          articleId: article.articleId as never,
          text: 'First clear sentence',
          startOffset: 0,
          endOffset: 20,
          startContainerPath: '0/0',
          endContainerPath: '0/0',
        }),
      'WRONG_ACCOUNT'
    )
    expect(
      await clientB.query(api.highlights.getMyKeptLines, {
        articleId: article.articleId as never,
      })
    ).toEqual([])

    // 2. follows.set without forAccount -> WRONG_ACCOUNT
    await expectRefusalCode(
      () =>
        clientB.mutation(api.follows.set, {
          writerId: article.writerId as never,
          on: true,
        }),
      'WRONG_ACCOUNT'
    )
    expect(
      await clientB.query(api.follows.state, {
        writerId: article.writerId as never,
      })
    ).toEqual({ following: false })

    // 3. handles.keepFirstProfile without forAccount -> WRONG_ACCOUNT
    await expectRefusalCode(
      () =>
        clientB.mutation(api.handles.keepFirstProfile, {
          name: 'Should Not Stick',
          handle: `nostick_${randomBytes(3).toString('hex')}`,
        }),
      'WRONG_ACCOUNT'
    )
    expect((await userOf(tokensB)).username).toBe(userB.username)

    // 4. write.saveDraft CREATE without forAccount -> base-required
    await expectRefusalCode(
      () =>
        clientB.mutation(api.write.saveDraft, {
          title: 'R71 unguarded create',
          content: {
            type: 'doc',
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: 'Should not save.' }],
              },
            ],
          },
        }),
      'base-required'
    )
    expect(await draftTitles(tokensB)).toEqual([])

    // 5. write.saveDraft UPDATE on A's own existing draft without forAccount
    //    succeeds for A; cross-account update as B hits draft-not-found, and
    //    B's subsequent fork-create without forAccount hits base-required.
    const aDraft = (await clientA.mutation(api.write.saveDraft, {
      title: 'Alice existing draft',
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Words of Alice.' }],
          },
        ],
      },
      forAccount: userA._id,
    })) as { id: string; updatedAt: number }
    const r71Updated = (await clientA.mutation(api.write.saveDraft, {
      id: aDraft.id as never,
      baseUpdatedAt: aDraft.updatedAt,
      title: 'Alice existing draft v2',
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Words of Alice v2.' }],
          },
        ],
      },
    })) as { id: string; updatedAt: number }
    expect(r71Updated.id).toBe(aDraft.id)

    await expectRefusalCode(
      () =>
        clientB.mutation(api.write.saveDraft, {
          id: aDraft.id as never,
          baseUpdatedAt: r71Updated.updatedAt,
          title: 'Alice draft via B',
          content: {
            type: 'doc',
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: 'Should not land.' }],
              },
            ],
          },
        }),
      'draft-not-found'
    )
    await expectRefusalCode(
      () =>
        clientB.mutation(api.write.saveDraft, {
          title: 'Alice draft (copy)',
          content: {
            type: 'doc',
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: 'Should not fork into B.' }],
              },
            ],
          },
        }),
      'base-required'
    )
    expect(await draftTitles(tokensB)).toEqual([])

    // 6. write.publish without forAccount -> WRONG_ACCOUNT
    await expectRefusalCode(
      () =>
        clientA.mutation(api.write.publish, {
          id: aDraft.id as never,
          baseUpdatedAt: r71Updated.updatedAt,
          shown: { cover: null, tags: [] },
        }),
      'WRONG_ACCOUNT'
    )

    // 7. Server-side mismatch (forAccount = A while authenticated as B)
    //    refused on every one of the five mutations with WRONG_ACCOUNT.
    await expectRefusalCode(
      () =>
        clientB.mutation(api.follows.set, {
          writerId: article.writerId as never,
          on: true,
          forAccount: userA._id,
        }),
      'WRONG_ACCOUNT'
    )
    await expectRefusalCode(
      () =>
        clientB.mutation(api.highlights.createHighlight, {
          articleId: article.articleId as never,
          text: 'First clear sentence',
          startOffset: 0,
          endOffset: 20,
          startContainerPath: '0/0',
          endContainerPath: '0/0',
          forAccount: userA._id,
        }),
      'WRONG_ACCOUNT'
    )
    await expectRefusalCode(
      () =>
        clientB.mutation(api.write.saveDraft, {
          title: 'Mismatched create',
          content: {
            type: 'doc',
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: 'Nope.' }],
              },
            ],
          },
          forAccount: userA._id,
        }),
      'WRONG_ACCOUNT'
    )
    await expectRefusalCode(
      () =>
        clientB.mutation(api.handles.keepFirstProfile, {
          name: 'Alice',
          handle: `alice_${randomBytes(3).toString('hex')}`,
          forAccount: userA._id,
        }),
      'WRONG_ACCOUNT'
    )
    await expectRefusalCode(
      () =>
        clientB.mutation(api.write.publish, {
          id: aDraft.id as never,
          baseUpdatedAt: r71Updated.updatedAt,
          shown: { cover: null, tags: [] },
          forAccount: userA._id,
        }),
      'WRONG_ACCOUNT'
    )
    expect(await draftTitles(tokensB)).toEqual([])
  })

  test('leave before storage event, switch to B, then return and reload: zero cross-account follow, keep, or draft; matching A→A recovers across reload', async ({
    browser,
  }) => {
    const writerAcc = await newAccount()
    const article = await publishArticleInfo(writerAcc)
    const accA = await newAccount()
    const accB = await newAccount()
    const tokensA = await sessionOf(accA)
    const tokensB = await sessionOf(accB)
    const userA = await userOf(tokensA)
    const clientA = new ConvexHttpClient(CONVEX_URL!)
    clientA.setAuth(tokensA.token)
    const clientB = new ConvexHttpClient(CONVEX_URL!)
    clientB.setAuth(tokensB.token)

    // --- Part 1: Switch to B while Tab 1 left before any storage event ---
    const context = await browser.newContext()
    try {
      const page = await context.newPage()

      // 1a. Follow intent for A, leave page before storage event, B takes
      //     browser storage, return & reload -> dropped, B does NOT follow.
      await page.goto(`/${article.writerUsername}`)
      await expect(
        page.getByRole('button', { name: `Follow ${article.writerName}` })
      ).toBeVisible({ timeout: 15_000 })
      await page
        .getByRole('button', { name: `Follow ${article.writerName}` })
        .click()
      await expect
        .poll(() =>
          page.evaluate(() => sessionStorage.getItem('quilltip:sign-in-intent'))
        )
        .not.toBeNull()
      // Simulate A's sign-in completing & stamping A, then Tab 1 navigating
      // away before Tab 2's storage event can reach Tab 1.
      await page.evaluate((accountA) => {
        const key = 'quilltip:sign-in-intent'
        const stored = JSON.parse(sessionStorage.getItem(key)!)
        sessionStorage.setItem(
          key,
          JSON.stringify({ ...stored, signedIn: true, account: accountA })
        )
      }, userA._id)
      await page.goto('about:blank')
      await storeFromAnotherPage(context, tokensB)

      // Return & reload as B: intent is dropped, B does NOT follow writer.
      await page.goto(`/${article.writerUsername}`)
      await expect(
        page.getByRole('button', { name: `Follow ${article.writerName}` })
      ).toBeVisible({ timeout: 15_000 })
      await expect
        .poll(() =>
          page.evaluate(() => sessionStorage.getItem('quilltip:sign-in-intent'))
        )
        .toBeNull()
      expect(
        await clientB.query(api.follows.state, {
          writerId: article.writerId as never,
        })
      ).toEqual({ following: false })

      // 1b. Keep intent for A while B is signed in -> reload article ->
      //     dropped, 0 highlights in B.
      await page.evaluate(
        ([path, articleId, accountA]) => {
          sessionStorage.setItem(
            'quilltip:sign-in-intent',
            JSON.stringify({
              v: 1,
              savedAt: Date.now(),
              signedIn: true,
              account: accountA,
              intent: {
                kind: 'keep',
                path,
                articleId,
                passage: {
                  text: 'First clear sentence of this published article.',
                  startOffset: 0,
                  endOffset: 47,
                },
              },
            })
          )
        },
        [article.path, article.articleId, userA._id] as const
      )
      await page.goto(article.path)
      await expect
        .poll(() =>
          page.evaluate(() => sessionStorage.getItem('quilltip:sign-in-intent'))
        )
        .toBeNull()
      expect(
        await clientB.query(api.highlights.getMyKeptLines, {
          articleId: article.articleId as never,
        })
      ).toEqual([])

      // 1c. Draft + publish intent for A while signed out, leave before
      //     storage event, B is in localStorage, return & reload -> dropped,
      //     ZERO drafts in B, local words stay unowned ("On this device").
      // Leave the article page first so the cross-tab sign-out reload does not
      // race and abort the navigation to /write/new.
      await page.goto('about:blank')
      await signOutFromAnotherPage(context)
      await page.goto('/write/new')
      await page.getByLabel('Title').fill('Private draft belonging to A')
      await page.getByRole('textbox', { name: 'Article' }).click()
      await page.keyboard.type('Words that must never enter account B.')
      await expect(page.locator('.qt-write__status-text')).toHaveText(
        'On this device',
        { timeout: 15_000 }
      )
      const draftPath = new URL(page.url()).pathname
      const draftId = draftPath.slice('/write/'.length)
      await page.evaluate(
        ([path, id, accountA]) => {
          sessionStorage.setItem(
            'quilltip:sign-in-intent',
            JSON.stringify({
              v: 1,
              savedAt: Date.now(),
              signedIn: true,
              account: accountA,
              intent: { kind: 'publish', path, draftId: id },
            })
          )
        },
        [draftPath, draftId, userA._id] as const
      )
      await page.goto('about:blank')
      await storeFromAnotherPage(context, tokensB)

      // Record every Publish dialog opening and every `write:saveDraft` sent
      // on this page's WebSocket from before the draft page loads.
      let saveDraftCalls = 0
      await page.routeWebSocket(/\/api\/[^/]+\/sync/, (ws) => {
        const server = ws.connectToServer()
        ws.onMessage((message) => {
          if (
            typeof message === 'string' &&
            message.includes('"udfPath":"write:saveDraft"')
          ) {
            saveDraftCalls += 1
          }
          server.send(message)
        })
        server.onMessage((message) => ws.send(message))
      })
      await page.addInitScript(() => {
        const w = window as unknown as {
          __publishDialogOpenings?: number
          __seenPublishNodes?: WeakSet<Element>
        }
        w.__publishDialogOpenings = 0
        w.__seenPublishNodes = new WeakSet<Element>()
        const scan = () => {
          const seen = w.__seenPublishNodes!
          for (const el of document.querySelectorAll(
            'dialog[open], [role="dialog"]'
          )) {
            if (seen.has(el)) continue
            const label = el.getAttribute('aria-label') ?? el.textContent ?? ''
            if (/\bPublish\b/.test(label)) {
              seen.add(el)
              w.__publishDialogOpenings = (w.__publishDialogOpenings ?? 0) + 1
            }
          }
        }
        const observer = new MutationObserver(scan)
        const start = () => {
          scan()
          if (document.documentElement) {
            observer.observe(document.documentElement, {
              childList: true,
              subtree: true,
              attributes: true,
              attributeFilter: ['open', 'role', 'aria-label'],
            })
          }
        }
        if (document.readyState === 'loading') {
          document.addEventListener('DOMContentLoaded', start, { once: true })
        } else {
          start()
        }
      })

      await page.goto(draftPath)
      await expect
        .poll(() =>
          page.evaluate(() => sessionStorage.getItem('quilltip:sign-in-intent'))
        )
        .toBeNull()
      expect(await storedAccount(page)).toBe(accountOf(tokensB.token))

      const readPublishDialogs = () =>
        page.evaluate(
          () =>
            (window as unknown as { __publishDialogOpenings?: number })
              .__publishDialogOpenings ?? 0
        )
      // Fail immediately on this assertion (never on a click timeout) if a
      // mismatched publish intent opened the Publish dialog.
      expect(await readPublishDialogs()).toBe(0)

      type Kept = {
        localId?: string
        ownerId?: string | null
        serverId?: string | null
        title?: string
        doc?: unknown
      }
      /** Every draft this browser's store holds. */
      const readDrafts = () =>
        page.evaluate(
          () =>
            new Promise<Kept[]>((resolve, reject) => {
              const open = indexedDB.open('quilltip-drafts', 1)
              open.onerror = () => reject(open.error)
              open.onsuccess = () => {
                const all = open.result
                  .transaction('drafts', 'readonly')
                  .objectStore('drafts')
                  .getAll()
                all.onerror = () => reject(all.error)
                all.onsuccess = () => {
                  open.result.close()
                  resolve(all.result as Kept[])
                }
              }
            })
        )
      const guestOf = (all: Kept[]) => all.find((r) => r.localId === draftId)
      const userB = await userOf(tokensB)
      const guestBefore = guestOf(await readDrafts())
      expect(guestBefore?.ownerId).toBeNull()

      // Type one more word so IndexedDB must complete a full save cycle AFTER
      // B's auth settled and the mismatched intent was handled. The words are
      // B's then, in a version of B's own on this device; the draft that no
      // account has stays as it was. If a fault
      // opened the Publish modal mid-click, fall through to the named
      // assertions below instead of failing on a click timeout.
      const articleBox = page.getByRole('textbox', { name: 'Article' })
      await expect(articleBox).toBeVisible({ timeout: 15_000 })
      if ((await readPublishDialogs()) === 0 && saveDraftCalls === 0) {
        await articleBox.click({ timeout: 3_000 }).catch(() => {})
        if ((await readPublishDialogs()) === 0 && saveDraftCalls === 0) {
          await page.keyboard.press('ControlOrMeta+End')
          await page.keyboard.type(' Still unowned.')
        }
      }

      const ofB = (all: Kept[]) => all.filter((r) => r.ownerId === userB._id)
      let kept: Kept[] = []
      let dialogsSeen = 0
      await expect
        .poll(
          async () => {
            dialogsSeen = await readPublishDialogs()
            kept = await readDrafts()
            return (
              dialogsSeen > 0 ||
              saveDraftCalls > 0 ||
              guestOf(kept)?.ownerId !== null ||
              JSON.stringify(ofB(kept)).includes('Still unowned.')
            )
          },
          { timeout: 15_000 }
        )
        .toBe(true)

      expect(dialogsSeen).toBe(0)
      expect(saveDraftCalls).toBe(0)
      const nothingOfBSent = (all: Kept[]) => {
        expect(all).toHaveLength(2)
        expect(guestOf(all)).toEqual(guestBefore)
        const own = ofB(all)
        expect(own).toHaveLength(1)
        expect(own[0]!.serverId).toBeNull()
        expect(own[0]!.title).toBe('Private draft belonging to A')
        expect(JSON.stringify(own[0]!.doc)).toContain(
          'Words that must never enter account B. Still unowned.'
        )
      }
      nothingOfBSent(kept)
      await expect(page.locator('.qt-write__status-text')).toHaveText(
        'On this device',
        { timeout: 15_000 }
      )
      // Reload once more: reload writes nothing by itself into B.
      await page.reload()
      await expect(page.locator('.qt-write__status-text')).toHaveText(
        'On this device',
        { timeout: 15_000 }
      )
      nothingOfBSent(await readDrafts())
      expect(await readPublishDialogs()).toBe(0)
      expect(saveDraftCalls).toBe(0)
      expect(await draftTitles(tokensB)).toEqual([])
      await page.close()
    } finally {
      await context.close()
    }

    // --- Part 2: Matching A→A recovery (including after a reload) ---
    const ensureSignInMode = async (page: Page) => {
      const form = page
        .locator('form')
        .filter({ has: page.getByLabel('Email') })
      await expect(form).toBeVisible({ timeout: 15_000 })
      const haveAccount = page.getByRole('button', {
        name: 'I have an account',
        exact: true,
      })
      const signInBtn = form.getByRole('button', {
        name: 'Sign in',
        exact: true,
      })
      await expect(haveAccount.or(signInBtn)).toBeVisible({ timeout: 15_000 })
      if (await haveAccount.isVisible()) {
        await haveAccount.click()
        await expect(signInBtn).toBeVisible({ timeout: 15_000 })
      }
    }

    const submitSignInSheet = async (
      page: Page,
      account: { email: string; password: string }
    ) => {
      await ensureSignInMode(page)
      await signInWithShownForm(page, account)
    }

    const contextA = await browser.newContext()
    try {
      const page = await contextA.newPage()
      await page.goto(`/${article.writerUsername}`)
      await page
        .getByRole('button', { name: `Follow ${article.writerName}` })
        .click()
      await submitSignInSheet(page, accA)
      await expect
        .poll(
          async () =>
            (
              await clientA.query(api.follows.state, {
                writerId: article.writerId as never,
              })
            ).following,
          { timeout: 20_000 }
        )
        .toBe(true)

      // Matching A→A draft + publish resume: draft lands in A.
      const contextA2 = await browser.newContext()
      try {
        const writePage = await contextA2.newPage()
        await writePage.goto('/write/new')
        await writePage.getByLabel('Title').fill('Alice own resumed draft')
        await writePage.getByRole('textbox', { name: 'Article' }).click()
        await writePage.keyboard.type('Alice words kept for Alice.')
        await expect(writePage.locator('.qt-write__status-text')).toHaveText(
          'On this device',
          { timeout: 15_000 }
        )
        await writePage
          .getByRole('button', { name: 'Publish', exact: true })
          .click()
        // "I have an account" in the Publish sheet opens the sign-in form
        // itself. The sheet holds presses for 400 ms after the one that
        // opened it, and it must be gone before the form is used: while it
        // leaves, its button is still there to be found.
        const publishSheet = writePage.getByRole('dialog', {
          name: 'Publish',
          exact: true,
        })
        const existing = publishSheet.getByRole('button', {
          name: 'I have an account',
          exact: true,
        })
        await expect(existing).toBeVisible({ timeout: 15_000 })
        await writePage.waitForTimeout(500)
        await existing.click({ timeout: 15_000 })
        await expect(publishSheet).toBeHidden({ timeout: 15_000 })
        await signInWithShownForm(writePage, accA)
        await expect
          .poll(async () => await draftTitles(tokensA), { timeout: 20_000 })
          .toContain('Alice own resumed draft')
        await writePage.close()
      } finally {
        await contextA2.close()
      }
      await page.close()
    } finally {
      await contextA.close()
    }
  })

  test('EMAIL_IN_USE fallback binds authoritative account without createdBy; overlapping sign-ins drop kept intent', async ({
    browser,
  }) => {
    const writerAcc = await newAccount()
    const article = await publishArticleInfo(writerAcc)
    const accA = await newAccount()
    const tokensA = await sessionOf(accA)
    const clientA = new ConvexHttpClient(CONVEX_URL!)
    clientA.setAuth(tokensA.token)

    // 1. EMAIL_IN_USE fallback on create mode: submitting existing accA's
    //    email + password in Create account falls back to signIn, captures
    //    accA's authoritative subject (without createdBy), and resumes follow.
    const ctx1 = await browser.newContext()
    try {
      const page = await ctx1.newPage()
      await page.goto(`/${article.writerUsername}`)
      await page
        .getByRole('button', { name: `Follow ${article.writerName}` })
        .click()
      const form = page
        .locator('form')
        .filter({ has: page.getByLabel('Email') })
      await expect(form).toBeVisible({ timeout: 15_000 })
      const createSwitch = page.getByRole('button', {
        name: 'Create an account',
      })
      if (await createSwitch.isVisible().catch(() => false))
        await createSwitch.click()
      await form.getByLabel('Email').fill(accA.email)
      await form.getByLabel('Password', { exact: true }).fill(accA.password)
      await form
        .getByRole('button', { name: 'Create account', exact: true })
        .click()
      await expect
        .poll(
          async () =>
            (
              await clientA.query(api.follows.state, {
                writerId: article.writerId as never,
              })
            ).following,
          { timeout: 20_000 }
        )
        .toBe(true)
      await page.close()
    } finally {
      await ctx1.close()
    }

    // 2. Account switch in another tab while sign-in is held and the answer
    //    never arrives before reload: kept intent is dropped, reloaded page
    //    is B showing Follow, and B's first session stays alive with no follow.
    const accB = await newAccount()
    const tokensB = await sessionOf(accB)
    const clientB = new ConvexHttpClient(CONVEX_URL!)
    clientB.setAuth(tokensB.token)
    const ctx2 = await browser.newContext()
    let releaseSignIn!: () => void
    try {
      const page = await ctx2.newPage()
      const signInHeld = new Promise<void>((r) => (releaseSignIn = r))
      let sawSignIn = false
      await page.routeWebSocket(/\/api\/[^/]+\/sync/, (ws) => {
        const server = ws.connectToServer()
        // Keep real WebSocket FIFO order while auth:signIn is held so a later
        // Authenticate(tokensB) never overtakes Action(auth:signIn).
        let holding = false
        let closed = false
        const queued: Array<string | Buffer> = []
        ws.onClose(() => {
          closed = true
        })
        ws.onMessage((message) => {
          if (holding) {
            queued.push(message)
            return
          }
          if (
            typeof message === 'string' &&
            !sawSignIn &&
            message.includes('"type":"Action"') &&
            message.includes('"udfPath":"auth:signIn"')
          ) {
            sawSignIn = true
            holding = true
            queued.push(message)
            void signInHeld.then(() => {
              holding = false
              if (closed) {
                queued.length = 0
                return
              }
              for (const pending of queued.splice(0)) {
                try {
                  server.send(pending)
                } catch {
                  // Page already navigated and closed this socket.
                }
              }
            })
            return
          }
          server.send(message)
        })
        server.onMessage((message) => ws.send(message))
      })

      await page.goto(`/${article.writerUsername}`)
      await page
        .getByRole('button', { name: `Follow ${article.writerName}` })
        .click()
      await expect
        .poll(() =>
          page.evaluate(() => sessionStorage.getItem('quilltip:sign-in-intent'))
        )
        .not.toBeNull()

      const form = page
        .locator('form')
        .filter({ has: page.getByLabel('Email') })
      await expect(form).toBeVisible({ timeout: 15_000 })
      const haveAccount = page.getByRole('button', {
        name: 'I have an account',
        exact: true,
      })
      const signInBtn = form.getByRole('button', {
        name: 'Sign in',
        exact: true,
      })
      await expect(haveAccount.or(signInBtn)).toBeVisible({ timeout: 15_000 })
      if (await haveAccount.isVisible()) {
        await haveAccount.click()
        await expect(signInBtn).toBeVisible({ timeout: 15_000 })
      }
      await signInWithShownForm(page, accA)
      await expect.poll(() => sawSignIn, { timeout: 15_000 }).toBe(true)
      await storeFromAnotherPage(ctx2, tokensB)

      await expect
        .poll(() =>
          page.evaluate(() => sessionStorage.getItem('quilltip:sign-in-intent'))
        )
        .toBeNull()
      // Keep A's sign-in held until after reload so its late answer cannot
      // arrive before reload: reloaded page is deterministically B.
      await page.goto(`/${article.writerUsername}`)
      releaseSignIn()
      await expect(
        page.getByRole('button', { name: `Follow ${article.writerName}` })
      ).toBeVisible({ timeout: 15_000 })
      expect(await storedAccount(page)).toBe(accountOf(tokensB.token))
      expect(
        await clientB.query(api.follows.state, {
          writerId: article.writerId as never,
        })
      ).toEqual({ following: false })
      await page.close()
    } finally {
      releaseSignIn?.()
      await ctx2.close()
    }

    // 2b. Late A answer arrives BEFORE reload after Tab 2 signed in as B:
    //     B wins (latest press wins), A's dropped session ends on server,
    //     Tab 1 shows exact Follow superseded notice, and both tabs reload as B.
    const ctx2b = await browser.newContext()
    let release2b: (() => void) | null = null
    try {
      const tab1 = await ctx2b.newPage()
      const held = await holdSignInResponse(tab1)
      release2b = held.release

      await tab1.goto(`/${article.writerUsername}`)
      await tab1
        .getByRole('button', { name: `Follow ${article.writerName}` })
        .click()
      const form = tab1
        .locator('form')
        .filter({ has: tab1.getByLabel('Email') })
      await expect(form).toBeVisible({ timeout: 15_000 })
      const haveAccount = tab1.getByRole('button', {
        name: 'I have an account',
        exact: true,
      })
      const signInBtn = form.getByRole('button', {
        name: 'Sign in',
        exact: true,
      })
      await expect(haveAccount.or(signInBtn)).toBeVisible({ timeout: 15_000 })
      if (await haveAccount.isVisible()) {
        await haveAccount.click()
        await expect(signInBtn).toBeVisible({ timeout: 15_000 })
      }
      await signInWithShownForm(tab1, accA)
      await expect.poll(() => held.seen(), { timeout: 15_000 }).toBe(true)

      const tab2 = await ctx2b.newPage()
      await tab2.goto('/signin?returnTo=%2Fyou')
      await signInWithShownForm(tab2, accB)
      await tab2.waitForURL((url) => url.pathname === '/you', {
        timeout: 20_000,
      })
      const tokenB2 = await tab2.evaluate(
        (key) => localStorage.getItem(key),
        tokenKey()
      )
      expect(accountOf(tokenB2)).toBe(accountOf(tokensB.token))
      const tab2Loads = { count: 0 }
      tab2.on('load', () => (tab2Loads.count += 1))

      // Release A's late response while both tabs stay open.
      held.release()
      await expect(
        tab1.getByText(
          'This browser is signed in to another account now. The follow was not added.'
        )
      ).toBeVisible({ timeout: 15_000 })
      expect(await storedAccount(tab1)).toBe(accountOf(tokensB.token))
      expect(await storedAccount(tab2)).toBe(accountOf(tokensB.token))
      expect(tab2Loads.count).toBe(0)
      const droppedA = held.token()
      expect(droppedA).toBeTruthy()
      await expect
        .poll(() => sessionAlive(droppedA!), { timeout: 15_000 })
        .toBe(false)
      expect(await sessionAlive(tokenB2!)).toBe(true)

      await tab1.reload()
      await tab2.reload()
      await expect(
        tab1.getByRole('button', { name: `Follow ${article.writerName}` })
      ).toBeVisible({ timeout: 15_000 })
      expect(await storedAccount(tab1)).toBe(accountOf(tokensB.token))
      expect(await storedAccount(tab2)).toBe(accountOf(tokensB.token))
      expect(
        await clientB.query(api.follows.state, {
          writerId: article.writerId as never,
        })
      ).toEqual({ following: false })
      await tab2.close()
      await tab1.close()
    } finally {
      release2b?.()
      await ctx2b.close()
    }
  })

  async function sessionAlive(token: string): Promise<boolean> {
    const client = new ConvexHttpClient(CONVEX_URL!)
    client.setAuth(token)
    try {
      const user = await client.query(api.users.getCurrentUser, {})
      return user !== null
    } catch {
      return false
    }
  }

  async function holdSignInResponse(page: Page, which = 1) {
    let seenCount = 0
    let capturedToken: string | null = null
    let heldMessage: string | Buffer | null = null
    let sendToClient: ((msg: string | Buffer) => void) | null = null
    let released = false
    const signInIds = new Set<number>()

    await page.routeWebSocket(/\/api\/[^/]+\/sync/, (ws) => {
      const server = ws.connectToServer()
      ws.onMessage((message) => {
        if (typeof message === 'string') {
          try {
            const parsed = JSON.parse(message) as {
              type?: string
              udfPath?: string
              requestId?: number
            }
            if (
              parsed.type === 'Action' &&
              parsed.udfPath === 'auth:signIn' &&
              typeof parsed.requestId === 'number'
            ) {
              signInIds.add(parsed.requestId)
            }
          } catch {
            // Non-JSON frame.
          }
        }
        server.send(message)
      })
      server.onMessage((message) => {
        if (typeof message === 'string') {
          try {
            const parsed = JSON.parse(message) as {
              type?: string
              requestId?: number
              success?: boolean
              result?: { tokens?: { token?: string } }
            }
            if (
              parsed.type === 'ActionResponse' &&
              typeof parsed.requestId === 'number' &&
              signInIds.has(parsed.requestId)
            ) {
              signInIds.delete(parsed.requestId)
              seenCount += 1
              if (seenCount === which) {
                capturedToken = parsed.result?.tokens?.token ?? null
                if (!released) {
                  heldMessage = message
                  sendToClient = (m) => {
                    try {
                      ws.send(m)
                    } catch {
                      // Socket closed.
                    }
                  }
                  return
                }
              }
            }
          } catch {
            // Non-JSON frame.
          }
        }
        ws.send(message)
      })
    })

    return {
      seen: () => seenCount >= which,
      token: () => capturedToken,
      release: () => {
        released = true
        if (heldMessage !== null && sendToClient) {
          const msg = heldMessage
          heldMessage = null
          sendToClient(msg)
        }
      },
    }
  }

  test('latest press wins: two real tabs in both orders, wrong password in Tab 2 never drops Tab 1, sign-out drops earlier sign-in, and same account keeps intent once', async ({
    browser,
  }) => {
    test.setTimeout(120_000)
    const writerAcc = await newAccount()
    const article = await publishArticleInfo(writerAcc)
    const accA = await newAccount()
    const accB = await newAccount()
    const idA = accountOf((await sessionOf(accA)).token)!
    const idB = accountOf((await sessionOf(accB)).token)!

    // Part 1: Both orders (first held, second finishes -> second always wins).
    for (const [first, second, expectedId] of [
      [accA, accB, idB],
      [accB, accA, idA],
    ] as const) {
      const ctx = await browser.newContext()
      let release: (() => void) | null = null
      try {
        const tab1 = await ctx.newPage()
        const held = await holdSignInResponse(tab1)
        release = held.release

        await tab1.goto('/signin?returnTo=%2Fyou')
        await signInWithShownForm(tab1, first)
        await expect.poll(() => held.seen(), { timeout: 15_000 }).toBe(true)

        const tab2 = await ctx.newPage()
        await tab2.goto('/signin?returnTo=%2Fyou')
        await signInWithShownForm(tab2, second)
        await tab2.waitForURL((url) => url.pathname === '/you', {
          timeout: 20_000,
        })
        const winnerJwt = await tab2.evaluate(
          (key) => localStorage.getItem(key),
          tokenKey()
        )
        expect(accountOf(winnerJwt)).toBe(expectedId)
        let tab2Loads = 0
        tab2.on('load', () => (tab2Loads += 1))

        held.release()
        await expect(
          tab1.getByText('This browser is signed in to another account now.')
        ).toBeVisible({ timeout: 15_000 })
        expect(await storedAccount(tab1)).toBe(expectedId)
        expect(await storedAccount(tab2)).toBe(expectedId)
        expect(tab2Loads).toBe(0)
        const droppedJwt = held.token()!
        expect(droppedJwt).toBeTruthy()
        await expect
          .poll(() => sessionAlive(droppedJwt), { timeout: 15_000 })
          .toBe(false)
        expect(await sessionAlive(winnerJwt!)).toBe(true)

        await tab1.reload()
        await tab2.reload()
        expect(await storedAccount(tab1)).toBe(expectedId)
        expect(await storedAccount(tab2)).toBe(expectedId)
      } finally {
        release?.()
        await ctx.close()
      }
    }

    // Part 1b: Earlier press finishes FIRST, later press answers SECOND -> later press wins and Tab 1 reloads onto it.
    {
      const ctx = await browser.newContext()
      let release1: (() => void) | null = null
      let release2: (() => void) | null = null
      try {
        const tab1 = await ctx.newPage()
        const held1 = await holdSignInResponse(tab1)
        release1 = held1.release
        await tab1.goto('/signin?returnTo=%2Fyou')
        await signInWithShownForm(tab1, accA)
        await expect.poll(() => held1.seen(), { timeout: 15_000 }).toBe(true)

        const tab2 = await ctx.newPage()
        const held2 = await holdSignInResponse(tab2)
        release2 = held2.release
        await tab2.goto('/signin?returnTo=%2Fyou')
        await signInWithShownForm(tab2, accB)
        await expect.poll(() => held2.seen(), { timeout: 15_000 }).toBe(true)

        // Release earlier press A first: Tab 1 settles as A.
        held1.release()
        await tab1.waitForURL((url) => url.pathname === '/you', {
          timeout: 20_000,
        })
        expect(await storedAccount(tab1)).toBe(idA)
        const tokenA = await tab1.evaluate(
          (key) => localStorage.getItem(key),
          tokenKey()
        )
        let tab1Loads = 0
        tab1.on('load', () => (tab1Loads += 1))

        // Release later press B second: B wins, Tab 1 reloads onto B, and A's finished session is not retired on the server.
        held2.release()
        await tab2.waitForURL((url) => url.pathname === '/you', {
          timeout: 20_000,
        })
        await expect
          .poll(() => tab1Loads, { timeout: 15_000 })
          .toBeGreaterThanOrEqual(1)
        expect(await storedAccount(tab2)).toBe(idB)
        expect(await storedAccount(tab1)).toBe(idB)
        const tokenB = await tab2.evaluate(
          (key) => localStorage.getItem(key),
          tokenKey()
        )
        expect(await sessionAlive(tokenB!)).toBe(true)
        expect(await sessionAlive(tokenA!)).toBe(true)
      } finally {
        release1?.()
        release2?.()
        await ctx.close()
      }
    }

    // Part 2: Wrong password in Tab 2 never settles and never drops Tab 1's valid sign-in.
    {
      const ctx = await browser.newContext()
      let release: (() => void) | null = null
      try {
        const tab1 = await ctx.newPage()
        const held = await holdSignInResponse(tab1)
        release = held.release
        await tab1.goto('/signin?returnTo=%2Fyou')
        await signInWithShownForm(tab1, accA)
        await expect.poll(() => held.seen(), { timeout: 15_000 }).toBe(true)

        const tab2 = await ctx.newPage()
        await tab2.goto('/signin?returnTo=%2Fyou')
        await signInWithShownForm(tab2, {
          email: accB.email,
          password: 'WrongPassword999!',
        })
        await expect(tab2.getByText(AUTH_MESSAGES.wrongPassword)).toBeVisible({
          timeout: 15_000,
        })

        held.release()
        await tab1.waitForURL((url) => url.pathname === '/you', {
          timeout: 20_000,
        })
        expect(await storedAccount(tab1)).toBe(idA)
      } finally {
        release?.()
        await ctx.close()
      }
    }

    // Part 3: Sign-out press in Tab 2 drops Tab 1's earlier in-flight sign-in.
    {
      const ctx = await browser.newContext()
      let release: (() => void) | null = null
      try {
        const tab1 = await ctx.newPage()
        const held = await holdSignInResponse(tab1)
        release = held.release
        await tab1.goto('/signin?returnTo=%2Fyou')
        await signInWithShownForm(tab1, accA)
        await expect.poll(() => held.seen(), { timeout: 15_000 }).toBe(true)

        const tab2 = await ctx.newPage()
        await tab2.goto('/signin?returnTo=%2Fyou')
        await signInWithShownForm(tab2, accB)
        await tab2.waitForURL((url) => url.pathname === '/you', {
          timeout: 20_000,
        })
        await tab2
          .getByRole('button', { name: 'Sign out', exact: true })
          .click()
        await expect
          .poll(() => storedAccount(tab2), { timeout: 15_000 })
          .toBeNull()

        held.release()
        await expect(
          tab1.getByText(
            'This browser was signed out before your sign-in finished. Try again.'
          )
        ).toBeVisible({ timeout: 15_000 })
        expect(await storedAccount(tab1)).toBeNull()
        await expect
          .poll(() => sessionAlive(held.token()!), { timeout: 15_000 })
          .toBe(false)
      } finally {
        release?.()
        await ctx.close()
      }
    }

    // Part 4: Same account in both tabs preserves kept Follow intent once and ends duplicate session.
    {
      const accC = await newAccount()
      const tokensC = await sessionOf(accC)
      const clientC = new ConvexHttpClient(CONVEX_URL!)
      clientC.setAuth(tokensC.token)
      const ctx = await browser.newContext()
      let release: (() => void) | null = null
      try {
        const tab1 = await ctx.newPage()
        const held = await holdSignInResponse(tab1)
        release = held.release

        await tab1.goto(`/${article.writerUsername}`)
        await tab1
          .getByRole('button', { name: `Follow ${article.writerName}` })
          .click()
        const form = tab1
          .locator('form')
          .filter({ has: tab1.getByLabel('Email') })
        await expect(form).toBeVisible({ timeout: 15_000 })
        const haveAccount = tab1.getByRole('button', {
          name: 'I have an account',
          exact: true,
        })
        const signInBtn = form.getByRole('button', {
          name: 'Sign in',
          exact: true,
        })
        await expect(haveAccount.or(signInBtn)).toBeVisible({ timeout: 15_000 })
        if (await haveAccount.isVisible()) {
          await haveAccount.click()
          await expect(signInBtn).toBeVisible({ timeout: 15_000 })
        }
        await signInWithShownForm(tab1, accC)
        await expect.poll(() => held.seen(), { timeout: 15_000 }).toBe(true)

        const tab2 = await ctx.newPage()
        await tab2.goto('/signin?returnTo=%2Fyou')
        await signInWithShownForm(tab2, accC)
        await tab2.waitForURL((url) => url.pathname === '/you', {
          timeout: 20_000,
        })
        const keptJwt = await tab2.evaluate(
          (key) => localStorage.getItem(key),
          tokenKey()
        )

        held.release()
        await expect
          .poll(
            async () =>
              (
                await clientC.query(api.follows.state, {
                  writerId: article.writerId as never,
                })
              ).following,
            { timeout: 20_000 }
          )
          .toBe(true)
        await expect
          .poll(() => sessionAlive(held.token()!), { timeout: 15_000 })
          .toBe(false)
        expect(
          await tab2.evaluate((key) => localStorage.getItem(key), tokenKey())
        ).toBe(keptJwt)
        expect(await sessionAlive(keptJwt!)).toBe(true)
      } finally {
        release?.()
        await ctx.close()
      }
    }
  })

  test('latest press wins: open /signin Sign out first keeps email only, EMAIL_IN_USE superseded never claims account created, and sign-up superseded on Publish keeps guest draft after sign-out', async ({
    browser,
  }) => {
    test.setTimeout(120_000)
    const accA = await newAccount()
    const accB = await newAccount()
    const idB = accountOf((await sessionOf(accB)).token)!

    // Part 1: Open /signin?returnTo=%2Fyou -> Tab 2 signs in as A -> Sign out first keeps B's email, clears password, never auto-submits.
    {
      const ctx = await browser.newContext()
      try {
        const tab1 = await ctx.newPage()
        await tab1.goto('/signin?returnTo=%2Fyou')
        await tab1.getByLabel('Email').fill(accB.email)
        await tab1.getByLabel('Password', { exact: true }).fill(accB.password)

        const tab2 = await ctx.newPage()
        await tab2.goto('/signin?returnTo=%2Fpocket')
        await signInWithShownForm(tab2, accA)
        await tab2.waitForURL((url) => url.pathname === '/pocket', {
          timeout: 20_000,
        })
        const jwtA = await tab2.evaluate(
          (key) => localStorage.getItem(key),
          tokenKey()
        )

        await expect(
          tab1.getByText('This browser is signed in now.')
        ).toBeVisible({ timeout: 15_000 })
        await tab1
          .getByRole('button', { name: 'Sign out first', exact: true })
          .click()
        await expect(tab1.getByLabel('Email')).toBeVisible({ timeout: 20_000 })
        expect(new URL(tab1.url()).searchParams.get('returnTo')).toBe('/you')
        await expect(tab1.getByLabel('Email')).toHaveValue(accB.email)
        await expect(tab1.getByLabel('Password', { exact: true })).toHaveValue(
          ''
        )
        expect(await storedAccount(tab1)).toBeNull()
        await expect
          .poll(() => sessionAlive(jwtA!), { timeout: 15_000 })
          .toBe(false)

        // Manual sign-in as B succeeds cleanly afterwards.
        await tab1.getByLabel('Password', { exact: true }).fill(accB.password)
        await tab1.getByRole('button', { name: 'Sign in', exact: true }).click()
        await tab1.waitForURL((url) => url.pathname === '/you', {
          timeout: 20_000,
        })
        expect(await storedAccount(tab1)).toBe(idB)
      } finally {
        await ctx.close()
      }
    }

    // Part 1a: Typed explicitly BEFORE page scripts run (chunks held until after fill) -> Sign out first keeps email only, never password.
    {
      const ctx = await browser.newContext()
      try {
        const tab1 = await ctx.newPage()
        let releaseChunks!: () => void
        const chunksReleased = new Promise<void>((done) => {
          releaseChunks = done
        })
        let holding = true
        await tab1.route(
          /\/_next\/static\/chunks\/.*\.js($|\?)/,
          async (route) => {
            if (holding) await chunksReleased
            await route.continue()
          }
        )
        await tab1.goto('/signin?returnTo=%2Fyou', {
          waitUntil: 'commit',
        })
        await expect(tab1.getByLabel('Email')).toBeVisible({ timeout: 15_000 })
        await expect(tab1.locator('form[data-scripts-active]')).toHaveCount(0)
        await tab1.getByLabel('Email').fill(accB.email)
        await tab1.getByLabel('Password', { exact: true }).fill(accB.password)
        holding = false
        releaseChunks()
        await expect(tab1.locator('form[data-scripts-active]')).toBeVisible({
          timeout: 15_000,
        })

        const tab2 = await ctx.newPage()
        await tab2.goto('/signin?returnTo=%2Fpocket')
        await signInWithShownForm(tab2, accA)
        await tab2.waitForURL((url) => url.pathname === '/pocket', {
          timeout: 20_000,
        })

        await expect(
          tab1.getByText('This browser is signed in now.')
        ).toBeVisible({ timeout: 15_000 })
        await tab1
          .getByRole('button', { name: 'Sign out first', exact: true })
          .click()
        await expect(tab1.getByLabel('Email')).toBeVisible({ timeout: 20_000 })
        await expect(tab1.getByLabel('Email')).toHaveValue(accB.email)
        await expect(tab1.getByLabel('Password', { exact: true })).toHaveValue(
          ''
        )
        expect(await storedAccount(tab1)).toBeNull()
      } finally {
        await ctx.close()
      }
    }

    // Part 1b: Typed explicitly AFTER page scripts run -> Sign out first keeps email only, never password.
    {
      const ctx = await browser.newContext()
      try {
        const tab1 = await ctx.newPage()
        await tab1.goto('/signin?returnTo=%2Fyou')
        await expect(tab1.locator('form[data-scripts-active]')).toBeVisible({
          timeout: 15_000,
        })
        await tab1.getByLabel('Email').fill(accB.email)
        await tab1.getByLabel('Password', { exact: true }).fill(accB.password)

        const tab2 = await ctx.newPage()
        await tab2.goto('/signin?returnTo=%2Fpocket')
        await signInWithShownForm(tab2, accA)
        await tab2.waitForURL((url) => url.pathname === '/pocket', {
          timeout: 20_000,
        })

        await expect(
          tab1.getByText('This browser is signed in now.')
        ).toBeVisible({ timeout: 15_000 })
        await tab1
          .getByRole('button', { name: 'Sign out first', exact: true })
          .click()
        await expect(tab1.getByLabel('Email')).toBeVisible({ timeout: 20_000 })
        await expect(tab1.getByLabel('Email')).toHaveValue(accB.email)
        await expect(tab1.getByLabel('Password', { exact: true })).toHaveValue(
          ''
        )
        expect(await storedAccount(tab1)).toBeNull()
      } finally {
        await ctx.close()
      }
    }

    // Part 2: EMAIL_IN_USE fallback superseded never claims "Your account was created".
    {
      const ctx = await browser.newContext()
      let release: (() => void) | null = null
      try {
        const tab1 = await ctx.newPage()
        // Action #1 is signUp (throws EMAIL_IN_USE); Action #2 is signIn fallback.
        const held = await holdSignInResponse(tab1, 2)
        release = held.release
        await tab1.goto('/signin?mode=create')
        const form = tab1
          .locator('form')
          .filter({ has: tab1.getByLabel('Email') })
        await expect(form).toBeVisible({ timeout: 15_000 })
        const createBtn = form.getByRole('button', {
          name: 'Create account',
          exact: true,
        })
        const createSwitch = tab1.getByRole('button', {
          name: 'Create an account',
          exact: true,
        })
        await expect(createBtn.or(createSwitch)).toBeVisible({
          timeout: 15_000,
        })
        if (await createSwitch.isVisible()) {
          await createSwitch.click()
          await expect(createBtn).toBeVisible({ timeout: 15_000 })
        }
        await form.getByLabel('Email').fill(accA.email)
        await form.getByLabel('Password', { exact: true }).fill(accA.password)
        await form
          .getByRole('button', { name: 'Create account', exact: true })
          .click()
        await expect.poll(() => held.seen(), { timeout: 15_000 }).toBe(true)

        const tab2 = await ctx.newPage()
        await tab2.goto('/signin?returnTo=%2Fyou')
        await signInWithShownForm(tab2, accB)
        await tab2.waitForURL((url) => url.pathname === '/you', {
          timeout: 20_000,
        })

        held.release()
        await expect(
          tab1.getByText('This browser is signed in to another account now.')
        ).toBeVisible({ timeout: 15_000 })
        await expect(tab1.getByText(/Your account was created/)).toHaveCount(0)
        expect(await storedAccount(tab1)).toBe(idB)
      } finally {
        release?.()
        await ctx.close()
      }
    }

    // Part 3: Sign-up superseded by sign-out on Publish keeps guest draft on device.
    {
      const freshEmail = `newcomer-${randomBytes(6).toString('hex')}@example.test`
      const freshPass = `Aa1${randomBytes(12).toString('hex')}`
      const ctx = await browser.newContext()
      let release: (() => void) | null = null
      try {
        const tab1 = await ctx.newPage()
        const held = await holdSignInResponse(tab1)
        release = held.release

        await tab1.goto('/write/new')
        await tab1.getByLabel('Title').fill('Guest words surviving sign-out')
        await tab1.getByRole('textbox', { name: 'Article' }).click()
        await tab1.keyboard.type('These guest words stay on this device.')
        await expect(tab1.locator('.qt-write__status-text')).toHaveText(
          'On this device',
          { timeout: 15_000 }
        )
        const draftPath = new URL(tab1.url()).pathname

        await tab1.getByRole('button', { name: 'Publish', exact: true }).click()
        const publishSheet = tab1.getByRole('dialog', {
          name: 'Publish',
          exact: true,
        })
        const existing = publishSheet.getByRole('button', {
          name: 'I have an account',
          exact: true,
        })
        await expect(existing).toBeVisible({ timeout: 15_000 })
        await tab1.waitForTimeout(500)
        await existing.click({ timeout: 15_000 })
        await expect(publishSheet).toBeHidden({ timeout: 15_000 })
        const form = tab1
          .locator('form')
          .filter({ has: tab1.getByLabel('Email') })
        await expect(form).toBeVisible({ timeout: 15_000 })
        const createBtn = form.getByRole('button', {
          name: 'Create account',
          exact: true,
        })
        const createSwitch = tab1.getByRole('button', {
          name: 'Create an account',
          exact: true,
        })
        await expect(createBtn.or(createSwitch)).toBeVisible({
          timeout: 15_000,
        })
        if (await createSwitch.isVisible()) {
          await createSwitch.click()
          await expect(createBtn).toBeVisible({ timeout: 15_000 })
        }
        await form.getByLabel('Email').fill(freshEmail)
        await form.getByLabel('Password', { exact: true }).fill(freshPass)
        await form
          .getByRole('button', { name: 'Create account', exact: true })
          .click()
        await expect.poll(() => held.seen(), { timeout: 15_000 }).toBe(true)

        // Tab 2 signs in as B and then signs out.
        const tab2 = await ctx.newPage()
        await tab2.goto('/signin?returnTo=%2Fyou')
        await signInWithShownForm(tab2, accB)
        await tab2.waitForURL((url) => url.pathname === '/you', {
          timeout: 20_000,
        })
        await tab2
          .getByRole('button', { name: 'Sign out', exact: true })
          .click()
        await expect
          .poll(() => storedAccount(tab2), { timeout: 15_000 })
          .toBeNull()

        held.release()
        await expect(
          tab1.getByText(
            'Your account was created, but this browser was signed out. Nothing was published, and your words stay on this device.'
          )
        ).toBeVisible({ timeout: 15_000 })
        expect(await storedAccount(tab1)).toBeNull()

        // Reload the draft URL: the guest words stayed intact on this device.
        await tab1.goto(draftPath)
        await expect(tab1.getByLabel('Title')).toHaveValue(
          'Guest words surviving sign-out',
          { timeout: 15_000 }
        )
        await expect(
          tab1.getByRole('textbox', { name: 'Article' })
        ).toContainText('These guest words stay on this device.')
      } finally {
        release?.()
        await ctx.close()
      }
    }
  })

  test('latest press wins: disconnected signed-out tab with queued signIn(A) never retires Tab 2 session B on reconnect', async ({
    browser,
  }) => {
    const accA = await newAccount()
    const accB = await newAccount()
    const idB = accountOf((await sessionOf(accB)).token)!

    const ctx = await browser.newContext()
    let releaseOutgoing!: () => void
    const outgoingHeld = new Promise<void>((r) => (releaseOutgoing = r))
    try {
      const tab1 = await ctx.newPage()
      let sawSignIn = false
      const authFramesWhileHeld: string[] = []
      let droppedA: string | null = null
      const signInIds = new Set<number>()

      await tab1.routeWebSocket(/\/api\/[^/]+\/sync/, (ws) => {
        const server = ws.connectToServer()
        let holding = false
        const queued: Array<string | Buffer> = []
        ws.onMessage((message) => {
          if (holding) {
            if (
              typeof message === 'string' &&
              message.includes('"type":"Authenticate"') &&
              !message.includes('"tokenType":"None"')
            ) {
              authFramesWhileHeld.push(message)
            }
            queued.push(message)
            return
          }
          if (
            typeof message === 'string' &&
            !sawSignIn &&
            message.includes('"type":"Action"') &&
            message.includes('"udfPath":"auth:signIn"')
          ) {
            try {
              const parsed = JSON.parse(message) as { requestId?: number }
              if (typeof parsed.requestId === 'number')
                signInIds.add(parsed.requestId)
            } catch {
              // ignore
            }
            sawSignIn = true
            holding = true
            queued.push(message)
            void outgoingHeld.then(() => {
              holding = false
              for (const pending of queued.splice(0)) {
                try {
                  server.send(pending)
                } catch {
                  // socket closed
                }
              }
            })
            return
          }
          server.send(message)
        })
        server.onMessage((message) => {
          if (typeof message === 'string') {
            try {
              const parsed = JSON.parse(message) as {
                type?: string
                requestId?: number
                result?: { tokens?: { token?: string } }
              }
              if (
                parsed.type === 'ActionResponse' &&
                typeof parsed.requestId === 'number' &&
                signInIds.has(parsed.requestId)
              ) {
                droppedA = parsed.result?.tokens?.token ?? null
              }
            } catch {
              // ignore
            }
          }
          ws.send(message)
        })
      })

      await tab1.goto('/signin?returnTo=%2Fyou')
      await signInWithShownForm(tab1, accA)
      await expect.poll(() => sawSignIn, { timeout: 15_000 }).toBe(true)

      // Tab 2 signs in cleanly as B while Tab 1's Action(auth:signIn) is still queued.
      const tab2 = await ctx.newPage()
      await tab2.goto('/signin?returnTo=%2Fyou')
      await signInWithShownForm(tab2, accB)
      await tab2.waitForURL((url) => url.pathname === '/you', {
        timeout: 20_000,
      })
      const tokenB = await tab2.evaluate(
        (key) => localStorage.getItem(key),
        tokenKey()
      )
      expect(accountOf(tokenB)).toBe(idB)
      // Give Tab 1 time to receive Tab 2's storage event while Action(auth:signIn) is held.
      await tab1.waitForTimeout(500)
      expect(authFramesWhileHeld).toEqual([])

      releaseOutgoing()
      await expect(
        tab1.getByText('This browser is signed in to another account now.')
      ).toBeVisible({ timeout: 15_000 })
      expect(await storedAccount(tab1)).toBe(idB)
      // B's original session on the server MUST remain alive (never SESSION_RETIRED!).
      expect(await sessionAlive(tokenB!)).toBe(true)
      if (droppedA) {
        await expect
          .poll(() => sessionAlive(droppedA!), { timeout: 15_000 })
          .toBe(false)
      }
    } finally {
      releaseOutgoing?.()
      await ctx.close()
    }
  })
})

/**
 * Intercepts `auth:signOut` on a page's Convex WebSocket:
 * - `'hold-response'` forwards the action to the server (so the server deletes
 *   the session), signals `serverDone` once the server's `ActionResponse`
 *   reaches the proxy, and holds that response until `release()`.
 * - `'drop-request'` swallows the outgoing `Action(auth:signOut)` frame so the
 *   server never ends the session and the answer never arrives.
 */
async function interceptSignOut(
  page: Page,
  mode: 'hold-response' | 'drop-request'
) {
  let markAsked!: () => void
  let markServerDone!: () => void
  let release!: () => void
  const asked = new Promise<void>((done) => (markAsked = done))
  const serverDone = new Promise<void>((done) => (markServerDone = done))
  const free = new Promise<void>((done) => (release = done))
  const authAfterSignOut: (string | null)[] = []
  let signedOutSent = false

  await page.routeWebSocket(/\/api\/[^/]+\/sync/, (ws) => {
    const server = ws.connectToServer()
    const held = new Set<number>()
    ws.onMessage((message) => {
      if (typeof message === 'string') {
        if (signedOutSent && message.includes('"type":"Authenticate"')) {
          try {
            const parsed = JSON.parse(message) as {
              tokenType?: string
              value?: string
            }
            authAfterSignOut.push(
              parsed.tokenType === 'None' ? null : (parsed.value ?? null)
            )
          } catch {
            // ignore
          }
        }
        if (message.includes('"udfPath":"auth:signOut"')) {
          const id = (JSON.parse(message) as { requestId: number }).requestId
          held.add(id)
          signedOutSent = true
          markAsked()
          if (mode === 'drop-request') return
        }
      }
      server.send(message)
    })
    server.onMessage((message) => {
      if (
        mode === 'hold-response' &&
        typeof message === 'string' &&
        message.includes('"ActionResponse"') &&
        held.has((JSON.parse(message) as { requestId: number }).requestId)
      ) {
        markServerDone()
        return void free.then(() => {
          try {
            ws.send(message)
          } catch {
            // socket already closed
          }
        })
      }
      ws.send(message)
    })
  })
  return { asked, serverDone, release, authAfterSignOut }
}

/** Holds the first HTTP token refresh (`auth:signIn { refreshToken }`) on a
 * page until `release()` is called, reproducing a slow initial refresh racing
 * with sign-out. */
async function holdFirstRefresh(page: Page) {
  let markReached!: () => void
  let release!: () => void
  const reached = new Promise<void>((done) => (markReached = done))
  const free = new Promise<void>((done) => (release = done))
  let count = 0
  const actionUrl = new URL('/api/action', CONVEX_URL!).href
  await page.route(actionUrl, async (route) => {
    const body = route.request().postData() ?? ''
    if (
      body.includes('"path":"auth:signIn"') &&
      body.includes('"refreshToken"')
    ) {
      count += 1
      if (count === 1) {
        markReached()
        await free
      }
    }
    await route.continue()
  })
  return { reached, release }
}

/** Counts whole document loads (`load` event) and main-frame GET document
 * requests after sign-out, ignoring same-document `history.replaceState`. */
function watchWholeLoads(page: Page) {
  let loads = 0
  const docs: string[] = []
  page.on('load', () => {
    loads += 1
  })
  page.on('request', (req) => {
    if (
      req.isNavigationRequest() &&
      req.resourceType() === 'document' &&
      req.method() === 'GET' &&
      req.frame() === page.mainFrame()
    ) {
      docs.push(new URL(req.url()).pathname)
    }
  })
  return {
    loads: () => loads,
    docs: () => [...docs],
  }
}

const UNSAVED_DRAFT_SIGN_OUT_SENTENCE =
  'One draft has words saved only on this device, not yet in your account. It stays here, and you see it when you sign in again.'

/** Counts how many times our own `"Sign out?"` alertdialog mounts on `page`. */
async function watchSignOutQuestions(page: Page) {
  await page.evaluate(() => {
    const seen = new WeakSet<Element>()
    const w = window as { __signOutQuestions?: number }
    w.__signOutQuestions = 0
    const countCurrent = () => {
      for (const el of document.querySelectorAll('[role="alertdialog"]')) {
        if (!seen.has(el) && el.textContent?.includes('Sign out?')) {
          seen.add(el)
          w.__signOutQuestions = (w.__signOutQuestions ?? 0) + 1
        }
      }
    }
    countCurrent()
    new MutationObserver(countCurrent).observe(document.body, {
      childList: true,
      subtree: true,
    })
  })
}

async function confirmUnsavedDraftSignOut(you: Page): Promise<number> {
  const question = you.getByRole('alertdialog', { name: 'Sign out?' })
  await expect(question).toBeVisible({ timeout: 15_000 })
  await expect(question).toHaveCount(1)
  await expect(question).toContainText(UNSAVED_DRAFT_SIGN_OUT_SENTENCE)
  const opened = await you.evaluate(
    () => (window as { __signOutQuestions?: number }).__signOutQuestions ?? 0
  )
  expect(opened).toBe(1)
  const anyway = question.getByRole('button', {
    name: 'Sign out anyway',
    exact: true,
  })
  await expect(anyway).toBeVisible({ timeout: 15_000 })
  // Wait past SELF_CLOSE_HOLD_MS on the browser's own monotonic clock after
  // the button is mounted so slow Linux CI IPC never clicks inside the hold.
  const shownAt = await you.evaluate(() => performance.now())
  await expect
    .poll(() => you.evaluate((t0) => performance.now() - t0, shownAt), {
      timeout: 15_000,
    })
    .toBeGreaterThanOrEqual(SELF_CLOSE_HOLD_MS + 250)
  await anyway.click()
  await expect(anyway).toHaveAttribute('data-loading', 'true', {
    timeout: 10_000,
  })
  return opened
}

/** Waits until the offline edit on `/write` has actually been written to
 * IndexedDB (`quilltip-drafts` -> `drafts`, `rev > syncedRev`) so `/you`'s
 * sign-out warning tests the "Sign out?" question for a stored edit.
 *
 * Named limit left out by this wait: two visible windows side by side where
 * sign-out is pressed in the second window within 2 seconds of the last key
 * while the first window is still writing to IndexedDB (no `visibilitychange`
 * fires, and `useDraft` does not flush on `blur`). There the "Sign out?"
 * question can be missing, and the first window still keeps the words. */
async function waitForUnsyncedDraftStored(page: Page, snippet: string) {
  await expect
    .poll(
      () =>
        page.evaluate(
          (wanted) =>
            new Promise<boolean>((resolve) => {
              const req = indexedDB.open('quilltip-drafts')
              req.onerror = () => resolve(false)
              req.onsuccess = () => {
                const db = req.result
                if (!db.objectStoreNames.contains('drafts')) {
                  db.close()
                  resolve(false)
                  return
                }
                const tx = db.transaction('drafts', 'readonly')
                const all = tx.objectStore('drafts').getAll()
                all.onerror = () => {
                  db.close()
                  resolve(false)
                }
                all.onsuccess = () => {
                  const rows = (all.result ?? []) as Array<{
                    rev?: number
                    syncedRev?: number | null
                    doc?: unknown
                  }>
                  const ok = rows.some(
                    (row) =>
                      typeof row.rev === 'number' &&
                      row.rev > (row.syncedRev ?? -1) &&
                      JSON.stringify(row.doc ?? null).includes(wanted)
                  )
                  db.close()
                  resolve(ok)
                }
              }
            }),
          snippet
        ),
      { timeout: 15_000 }
    )
    .toBe(true)
}

test.describe('slow sign-out leaves without a retired-client beforeunload prompt', () => {
  test('held sign-out answer on /you with a concurrent refresh reloads once with no beforeunload prompt, no session left, and no "Signed out on this device."', async ({
    page,
    context,
  }) => {
    test.setTimeout(90_000)
    const reader = await newAccount()
    await page.goto('/signin?returnTo=%2Fpocket')
    await signInWithForm(page, reader)
    await page.waitForURL((url) => url.pathname === '/pocket', {
      timeout: 20_000,
    })

    // Watch storage writes from a sibling tab so any late session write back
    // after sign-out would be caught immediately.
    const watcher = await context.newPage()
    await watcher.goto('/robots.txt')
    await watcher.evaluate((key) => {
      const writes: (string | null)[] = []
      ;(window as { __sessionWrites?: (string | null)[] }).__sessionWrites =
        writes
      window.addEventListener('storage', (event) => {
        if (event.key === key) writes.push(event.newValue)
      })
    }, tokenKey())

    const held = await interceptSignOut(page, 'hold-response')
    const refresh = await holdFirstRefresh(page)
    await page.goto('/you')
    const signOut = page.getByRole('button', { name: 'Sign out', exact: true })
    await expect(signOut).toBeVisible({ timeout: 15_000 })
    await refresh.reached
    await markPage(page)

    const dialogs: string[] = []
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.type())
      void dialog.accept()
    })
    const nav = watchWholeLoads(page)

    await signOut.click()
    await held.asked
    // Wait until the server has deleted the session row before releasing the
    // held refresh so the refresh deterministically returns `{ tokens: null }`
    // while `ActionResponse` for `auth:signOut` remains held.
    await held.serverDone
    refresh.release()

    await expect
      .poll(() => sameLoad(page).catch(() => true), { timeout: 15_000 })
      .toBe(false)
    await expect.poll(() => nav.loads(), { timeout: 15_000 }).toBe(1)
    await expect(page.getByText('Sign in to see your account.')).toBeVisible({
      timeout: 15_000,
    })
    await page.waitForTimeout(1_500)
    expect(dialogs).toEqual([])
    expect(nav.loads()).toBe(1)
    expect(nav.docs()).toEqual(['/you'])
    expect(new URL(page.url()).pathname).toBe('/you')
    expect(await storedAccount(page)).toBeNull()
    expect(held.authAfterSignOut.filter((t) => t !== null)).toEqual([])
    const writesAfterClear = await watcher.evaluate(
      () =>
        (window as { __sessionWrites?: (string | null)[] }).__sessionWrites ??
        []
    )
    expect(writesAfterClear.filter((v) => v !== null)).toEqual([])

    // The page reloaded from retirement before the 4,000 ms fallback, so
    // /signin does not say "Signed out on this device."
    await page.goto('/signin')
    await expect(page.getByText(SIGNED_OUT_THIS_DEVICE)).toHaveCount(0)
    await watcher.close()
  })

  test('held sign-out answer on /you still lets an unsaved draft on /write ask "Leave page?"', async ({
    page,
    context,
  }) => {
    test.setTimeout(90_000)
    const writer = await newAccount()
    const wire = await watchWire(page)
    await page.goto('/signin?returnTo=%2Fwrite%2Fnew')
    await signInWithForm(page, writer)
    await page.waitForURL(
      (url) =>
        /^\/write\/[^/]+$/.test(url.pathname) && !url.pathname.endsWith('/new'),
      { timeout: 20_000 }
    )
    const title = `Slow sign-out draft ${randomBytes(4).toString('hex')}`
    await page.getByLabel('Title').fill(title)
    await page.getByRole('textbox', { name: 'Article' }).click()
    await page.keyboard.type('Saved words before sign-out.')
    await expect(page.locator('.qt-write__status-text')).toHaveText('Saved', {
      timeout: 15_000,
    })

    // Take /write offline so the next edit stays saved only on this device
    // (deterministically unsynced to the account when /you checks on press).
    await wire.offline(true)
    // Guard the draft with beforeunload (as while latest words are unsent).
    await page.evaluate(() => {
      window.addEventListener('beforeunload', (event) => {
        event.preventDefault()
        event.returnValue = ''
      })
    })
    const writeDialogs: string[] = []
    page.on('dialog', (dialog) => {
      writeDialogs.push(dialog.type())
      void dialog.accept()
    })
    await page.getByRole('textbox', { name: 'Article' }).click()
    await page.keyboard.type(' Unsaved ending.')
    await expect(page.locator('.qt-write__status-text')).not.toHaveText(
      'Saved',
      { timeout: 10_000 }
    )
    await waitForUnsyncedDraftStored(page, 'Unsaved ending.')
    await markPage(page)

    const you = await context.newPage()
    const held = await interceptSignOut(you, 'hold-response')
    const refresh = await holdFirstRefresh(you)
    await you.goto('/you')
    const signOut = you.getByRole('button', { name: 'Sign out', exact: true })
    await expect(signOut).toBeVisible({ timeout: 15_000 })
    await refresh.reached
    await markPage(you)
    await watchSignOutQuestions(you)

    const youDialogs: string[] = []
    you.on('dialog', (dialog) => {
      youDialogs.push(dialog.type())
      void dialog.accept()
    })
    const youNav = watchWholeLoads(you)

    await signOut.click()
    const opened = await confirmUnsavedDraftSignOut(you)
    expect(opened).toBe(1)
    await held.asked
    await held.serverDone
    await wire.offline(false)
    refresh.release()

    await expect
      .poll(() => sameLoad(you).catch(() => true), { timeout: 15_000 })
      .toBe(false)
    await expect.poll(() => youNav.loads(), { timeout: 15_000 }).toBe(1)
    await expect(you.getByText('Sign in to see your account.')).toBeVisible({
      timeout: 15_000,
    })
    await you.waitForTimeout(1_500)
    expect(youDialogs).toEqual([])
    expect(youNav.loads()).toBe(1)
    expect(youNav.docs()).toEqual(['/you'])
    expect(new URL(you.url()).pathname).toBe('/you')
    await expect
      .poll(() => writeDialogs, { timeout: 15_000 })
      .toEqual(['beforeunload'])
    await expect
      .poll(() => sameLoad(page).catch(() => true), { timeout: 15_000 })
      .toBe(false)
    expect(await storedAccount(page)).toBeNull()
    await you.close()
  })

  test('Cancel in the unsaved draft’s "Leave page?" prompt during a held sign-out leaves /write covered with no session', async ({
    page,
    context,
  }) => {
    test.setTimeout(90_000)
    const writer = await newAccount()
    const wire = await watchWire(page)
    await page.goto('/signin?returnTo=%2Fwrite%2Fnew')
    await signInWithForm(page, writer)
    await page.waitForURL(
      (url) =>
        /^\/write\/[^/]+$/.test(url.pathname) && !url.pathname.endsWith('/new'),
      { timeout: 20_000 }
    )
    const title = `Cancel sign-out draft ${randomBytes(4).toString('hex')}`
    await page.getByLabel('Title').fill(title)
    await page.getByRole('textbox', { name: 'Article' }).click()
    await page.keyboard.type('Private words that must stay covered.')
    await expect(page.locator('.qt-write__status-text')).toHaveText('Saved', {
      timeout: 15_000,
    })

    await wire.offline(true)
    await page.evaluate(() => {
      window.addEventListener('beforeunload', (event) => {
        event.preventDefault()
        event.returnValue = ''
      })
    })
    const writeDialogs: string[] = []
    page.on('dialog', (dialog) => {
      writeDialogs.push(dialog.type())
      void dialog.dismiss()
    })
    await page.getByRole('textbox', { name: 'Article' }).click()
    await page.keyboard.type(' Unsaved draft line.')
    await expect(page.locator('.qt-write__status-text')).not.toHaveText(
      'Saved',
      { timeout: 10_000 }
    )
    await waitForUnsyncedDraftStored(page, 'Unsaved draft line.')
    await markPage(page)

    const you = await context.newPage()
    const held = await interceptSignOut(you, 'hold-response')
    const refresh = await holdFirstRefresh(you)
    await you.goto('/you')
    const signOut = you.getByRole('button', { name: 'Sign out', exact: true })
    await expect(signOut).toBeVisible({ timeout: 15_000 })
    await refresh.reached
    await markPage(you)
    await watchSignOutQuestions(you)

    const youDialogs: string[] = []
    you.on('dialog', (dialog) => {
      youDialogs.push(dialog.type())
      void dialog.accept()
    })
    const youNav = watchWholeLoads(you)

    await signOut.click()
    const opened = await confirmUnsavedDraftSignOut(you)
    expect(opened).toBe(1)
    await held.asked
    await held.serverDone
    refresh.release()

    await expect
      .poll(() => sameLoad(you).catch(() => true), { timeout: 15_000 })
      .toBe(false)
    await expect.poll(() => youNav.loads(), { timeout: 15_000 }).toBe(1)
    await expect(you.getByText('Sign in to see your account.')).toBeVisible({
      timeout: 15_000,
    })
    await you.waitForTimeout(1_500)
    expect(youDialogs).toEqual([])
    expect(youNav.loads()).toBe(1)
    expect(youNav.docs()).toEqual(['/you'])
    expect(new URL(you.url()).pathname).toBe('/you')
    await expect
      .poll(() => writeDialogs, { timeout: 15_000 })
      .toEqual(['beforeunload'])
    expect(await sameLoad(page)).toBe(true)

    // After Cancel on /write: the draft is covered/replaced by the signed-out
    // notice, no draft words remain visible, and no session is left.
    await expect(
      page.getByRole('main').getByText('You are signed out')
    ).toBeVisible({ timeout: 15_000 })
    await expect(
      page.getByRole('button', { name: 'Load the page again' })
    ).toBeVisible()
    await expect(page.getByRole('main').getByText(title)).toHaveCount(0)
    expect(await storedAccount(page)).toBeNull()

    await wire.offline(false)
    const mark = wire.log.length
    await page.waitForTimeout(1_500)
    expect(writeDialogs).toEqual(['beforeunload'])
    expect(await sameLoad(page)).toBe(true)
    const sent = wire.log.slice(mark)
    expect(
      sent.filter(
        (entry) =>
          entry.startsWith('authenticate') && entry !== 'authenticate none'
      ),
      told(sent)
    ).toEqual([])
    await you.close()
  })

  test('sign-out answer that never comes when the server never heard the sign-out leaves at 4,000 ms with no prompt and shows "Signed out on this device."', async ({
    page,
  }) => {
    test.setTimeout(90_000)
    const reader = await newAccount()
    await page.goto('/signin?returnTo=%2Fpocket')
    await signInWithForm(page, reader)
    await page.waitForURL((url) => url.pathname === '/pocket', {
      timeout: 20_000,
    })

    const actionUrl = new URL('/api/action', CONVEX_URL!).href
    let completedRefreshes = 0
    page.on('requestfinished', (req) => {
      if (
        req.method() === 'POST' &&
        req.url() === actionUrl &&
        (req.postData() ?? '').includes('"path":"auth:signIn"') &&
        (req.postData() ?? '').includes('"refreshToken"')
      ) {
        completedRefreshes += 1
      }
    })

    const dropped = await interceptSignOut(page, 'drop-request')
    await page.goto('/you')
    const signOut = page.getByRole('button', { name: 'Sign out', exact: true })
    await expect(signOut).toBeVisible({ timeout: 15_000 })
    await expect
      .poll(() => completedRefreshes, { timeout: 15_000 })
      .toBeGreaterThan(0)
    // Wait until Convex Auth releases its refresh mutex and clears its
    // isRefreshingToken beforeunload guard before pressing Sign out.
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            if (navigator.locks) {
              await navigator.locks.request(
                '__convexAuthRefreshToken',
                () => {}
              )
            }
            return window.dispatchEvent(
              new Event('beforeunload', { cancelable: true })
            )
          }),
        { timeout: 15_000 }
      )
      .toBe(true)
    await markPage(page)

    const dialogs: string[] = []
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.type())
      void dialog.accept()
    })
    const nav = watchWholeLoads(page)

    await signOut.click()
    await dropped.asked

    // Server end is genuinely unknown: leaves at 4,000 ms with zero prompts
    // to /signin and shows "Signed out on this device."
    await page.waitForURL((url) => url.pathname === '/signin', {
      timeout: 15_000,
    })
    await expect.poll(() => nav.loads(), { timeout: 15_000 }).toBe(1)
    await expect
      .poll(() => sameLoad(page).catch(() => true), { timeout: 15_000 })
      .toBe(false)
    await expect(
      page.getByText(SIGNED_OUT_THIS_DEVICE, { exact: true })
    ).toBeVisible({ timeout: 10_000 })
    await page.waitForTimeout(1_500)
    expect(dialogs).toEqual([])
    expect(nav.loads()).toBe(1)
    expect(nav.docs()).toEqual(['/signin'])
    expect(new URL(page.url()).pathname).toBe('/signin')
    expect(await storedAccount(page)).toBeNull()
  })
})
