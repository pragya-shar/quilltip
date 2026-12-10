/**
 * One browser, two accounts: a sign-in over a held session, and a session
 * token that moves to another account under a live page. The app signs
 * the held session out first and reloads a page when the account changes
 * without an intervening sign-out.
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
  log: string[]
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
  let newest: { server: WebSocketRoute; account?: string | null } | null = null
  const answers = new Map<number, (answer: { success: boolean }) => void>()
  let requestId = 1_000_000
  await page.routeWebSocket(/\/api\/[^/]+\/sync/, (ws) => {
    const server = ws.connectToServer()
    const socket: { server: WebSocketRoute; account?: string | null } = {
      server,
    }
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
    account: () => newest?.account,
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

const storedAccount = async (page: Page) =>
  accountOf(await page.evaluate((key) => localStorage.getItem(key), tokenKey()))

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

test('two pages: a sign-in as Y on a page opened signed out, after the other page signed in as X, leaves both pages on Y with no reload, and their writes land under Y', async ({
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
  // reads X's wallet link; the desk keeps a signed-out writer too.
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
  const sheet = page.getByRole('dialog', { name: 'Publish', exact: true })
  await expect(sheet).toBeVisible()
  const x = await storedAccount(page)
  expect(x).toBeTruthy()
  // The sheet's page has X's wallet link from the server.
  await expect
    .poll(() => wireB.received.some((r) => r.message.includes(xWallet)), {
      timeout: 15_000,
    })
    .toBe(true)
  // A takes X's session from storage, and its form stays.
  await expect.poll(() => wireA.account(), { timeout: 15_000 }).toBe(x)
  await expect(a.getByLabel('Email')).toBeVisible()

  // Any moment the sheet draws X's wallet, from here on.
  const shortWallet = `${xWallet.slice(0, 4)}…${xWallet.slice(-4)}`
  await page.evaluate(
    ([full, short]) => {
      const w = window as { __xWalletSeen?: boolean }
      w.__xWalletSeen = false
      const look = () => {
        const text = document.body.innerText
        if (text.includes(full!) || text.includes(short!))
          w.__xWalletSeen = true
      }
      look()
      new MutationObserver(look).observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
      })
    },
    [xWallet, shortWallet] as const
  )
  await markPage(a)
  await markPage(page)
  const fromA = wireA.log.length
  const fromB = wireB.log.length
  await signInWithForm(a, Y)

  // Y's session is stored, and both connections act as Y.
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

  // A signed X out first, on X's connection; the connection dropped X;
  // then the sign-in went out with no session; then Y.
  const sentA = wireA.log.slice(fromA)
  expect(sentA).not.toContain('socket')
  const order = [
    sentA.indexOf('action auth:signOut'),
    sentA.indexOf('authenticate none'),
    sentA.indexOf('action auth:signIn'),
    sentA.indexOf(`authenticate ${y}`),
  ]
  expect(
    order.every((at) => at >= 0),
    sentA.join(', ')
  ).toBe(true)
  expect([...order].sort((p, q) => p - q)).toEqual(order)
  // B passed through no session to Y, on the same connection.
  const sentB = wireB.log.slice(fromB)
  expect(sentB).not.toContain('socket')
  const noneB = sentB.indexOf('authenticate none')
  expect(noneB).toBeGreaterThanOrEqual(0)
  expect(noneB).toBeLessThan(sentB.indexOf(`authenticate ${y}`))
  // Neither page reloaded: B stayed on its draft, and A moved in the app.
  expect(await sameLoad(page)).toBe(true)
  expect(await sameLoad(a)).toBe(true)

  // After B dropped X, the server sent it nothing of X's wallet, and the
  // Publish sheet never drew it.
  await expect(sheet).toBeVisible()
  const afterDrop = fromB + noneB
  expect(
    wireB.received
      .filter((r) => r.at > afterDrop)
      .some((r) => r.message.includes(xWallet))
  ).toBe(false)
  expect(
    await page.evaluate(
      () => (window as { __xWalletSeen?: boolean }).__xWalletSeen
    )
  ).toBe(false)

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

test('a session token that moves to another account under a live page reloads it once, onto that account', async ({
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
  await storeFromAnotherPage(context, ySession)

  await expect.poll(() => wire.account(), { timeout: 15_000 }).toBe(y)
  expect(await sameLoad(page)).toBe(false)
  // Once: still one load a while later.
  await page.waitForTimeout(3_000)
  expect(loads).toBe(1)
  expect(wire.account()).toBe(y)
  await expect(page.getByRole('main').getByText('Ready to tip')).toBeVisible()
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
  await storeFromAnotherPage(context, await sessionOf(X))
  await page.waitForTimeout(3_000)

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
  // What the connection did with the new tokens of the same account (the
  // measurement the fix rests on): recorded, not asserted.
  test.info().annotations.push({
    type: 'same-account tokens on the connection',
    description: sent.join(', ') || 'nothing sent',
  })
})

test('verifying a reset code while signed in ends the held session before checking the code', async ({
  page,
}) => {
  const Y = await newAccount()
  const wire = await watchWire(page)
  await page.goto('/signin?returnTo=%2Fpocket')
  await signInWithForm(page, X)
  await page.waitForURL((url) => url.pathname === '/pocket')
  const x = await storedAccount(page)
  const xRefresh = await page.evaluate(
    (key) => localStorage.getItem(key),
    refreshKey()
  )

  await page.goto('/signin/reset')
  await expect.poll(() => wire.account(), { timeout: 15_000 }).toBe(x)
  await page.getByLabel('Email', { exact: true }).fill(Y.email)
  await page.getByRole('button', { name: 'Send a code' }).click()
  // The code goes by email, which a local backend does not send (the page
  // says so): a code that is not one sent stands in, entered through
  // "Have a code?". The order before it is the same.
  await page.getByRole('button', { name: 'Enter it' }).click()
  await page.getByLabel('Email', { exact: true }).fill(Y.email)
  await page.getByLabel('Code from the email').fill('00000000')
  await page.getByLabel('New password').fill('a new passphrase for this run')
  const from = wire.log.length
  await page.getByRole('button', { name: 'Change password' }).click()
  await expect(page.getByText('That code didn’t work.')).toBeVisible()

  const sent = wire.log.slice(from)
  const order = [
    sent.indexOf('action auth:signOut'),
    sent.indexOf('authenticate none'),
    sent.indexOf('action auth:signIn'),
  ]
  expect(
    order.every((at) => at >= 0),
    sent.join(', ')
  ).toBe(true)
  expect([...order].sort((p, q) => p - q)).toEqual(order)
  // The sign-out carried X's own session: nothing else was on the
  // connection before it.
  expect(
    wire.log
      .slice(0, from + order[0]!)
      .filter((s) => s.startsWith('authenticate '))
      .at(-1)
  ).toBe(`authenticate ${x}`)
  // Signed out here, and X's session ended on the server: its refresh
  // token renews nothing.
  expect(await storedAccount(page)).toBeNull()
  const renewed = await new ConvexHttpClient(CONVEX_URL!)
    .action(api.auth.signIn, { refreshToken: xRefresh! })
    .then(
      (result) => (result as { tokens?: Tokens | null }).tokens ?? null,
      () => null
    )
  expect(renewed).toBeNull()
})
