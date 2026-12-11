/**
 * One browser, two accounts: one page load, one account. A page load acts
 * as the first account it takes. A token for another account (a sign-in
 * here or in another tab), or its own token leaving this browser (a sign-out
 * in another tab), retires it: its connection is closed before it sends
 * anything more, the page shows its signed-out state, and it asks to load
 * again, onto whatever account this browser now holds.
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
import { Keypair } from '@stellar/stellar-sdk'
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

/** Links a new wallet to the account, as its owner signing the site's
 * challenge would; returns the wallet's address. */
async function linkWallet(account: {
  email: string
  password: string
}): Promise<string> {
  const keys = Keypair.random()
  const client = new ConvexHttpClient(CONVEX_URL!)
  client.setAuth((await sessionOf(account)).token)
  const origin = new URL(test.info().project.use.baseURL!).origin
  const challenge = await client.mutation(
    api.walletLink.createWalletChallenge,
    { address: keys.publicKey(), origin }
  )
  const result = await client.mutation(api.walletLink.verifyWalletChallenge, {
    challengeId: challenge.challengeId,
    origin,
    proof: {
      kind: 'message',
      signature: Buffer.from(keys.signMessage(challenge.message)).toString(
        'base64'
      ),
    },
  })
  if (!result.ok) throw new Error(`wallet link: ${result.reason}`)
  return keys.publicKey()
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

const draft = (title: string) => ({
  title,
  content: {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: title }] }],
  },
  published: false,
})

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

test('two pages holding X: a sign-in as Y on one never reaches either page’s first connection; each loads once onto Y, and their writes land under Y', async ({
  page,
  context,
}) => {
  // X has a wallet linked, so its answers can be told from Y's.
  const X = await newAccount()
  const xWallet = await linkWallet(X)
  const Y = await newAccount()
  const a = await context.newPage()
  const wireA = await watchWire(a)
  const wireB = await watchWire(page)

  // A: the sign-in page, opened signed out.
  await a.goto('/signin')
  await expect(a.getByLabel('Email')).toBeVisible()
  // B: signs in as X and opens the Publish sheet over a new draft, which
  // reads X's wallet link.
  await page.goto('/signin?returnTo=%2Fwrite%2Fnew')
  await signInWithForm(page, X)
  await page.waitForURL((url) => url.pathname.startsWith('/write/'))
  await page.getByLabel('Title').fill('The shelf')
  await page.getByRole('textbox', { name: 'Article' }).click()
  await page.keyboard.type('Oak, put up by someone who meant it.')
  await expect(page.locator('.qt-write__status-text')).toHaveText('Saved', {
    timeout: 15_000,
  })
  await page.getByRole('button', { name: 'Publish' }).click()
  await expect(
    page.getByRole('dialog', { name: 'Publish', exact: true })
  ).toBeVisible()
  const x = await storedAccount(page)
  expect(x).toBeTruthy()
  await expect
    .poll(() => wireB.received.some((r) => r.message.includes(xWallet)), {
      timeout: 15_000,
    })
    .toBe(true)
  // A takes X's session from storage, and its form stays.
  await expect.poll(() => wireA.account(), { timeout: 15_000 }).toBe(x)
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

  // Y's session is stored, and each page acts as Y on a new load.
  await expect
    .poll(
      async () => {
        const now = await storedAccount(page)
        return now !== null && now !== x
      },
      { timeout: 15_000 }
    )
    .toBe(true)
  const y = await storedAccount(page)
  await expect.poll(() => wireA.account(), { timeout: 15_000 }).toBe(y)
  await expect.poll(() => wireB.account(), { timeout: 15_000 }).toBe(y)
  expect(await sameLoad(a)).toBe(false)
  expect(await sameLoad(page)).toBe(false)

  // Neither page's first connection sent Y's token, or anything after it
  // was retired: A's sent its sign-in and then nothing; B's nothing at all.
  const sentA = wireA.log.slice(fromA)
  const newA = sentA.indexOf('socket')
  expect(newA, sentA.join(', ')).toBeGreaterThanOrEqual(0)
  expect(sentA.slice(0, newA), sentA.join(', ')).toEqual(['action auth:signIn'])
  const sentB = wireB.log.slice(fromB)
  const newB = sentB.indexOf('socket')
  expect(newB, sentB.join(', ')).toBeGreaterThanOrEqual(0)
  expect(sentB.slice(0, newB), sentB.join(', ')).toEqual([])
  // B's new load was sent nothing of X's wallet.
  expect(
    wireB.received
      .filter((r) => r.at > fromB + newB)
      .some((r) => r.message.includes(xWallet))
  ).toBe(false)
  // Once each: still one load a while later.
  await page.waitForTimeout(3_000)
  expect([loadsA, loadsB]).toEqual([1, 1])

  // A write from each page lands under Y, never under X.
  const stamp = randomBytes(4).toString('hex')
  const titles = [`From page A ${stamp}`, `From page B ${stamp}`]
  expect(
    (await wireA.write('articles:createArticle', draft(titles[0]!))).success
  ).toBe(true)
  expect(
    (await wireB.write('articles:createArticle', draft(titles[1]!))).success
  ).toBe(true)
  expect(await draftTitles(await sessionOf(Y))).toEqual(
    expect.arrayContaining(titles)
  )
  const underX = await draftTitles(await sessionOf(X))
  expect(underX.filter((title) => title.endsWith(stamp))).toEqual([])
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
  const x = await storedAccount(page)
  await expect.poll(() => wire.account(), { timeout: 15_000 }).toBe(x)
  let loads = 0
  page.on('load', () => (loads += 1))
  await markPage(page)

  // Another tab stores Y's session over X's, with no sign-out between.
  const ySession = await sessionOf(Y)
  const y = accountOf(ySession.token)
  const from = wire.log.length
  await storeFromAnotherPage(context, ySession)

  await expect.poll(() => wire.account(), { timeout: 15_000 }).toBe(y)
  expect(await sameLoad(page)).toBe(false)
  // The page's first connection never sent Y's token: Y arrived only on
  // the connection of the new load.
  const sent = wire.log.slice(from)
  const reloaded = sent.indexOf('socket')
  expect(reloaded, sent.join(', ')).toBeGreaterThanOrEqual(0)
  expect(sent.slice(0, reloaded), sent.join(', ')).not.toContain(
    `authenticate ${y}`
  )
  // Once: still one load a while later.
  await page.waitForTimeout(3_000)
  expect(loads).toBe(1)
  expect(wire.account()).toBe(y)
  await expect(page.getByRole('main').getByText('Ready to tip')).toBeVisible()
})

test('a token for another account under the editor, its reload refused: its first connection sends nothing more, the page says it is signed out, and a save and a publish on it land under neither account', async ({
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
  const x = await storedAccount(page)
  await expect.poll(() => wire.account(), { timeout: 15_000 }).toBe(x)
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
  const y = accountOf(ySession.token)
  await storeFromAnotherPage(context, ySession)

  // The page asked to load again; the reader stayed. Its first connection
  // is closed, and its new one acts as nobody.
  await expect.poll(() => asked, { timeout: 15_000 }).toBeGreaterThanOrEqual(1)
  await expect
    .poll(() => wire.log.slice(from).includes('socket'), {
      timeout: 15_000,
      message: `x ${x}, y ${y}: ${wire.log.slice(from).join(', ')}`,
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
  }[]
  const id = drafts.find((d) => d.title === `Kept ${stamp}`)!._id
  const save = await wire.write('articles:updateArticle', {
    id,
    title: `Moved ${stamp}`,
  })
  const publish = await wire.write('articles:publishArticle', { id })
  expect([save.success, publish.success]).toEqual([false, false])

  // Nothing went out as X or as Y on this load: the first connection sent
  // nothing more, and the one new connection no session.
  const sent = wire.log.slice(from)
  expect(sent.slice(0, sent.indexOf('socket')), sent.join(', ')).toEqual([])
  expect(
    sent.filter((s) => s.startsWith('socket')),
    sent.join(', ')
  ).toEqual(['socket'])
  expect(sent, sent.join(', ')).not.toContain(`authenticate ${x}`)
  expect(sent, sent.join(', ')).not.toContain(`authenticate ${y}`)
  expect(await sameLoad(page)).toBe(true)
  // X's draft on the server is as it was; Y has nothing of it.
  const article = (await asX.query(api.articles.getArticleById, {
    id: id as never,
  })) as { title: string; published: boolean } | null
  expect(article).toMatchObject({ title: `Kept ${stamp}`, published: false })
  const yTitles = await draftTitles(await sessionOf(Y))
  expect(yTitles.filter((title) => title.includes(stamp))).toEqual([])

  // Shown again, the page asks again; this time the reader leaves, and the
  // page loads onto Y.
  const before = asked
  stay = false
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect.poll(() => asked, { timeout: 15_000 }).toBeGreaterThan(before)
  await expect
    .poll(() => sameLoad(page).catch(() => true), {
      timeout: 15_000,
    })
    .toBe(false)
  await expect.poll(() => wire.account(), { timeout: 15_000 }).toBe(y)
})

test('a refresh, or a new session of the same account, under a live page: no reload and no signed-out moment', async ({
  page,
  context,
}) => {
  const wire = await watchWire(page)
  await page.goto('/signin?returnTo=%2Fpocket')
  await signInWithForm(page, X)
  await page.waitForURL((url) => url.pathname === '/pocket')
  const x = await storedAccount(page)
  await expect.poll(() => wire.account(), { timeout: 15_000 }).toBe(x)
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
  expect(accountOf(refreshed.tokens!.token)).toBe(x)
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
  expect(sent, sent.join(', ')).not.toContain('authenticate none')
  expect(wire.account()).toBe(x)
  await expect(page.getByRole('main').getByText('Ready to tip')).toBeVisible()
  test.info().annotations.push({
    type: 'changes drawn without the balance label',
    description: String(
      await page.evaluate(
        () => (window as { __balanceGone?: number }).__balanceGone
      )
    ),
  })
  expect(sent, sent.join(', ')).not.toContain('socket')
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
  const x = await storedAccount(page)

  await page.goto('/signin/reset')
  await expect.poll(() => wire.account(), { timeout: 15_000 }).toBe(x)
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
  expect(await storedAccount(page)).toBe(x)
  expect(wire.account()).toBe(x)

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
  expect(await storedAccount(page)).toBe(x)
  expect(wire.account()).toBe(x)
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
  const x = await storedAccount(page)
  await expect.poll(() => wire.account(), { timeout: 15_000 }).toBe(x)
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
  const y = accountOf(ySession.token)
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
  expect(
    sent.filter((s) => !s.startsWith('socket')),
    sent.join(', ')
  ).toEqual([])
  expect(
    sent.filter((s) => s === 'socket'),
    sent.join(', ')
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
  await expect.poll(() => otherWire.account(), { timeout: 15_000 }).toBe(y)
  await other.waitForTimeout(2_000)
  expect(await other.locator('body').innerText()).not.toContain(title)
  expect(await fieldHolds(other, title)).toBe(false)

  // X signs in again, from a fresh load once Y is signed out: X's words are
  // offered.
  await signOutFromAnotherPage(context)
  await other.goto('/signin?returnTo=%2Fwrite')
  await signInWithForm(other, X)
  await expect.poll(() => otherWire.account(), { timeout: 15_000 }).toBe(x)
  await other.waitForURL((url) => url.pathname === '/write')
  await expect(other.getByText(title)).toBeVisible({ timeout: 15_000 })
})

for (const next of ['Y', 'X'] as const)
  test(`X signs out in another tab while the editor holds words and its reload is refused: the page says it is signed out and keeps them; signing in as ${next} from it lands there by a full load${next === 'Y' ? ', with none of X’s words' : ', with X’s words'}`, async ({
    page,
    context,
  }) => {
    const X = await newAccount()
    const Y = await newAccount()
    const wire = await watchWire(page)
    const stamp = randomBytes(4).toString('hex')
    const title = `Mine ${stamp}`
    const reader = await editorWithWords(page, X, title)
    const x = await storedAccount(page)
    await expect.poll(() => wire.account(), { timeout: 15_000 }).toBe(x)
    await markPage(page)
    const from = wire.log.length

    await signOutFromAnotherPage(context)

    // The page asked to load again; the reader stayed. It says it is signed
    // out, with the words kept, and its first connection sent nothing more.
    await expect
      .poll(() => reader.asked, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(1)
    const main = page.getByRole('main')
    await expect(main.getByText('You are signed out')).toBeVisible()
    await expect(main.getByText('Your words are kept.')).toBeVisible()
    expect(await sameLoad(page)).toBe(true)
    const sent = wire.log.slice(from)
    expect(sent.slice(0, sent.indexOf('socket')), sent.join(', ')).toEqual([])

    // The reader follows Sign in on this page and leaves when asked.
    reader.stay = false
    await main.getByRole('button', { name: 'Sign in', exact: true }).click()
    const who = next === 'Y' ? Y : X
    await signInWithShownForm(page, who)
    const expected = next === 'Y' ? accountOf((await sessionOf(Y)).token) : x
    await expect
      .poll(() => sameLoad(page).catch(() => true), { timeout: 15_000 })
      .toBe(false)
    await expect.poll(() => wire.account(), { timeout: 15_000 }).toBe(expected)
    await page.waitForURL((url) => url.pathname.startsWith('/write'))
    if (next === 'Y') {
      await page.waitForTimeout(2_000)
      expect(await page.locator('body').innerText()).not.toContain(title)
      expect(await fieldHolds(page, title)).toBe(false)
    } else {
      await expect
        .poll(() => fieldHolds(page, title), { timeout: 15_000 })
        .toBe(true)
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
  const x = await storedAccount(page)
  await expect.poll(() => wire.account(), { timeout: 15_000 }).toBe(x)
  const before = loads

  await signOutFromAnotherPage(context)

  await expect.poll(() => loads, { timeout: 15_000 }).toBe(before + 1)
  await page.waitForTimeout(5_000)
  expect(loads).toBe(before + 1)
  expect(await storedAccount(page)).toBeNull()
  expect(wire.account() ?? null).toBeNull()
})
