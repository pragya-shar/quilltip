/**
 * What leaves the browser, and what leaves the relay, in every consent state:
 * real browsers against a production build, with a stand-in backend and a
 * loopback receiver in the provider's place. No request leaves this machine.
 *
 *   1. Build with the same port and the state to check:
 *      NEXT_PUBLIC_CONVEX_URL=http://127.0.0.1:4639 \
 *        NEXT_PUBLIC_ANALYTICS_ENABLED=true bun run build
 *      (leave NEXT_PUBLIC_ANALYTICS_ENABLED unset for the build as hosted)
 *   2. PERF_CONVEX_PORT=4639 bun scripts/beta/analytics-consent-journey.ts on
 *      (or `off` for the build with the variable unset)
 *
 * `off` starts the app with a key on purpose: the build alone must keep every
 * page quiet, also in a browser that allowed analytics earlier.
 * JOURNEY_BROWSERS=chromium,webkit chooses the engines (both by default).
 * Cases run side by side, each in its own browser profile, and all of them
 * run; the exit code is 1 when any failed. Each visitor reaches the app through
 * a door of its own, which counts what arrives: a browser's own report leaves
 * out what a closing page still sends. "Nothing was sent" is only worth
 * something when the wait is long enough, so the run also fails when a page
 * view that should come took more than half of that wait.
 */
import { randomUUID } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  chromium,
  webkit,
  type Browser,
  type BrowserContext,
  type BrowserType,
  type Page,
} from '@playwright/test'
import { ANALYTICS_EVENTS } from '../../lib/analytics/config'
import {
  FIXTURE_ARTICLE_PATH,
  FIXTURE_SHARE_CODE,
  FIXTURE_SLUG,
  FIXTURE_WRITER,
} from '../perf/convex-fixture'
import { startFixtureBackend } from '../perf/fixture-backend'
import { launchProductionApp, type ProductionApp } from '../perf/production-app'
import {
  signInForJourney,
  type JourneyAccount,
} from './analytics-journey-account'

const CONVEX_PORT = Number(process.env.PERF_CONVEX_PORT ?? 3299)
const CONSENT_KEY = 'quilltip.analytics-consent'
const ID_KEY = 'quilltip.analytics-id'
const TEST_KEY = 'quilltip.analytics-test-browser'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** Long enough for the late consent code, its page view and page speed. */
const QUIET_MS = 1_200
/** Cases side by side in one engine; both engines run at once. */
const AT_ONCE = 3

const COUNTED: readonly (readonly [url: string, kind: string])[] = [
  ['/', '/'],
  [`${FIXTURE_ARTICLE_PATH}?ref=private-words#s-1`, '/[writer]/[article]'],
  [`/${FIXTURE_WRITER}`, '/[writer]'],
  ['/search?q=private-words', '/search'],
  ['/library', '/library'],
  ['/privacy', '/privacy'],
  ['/terms', '/terms'],
  ['/support', '/support'],
  ['/waitlist', '/waitlist'],
]
const NEVER_COUNTED = [
  '/you',
  '/pocket',
  '/shelf',
  '/write',
  '/write/a-draft-id',
  '/signin?returnTo=%2Fyou',
  '/signin/reset?code=private-code',
  '/contact#volunteer',
  `/p/${FIXTURE_SHARE_CODE}`,
  '/system',
  '/dashboard/wallet',
  '/dashboard/earnings',
  '/wallet/practice',
  '/ops/chain',
  '/no-such-writer',
  '/no-such-writer/no-such-article',
]
const ENGINES: Record<string, BrowserType> = { chromium, webkit }
/** Words that must never be in a request to the relay or the provider. */
const PRIVATE_WORDS = [
  FIXTURE_WRITER,
  FIXTURE_SLUG,
  'private-words',
  'private-code',
  'someone@example.test',
]

type Relayed = { headers: http.IncomingHttpHeaders; body: string }
type Sent = {
  at: number
  body: Record<string, unknown>
  raw: string
  headers: string
}

class CheckFailed extends Error {}
function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new CheckFailed(message)
}

/** The loopback receiver in the provider's place. */
async function startReceiver() {
  const received: Relayed[] = []
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    request.on('end', () => {
      received.push({
        headers: request.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      })
      response.writeHead(200).end()
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as AddressInfo
  return { server, received, host: `http://127.0.0.1:${port}` }
}

/**
 * One visitor's way to the app: passes everything on as it came and keeps what
 * is addressed to the relay, with the headers that were on the wire.
 */
async function openDoor(app: ProductionApp) {
  const sent: Sent[] = []
  const server = http.createServer((request, response) => {
    if (request.url?.split('?')[0] === '/api/analytics') {
      const at = Date.now()
      const chunks: Buffer[] = []
      request.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
      request.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        sent.push({
          at,
          raw,
          body: JSON.parse(raw || '{}') as Record<string, unknown>,
          headers: JSON.stringify(request.headers),
        })
      })
    }
    const inside = http.request(
      {
        host: '127.0.0.1',
        port: app.port,
        method: request.method,
        path: request.url,
        headers: request.headers,
      },
      (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers)
        answer.pipe(response)
      }
    )
    // A page that goes away drops its requests; that is no failure here.
    inside.on('error', () => response.destroy())
    request.on('error', () => inside.destroy())
    request.pipe(inside)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as AddressInfo
  return {
    sent,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => {
      server.closeAllConnections()
      server.close()
    },
  }
}
type Door = Awaited<ReturnType<typeof openDoor>>

type VisitorOptions = {
  /** Leaves the browser's own "driven by automation" mark in place. */
  automated?: boolean
  signals?: { doNotTrack?: string; globalPrivacyControl?: boolean }
  /** This browser allowed analytics before and holds an identifier. */
  allowedBefore?: boolean
  blockStorage?: boolean
  account?: JourneyAccount
}

/** One visitor's browser, recording which other hosts it tries to reach. */
async function visitor(
  browser: Browser,
  app: Door,
  options: VisitorOptions,
  id: string
) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    reducedMotion: 'reduce',
  })
  const outside = new Set<string>()
  const local = new Set([new URL(app.baseUrl).host, `127.0.0.1:${CONVEX_PORT}`])
  // Nothing but the app and the stand-in backend is ever reached.
  await context.route(
    (url) => /^https?:$/.test(url.protocol) && !local.has(url.host),
    (route) => {
      outside.add(new URL(route.request().url()).host)
      return route.abort()
    }
  )
  const session = options.account
    ? await signInForJourney(
        context,
        `http://127.0.0.1:${CONVEX_PORT}`,
        options.account
      )
    : undefined
  await context.addInitScript(
    ({ automated, signals, storage, blockStorage }) => {
      const say = (name: string, value: unknown) =>
        Object.defineProperty(Navigator.prototype, name, {
          configurable: true,
          get: () => value,
        })
      if (!automated) say('webdriver', false)
      if (signals?.doNotTrack) say('doNotTrack', signals.doNotTrack)
      if (signals?.globalPrivacyControl) say('globalPrivacyControl', true)
      if (blockStorage)
        Storage.prototype.setItem = () => {
          throw new DOMException('Full', 'QuotaExceededError')
        }
      else if (storage && !sessionStorage.getItem('journey-seeded')) {
        sessionStorage.setItem('journey-seeded', '1')
        for (const [key, value] of Object.entries(storage))
          localStorage.setItem(key, value)
      }
    },
    {
      ...options,
      storage: {
        ...session?.storage,
        ...(options.allowedBefore
          ? { [CONSENT_KEY]: 'granted', [ID_KEY]: id }
          : {}),
      },
    }
  )
  return { context, outside, session }
}

/**
 * Some pages send the visitor on by themselves, on a busy machine later than
 * the wait. A step that such a move interrupts is done again on the new page.
 */
async function steady<T>(page: Page, step: () => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries += 1) {
    try {
      return await step()
    } catch (error) {
      const moved =
        /ERR_ABORTED|interrupted by another navigation|context was destroyed/
      if (tries === 3 || !moved.test((error as Error).message)) throw error
      await page.waitForLoadState('load')
    }
  }
}
const stored = (page: Page, key: string) =>
  steady(page, () => page.evaluate((name) => localStorage.getItem(name), key))
const analyticsKeys = (page: Page) =>
  steady(page, () =>
    page.evaluate(() =>
      Object.keys(localStorage).filter((key) => /analytics/i.test(key))
    )
  )
const question = (page: Page) =>
  page.getByRole('heading', {
    name: /^(Allow analytics|Help us improve Quilltip)\?$/,
  })
const choiceLine = (page: Page) =>
  page.locator('.qt-resource__analytics p[role="status"]')

/** Opens a page and waits until the late consent code has had its time. */
async function open(page: Page, app: Door, url: string) {
  await steady(page, () =>
    page.goto(`${app.baseUrl}${url}`, { waitUntil: 'load' })
  )
  const loaded = Date.now()
  await page.waitForTimeout(QUIET_MS)
  return loaded
}

/** Another tab signs in, as the auth library stores it. */
const signInFrom = (tab: Page, session: Record<string, string>) =>
  tab.evaluate((entries) => {
    for (const [key, value] of Object.entries(entries))
      localStorage.setItem(key, value)
  }, session)
/** The session goes, as after a sign-out. */
const signOutFrom = (tab: Page) =>
  tab.evaluate(() => {
    for (const key of Object.keys(localStorage))
      if (key.startsWith('__convexAuth')) localStorage.removeItem(key)
  })
/** From now on this browser refuses every new value of `key` (null: any). */
const refuseNewValues = (key: string | null) => {
  const set = Storage.prototype.setItem
  Storage.prototype.setItem = function (name: string, value: string) {
    if (key === null || name === key)
      throw new DOMException('Full', 'QuotaExceededError')
    set.call(this, name, value)
  }
}

/** Fills this browser's storage to the last character. */
const fillStorage = () => {
  let text = ''
  let size = 1 << 22
  while (size > 0) {
    try {
      localStorage.setItem('filler', text + 'x'.repeat(size))
      text += 'x'.repeat(size)
    } catch {
      size = Math.floor(size / 2)
    }
  }
}

/** Follows a link inside the app, without a page load. */
async function follow(page: Page, href: string) {
  await page.evaluate((to) => {
    const link = [...document.querySelectorAll<HTMLAnchorElement>('a')].find(
      (a) => a.getAttribute('href') === to
    )
    if (!link) throw new Error(`No link to ${to} on ${location.pathname}`)
    link.click()
  }, href)
  await page.waitForURL((url) => url.pathname === href.split(/[?#]/)[0])
  await page.waitForTimeout(QUIET_MS)
}

/** Tells the page it was hidden, so waiting page-speed values are reported. */
async function hide(page: Page) {
  await steady(page, () =>
    page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden',
      })
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
    })
  )
  await page.waitForTimeout(300)
}

const allow = (page: Page) =>
  page.getByRole('button', { name: /^Allow( analytics)?$/ }).click()

function expectQuiet(sent: Sent[], when: string) {
  assert(
    sent.length === 0,
    `${when}: the browser sent ${sent.map((s) => s.raw).join(' ')}`
  )
}

/** Every request, on both hops, holds only what the privacy page names. */
function expectOnlyAllowed(sent: Sent[], received: Relayed[], id: string) {
  const kinds = new Set(COUNTED.map(([, kind]) => kind))
  for (const { body, raw, headers } of sent) {
    for (const key of Object.keys(body))
      assert(
        ['event', 'distinctId', 'path', 'properties'].includes(key),
        `the browser sent the field ${key}`
      )
    assert(
      (ANALYTICS_EVENTS as readonly unknown[]).includes(body.event),
      `the browser sent the event ${String(body.event)}`
    )
    assert(body.distinctId === id, 'the browser sent another identifier')
    assert(kinds.has(String(body.path)), `the browser sent ${raw}`)
    assert(!/"(cookie|referer|authorization)":/i.test(headers), headers)
  }
  for (const { body, headers } of received) {
    const event = JSON.parse(body) as {
      distinct_id: string
      properties: Record<string, unknown>
    }
    assert(event.distinct_id === id, 'the provider got another identifier')
    assert(event.properties.$ip === null, 'the provider got no empty $ip')
    assert(
      event.properties.$process_person_profile === false,
      'the provider may make a person profile'
    )
    for (const key of Object.keys(event.properties))
      assert(
        [
          '$ip',
          '$process_person_profile',
          '$current_url',
          '$pathname',
          'metric',
          'rating',
          'band',
          'route',
        ].includes(key),
        `the provider got the property ${key}`
      )
    for (const name of [
      'cookie',
      'referer',
      'origin',
      'x-forwarded-for',
      'x-real-ip',
    ])
      assert(!(name in headers), `the provider got the header ${name}`)
    assert(
      !/chrome|safari|webkit/i.test(headers['user-agent'] ?? ''),
      `the provider got the visitor's browser: ${headers['user-agent']}`
    )
  }
  const wire = JSON.stringify([sent.map((s) => s.raw), received])
  for (const word of PRIVATE_WORDS)
    assert(!wire.includes(word), `"${word}" left the browser`)
}

/** Runs the queued cases, a few at a time. */
async function runAll(queue: (() => Promise<void>)[]) {
  const next = async (): Promise<void> => {
    const job = queue.shift()
    if (!job) return
    await job()
    return next()
  }
  await Promise.all(Array.from({ length: AT_ONCE }, next))
}

async function main() {
  const state = process.argv[2]
  if (state !== 'on' && state !== 'off')
    throw new Error('Say which build this is: on or off')
  const engines = (process.env.JOURNEY_BROWSERS ?? 'chromium,webkit').split(',')
  const backend = startFixtureBackend(CONVEX_PORT)
  const { server: receiver, received, host } = await startReceiver()
  const env = {
    NEXT_PUBLIC_CONVEX_URL: `http://127.0.0.1:${CONVEX_PORT}`,
    ANALYTICS_REGION: 'eu',
    ANALYTICS_POSTHOG_KEY: 'phc_local_receiver_only',
    ANALYTICS_POSTHOG_HOST: host,
    ANALYTICS_ALLOW_LOOPBACK_HOST: 'true',
    VERCEL: '',
    ...(state === 'on' ? { NEXT_PUBLIC_ANALYTICS_ENABLED: 'true' } : {}),
  }
  const failures: string[] = []
  const sentIds = new Set<string>()
  let slowestView = 0
  let passed = 0
  /** Where the cases queued next will run. */
  let at: {
    engine: string
    browser: Browser
    app: ProductionApp
    queue: (() => Promise<void>)[]
  }

  /** Queues one case; it runs in a fresh browser profile. */
  function scenario(
    name: string,
    options: VisitorOptions,
    run: (at: {
      context: BrowserContext
      page: Page
      sent: Sent[]
      /** What reached the provider's place with an identifier sent here. */
      atProvider: () => Relayed[]
      id: string
      /** Reads of the signed-in account's own row so far. */
      reads: () => number
      /** What the browser stores when our test account signs in. */
      staff: Record<string, string>
      /** The same for an account that never answers. */
      unknown: Record<string, string>
      app: Door
    }) => Promise<string | void>
  ) {
    const { engine, browser, app, queue } = at
    queue.push(async () => {
      const id = randomUUID()
      const door = await openDoor(app)
      const { sent } = door
      const { context, outside, session } = await visitor(
        browser,
        door,
        options,
        id
      )
      const atProvider = () =>
        received.filter(({ body }) =>
          sent.some((s) => body.includes(String(s.body.distinctId)))
        )
      try {
        const page = await context.newPage()
        const note = await run({
          context,
          page,
          sent,
          atProvider,
          id,
          reads: () => session?.reads.count ?? 0,
          staff: session?.staff ?? {},
          unknown: session?.unknown ?? {},
          app: door,
        })
        assert(outside.size === 0, `reached ${[...outside].join(', ')}`)
        passed += 1
        console.log(`PASS ${engine} ${name}${note ? `: ${note}` : ''}`)
      } catch (error) {
        const why = (error as Error).message.split('\n')[0]
        failures.push(`${engine} ${name}: ${why}`)
        console.log(`FAIL ${engine} ${name}: ${why}`)
      } finally {
        const known = new Set(sent.map((s) => String(s.body.distinctId)))
        for (const one of known) sentIds.add(one)
        await context.close()
        door.close()
        if (sent.some((s) => !known.has(String(s.body.distinctId))))
          failures.push(`${engine} ${name}: sent as its last page closed`)
      }
    })
  }

  const everyPage = [...COUNTED.map(([url]) => url), ...NEVER_COUNTED]

  function offCases() {
    for (const [who, allowedBefore] of [
      ['a new visitor', false],
      ['a visitor who allowed it earlier', true],
    ] as const)
      scenario(
        `off, ${who}: no page asks or sends`,
        { allowedBefore },
        async ({ page, sent, app, id }) => {
          for (const url of everyPage) {
            await open(page, app, url)
            assert((await question(page).count()) === 0, `${url} asks`)
            expectQuiet(sent, url)
            // An earlier choice stays as it was, for when it counts again.
            if (allowedBefore)
              assert(
                (await stored(page, CONSENT_KEY)) === 'granted' &&
                  (await stored(page, ID_KEY)) === id,
                `${url} changed the earlier choice`
              )
            if (!allowedBefore)
              assert((await analyticsKeys(page)).length === 0, `${url} stored`)
          }
          await hide(page)
          expectQuiet(sent, 'after the page was hidden')
          return `${everyPage.length} pages, 0 requests`
        }
      )
    scenario(
      'off, a request sent by hand goes no further',
      {},
      async ({ page, app, id, atProvider }) => {
        await open(page, app, '/')
        const status = await page.evaluate(async (id) => {
          const answer = await fetch('/api/analytics', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              event: '$pageview',
              distinctId: id,
              path: '/',
            }),
          })
          return answer.status
        }, id)
        assert(status === 204, `the relay answered ${status}`)
        assert(atProvider().length === 0, 'the provider got an event')
        return 'relay 204, provider 0'
      }
    )
  }

  function onCases() {
    accountCases()
    scenario(
      'before a choice nothing is stored or sent',
      {},
      async ({ page, sent, app }) => {
        const asked: string[] = []
        for (const url of everyPage) {
          await open(page, app, url)
          if (await question(page).count()) asked.push(url.split(/[?#]/)[0]!)
          assert(
            (await analyticsKeys(page)).length === 0,
            `${url} stored ${await analyticsKeys(page)}`
          )
          expectQuiet(sent, url)
        }
        await hide(page)
        expectQuiet(sent, 'after the page was hidden')
        const mayAsk = [
          '/',
          FIXTURE_ARTICLE_PATH,
          `/${FIXTURE_WRITER}`,
          '/library',
          '/terms',
          '/support',
          '/waitlist',
        ]
        assert(
          JSON.stringify(asked) === JSON.stringify(mayAsk),
          `asked on ${asked.join(' ')}`
        )
        return `${everyPage.length} pages, 0 requests, asked on ${asked.length}`
      }
    )

    scenario(
      '"No thanks" stores the refusal only',
      {},
      async ({ page, sent, app }) => {
        await open(page, app, FIXTURE_ARTICLE_PATH)
        await page.getByRole('button', { name: 'No thanks' }).click()
        for (const [url] of COUNTED) {
          await open(page, app, url)
          assert((await question(page).count()) === 0, `${url} asks again`)
        }
        await hide(page)
        assert((await stored(page, CONSENT_KEY)) === 'denied', 'not stored')
        assert((await stored(page, ID_KEY)) === null, 'an identifier exists')
        expectQuiet(sent, 'after "No thanks"')
      }
    )

    scenario(
      '"Allow" sends page kinds only, on both hops',
      {},
      async ({ page, sent, atProvider, app }) => {
        await page.context().addCookies([
          {
            name: 'session',
            value: 'private-words',
            url: app.baseUrl,
            httpOnly: true,
          },
        ])
        await open(page, app, COUNTED[1]![0])
        assert((await stored(page, ID_KEY)) === null, 'an identifier exists')
        await allow(page)
        await page.waitForTimeout(QUIET_MS)
        const id = await stored(page, ID_KEY)
        assert(id && UUID.test(id), `identifier ${id}`)
        await hide(page)
        for (const [url, kind] of COUNTED) {
          const before = sent.length
          const loaded = await open(page, app, url)
          assert((await question(page).count()) === 0, `${url} asks again`)
          const views = sent
            .slice(before)
            .filter((s) => s.body.event === '$pageview')
          for (const { at } of views)
            slowestView = Math.max(slowestView, at - loaded)
          assert(
            views.length === 1 && views[0]!.body.path === kind,
            `${url}: ${JSON.stringify(views.map((v) => v.body.path))}`
          )
          await hide(page)
        }
        const relayed = atProvider()
        expectOnlyAllowed(sent, relayed, id)
        assert(
          relayed.length === sent.length,
          `sent ${sent.length}, provider ${relayed.length}`
        )
        return `${sent.length} sent, ${relayed.length} at the provider`
      }
    )

    scenario(
      'after "Allow" no private page or missing page is counted',
      { allowedBefore: true },
      async ({ page, sent, atProvider, app, id }) => {
        for (const url of NEVER_COUNTED) {
          const before = sent.length
          await open(page, app, url)
          const landed = new URL(page.url()).pathname
          const wanted = url.split(/[?#]/)[0]!
          // A redirect to a public page may count that page, never this one.
          if (landed === wanted)
            assert(sent.length === before, `${url}: ${sent.at(-1)?.raw}`)
          await hide(page)
        }
        expectOnlyAllowed(sent, atProvider(), id)
        return `${NEVER_COUNTED.length} pages`
      }
    )

    scenario(
      'moving inside the app keeps private pages out',
      { allowedBefore: true },
      async ({ page, sent, app }) => {
        await open(page, app, '/support')
        const before = sent.length
        await follow(page, '/contact')
        await hide(page)
        assert(sent.length === before, `/contact: ${sent.at(-1)?.raw}`)
      }
    )

    scenario(
      'turning it off erases the identifier and stops at once',
      { allowedBefore: true },
      async ({ page, sent, app, id }) => {
        await open(page, app, '/privacy')
        await page.getByRole('button', { name: 'Turn analytics off' }).click()
        const before = sent.length
        assert(
          (await stored(page, ID_KEY)) === null,
          'the identifier is still there'
        )
        await hide(page)
        for (const [url] of COUNTED) await open(page, app, url)
        assert(sent.length === before, `sent ${sent.at(-1)?.raw}`)
        await open(page, app, '/privacy')
        await allow(page)
        await open(page, app, '/')
        const next = await stored(page, ID_KEY)
        assert(next && next !== id, 'the old identifier came back')
      }
    )

    scenario(
      'turning it off holds when the browser has no room for the refusal',
      { allowedBefore: true },
      async ({ page, sent, app }) => {
        await open(page, app, '/privacy')
        await page.evaluate(refuseNewValues, null)
        await page.getByRole('button', { name: 'Turn analytics off' }).click()
        const before = sent.length
        const line = await choiceLine(page).innerText()
        assert(!/is on for/.test(line), `the page still says "${line}"`)
        await hide(page)
        for (const [url] of COUNTED) await open(page, app, url)
        assert(sent.length === before, `then sent ${sent.at(-1)?.raw}`)
        assert((await stored(page, ID_KEY)) === null, 'an identifier exists')
      }
    )

    scenario(
      'turning it off in one tab reaches the other tab',
      { allowedBefore: true },
      async ({ context, page, sent, app }) => {
        const other = await context.newPage()
        await open(page, app, '/privacy')
        await open(other, app, '/privacy')
        assert(
          /is on for/.test(await choiceLine(other).innerText()),
          'the other tab never said on'
        )
        await page.getByRole('button', { name: 'Turn analytics off' }).click()
        const before = sent.length
        await page.waitForTimeout(QUIET_MS)
        await hide(other)
        assert(sent.length === before, `the other tab sent ${sent.at(-1)?.raw}`)
        const line = await choiceLine(other).innerText()
        assert(/is off for/.test(line), `the other tab still says "${line}"`)
      }
    )

    scenario(
      'a tab that slept through it reads the choice when it wakes',
      { allowedBefore: true },
      async ({ page, app }) => {
        await open(page, app, '/privacy')
        assert(/is on for/.test(await choiceLine(page).innerText()), 'not on')
        // As another tab stores it; this page hears no storage event.
        await page.evaluate(
          (key) => localStorage.setItem(key, 'denied'),
          CONSENT_KEY
        )
        await page.evaluate(() =>
          document.dispatchEvent(
            new Event('visibilitychange', { bubbles: true })
          )
        )
        await page.waitForTimeout(300)
        const line = await choiceLine(page).innerText()
        assert(/is off for/.test(line), `it still says "${line}"`)
        assert((await stored(page, ID_KEY)) === null, 'an identifier exists')
      }
    )

    scenario(
      'a refusal in one tab takes the question from the other',
      {},
      async ({ context, page, app }) => {
        const other = await context.newPage()
        await open(page, app, '/')
        await open(other, app, '/terms')
        assert(
          (await question(other).count()) === 1,
          'the other tab never asked'
        )
        await page.getByRole('button', { name: 'No thanks' }).click()
        await page.waitForTimeout(QUIET_MS)
        assert(
          (await question(other).count()) === 0,
          'the other tab still asks'
        )
      }
    )

    for (const [name, signals] of [
      ['Do Not Track', { doNotTrack: '1' }],
      ['Global Privacy Control', { globalPrivacyControl: true }],
    ] as const)
      scenario(
        `${name} wins over an earlier "Allow"`,
        { signals, allowedBefore: true },
        async ({ page, sent, app }) => {
          for (const [url] of COUNTED) {
            await open(page, app, url)
            assert((await question(page).count()) === 0, `${url} asks`)
          }
          await hide(page)
          assert((await stored(page, ID_KEY)) === null, 'an identifier exists')
          expectQuiet(sent, name)
        }
      )

    scenario(
      'a browser that cannot store the choice sends nothing',
      { blockStorage: true },
      async ({ page, sent, app }) => {
        await open(page, app, '/terms')
        await allow(page)
        await open(page, app, '/')
        await hide(page)
        expectQuiet(sent, 'with storage blocked')
      }
    )

    scenario(
      'an automated browser is never counted or asked',
      { automated: true, allowedBefore: true },
      async ({ page, sent, app }) => {
        assert(
          await page.evaluate(() => navigator.webdriver),
          'this browser hides that it is automated'
        )
        for (const [url] of COUNTED) await open(page, app, url)
        await hide(page)
        expectQuiet(sent, 'automated')
        assert((await stored(page, ID_KEY)) === null, 'an identifier exists')
        await page.evaluate(() => localStorage.clear())
        await open(page, app, '/')
        assert((await question(page).count()) === 0, 'it was asked')
      }
    )
  }

  function accountCases() {
    scenario(
      'a signed-in reader is counted, with one account read a page load',
      { account: 'reader', allowedBefore: true },
      async ({ page, sent, atProvider, app, id, reads }) => {
        await open(page, app, '/')
        assert(reads() === 1, `${reads()} reads on one page load`)
        await follow(page, '/search')
        assert(reads() === 1, `${reads()} reads after moving on`)
        const kinds = sent
          .filter((s) => s.body.event === '$pageview')
          .map((s) => s.body.path)
        assert(kinds.join() === '/,/search', `page views: ${kinds.join()}`)
        expectOnlyAllowed(sent, atProvider(), id)
        assert(!JSON.stringify(sent).includes('journey'), 'the account left')
      }
    )
    scenario(
      'before "Allow" a signed-in page makes no read for analytics',
      { account: 'reader' },
      async ({ page, sent, app, reads }) => {
        await open(page, app, '/')
        assert(reads() === 0, `${reads()} reads`)
        expectQuiet(sent, 'before a choice')
      }
    )
    scenario(
      'a test account is never counted, also after sign-out',
      { account: 'test account', allowedBefore: true },
      async ({ page, sent, app }) => {
        for (const [url] of COUNTED) await open(page, app, url)
        await hide(page)
        expectQuiet(sent, 'with a test account')
        assert((await stored(page, ID_KEY)) === null, 'an identifier exists')
        await open(page, app, '/privacy')
        const line = await choiceLine(page).innerText()
        assert(/is off for/.test(line), `the privacy page says "${line}"`)
        await signOutFrom(page)
        await open(page, app, '/terms')
        expectQuiet(sent, 'after sign-out')
      }
    )
    scenario(
      'a test account that signs in from another tab stops the count in both',
      { account: 'reader', allowedBefore: true },
      async ({ context, page, sent, app, staff }) => {
        await open(page, app, '/support')
        const other = await context.newPage()
        await open(other, app, '/terms')
        assert(sent.length > 0, 'the reader was not counted before')
        await signInFrom(other, staff)
        const before = sent.length
        await hide(other)
        // The first tab hears of the change and loads itself again.
        await page.waitForTimeout(2 * QUIET_MS)
        await hide(page)
        for (const tab of [page, other]) await open(tab, app, '/')
        assert(sent.length === before, `then sent ${sent.at(-1)?.raw}`)
        assert((await stored(page, ID_KEY)) === null, 'an identifier exists')
        await open(other, app, '/privacy')
        const line = await choiceLine(other).innerText()
        assert(/is off for/.test(line), `the privacy page says "${line}"`)
      }
    )
    scenario(
      'a test account whose mark finds no room leaves no permission behind',
      { account: 'test account', allowedBefore: true },
      async ({ page, sent, app }) => {
        await page.addInitScript(refuseNewValues, TEST_KEY)
        await open(page, app, '/terms')
        await signOutFrom(page)
        await open(page, app, '/support')
        await hide(page)
        expectQuiet(sent, 'after sign-out')
        assert((await stored(page, ID_KEY)) === null, 'an identifier exists')
        assert((await stored(page, TEST_KEY)) === null, 'the mark found room')
      }
    )
    scenario(
      'a test account is marked in a browser whose storage is full',
      { account: 'test account', allowedBefore: true },
      async ({ page, sent, app }) => {
        // Not a page of the app: nothing has read the account yet.
        await page.goto(`${app.baseUrl}/robots.txt`)
        await page.evaluate(fillStorage)
        const full = await page.evaluate(() => {
          try {
            localStorage.setItem('one-more', '1')
            return false
          } catch {
            return true
          }
        })
        assert(full, 'the storage is not full')
        assert((await stored(page, CONSENT_KEY)) === 'granted', 'no choice')
        await open(page, app, '/terms')
        assert((await stored(page, TEST_KEY)) === '1', 'the mark is missing')
        assert((await stored(page, ID_KEY)) === null, 'an identifier exists')
        await signOutFrom(page)
        await open(page, app, '/support')
        assert((await question(page).count()) === 0, 'it is asked again')
        await hide(page)
        expectQuiet(sent, 'after sign-out')
      }
    )
    scenario(
      'another account that has not answered yet is not counted in either tab',
      { account: 'reader', allowedBefore: true },
      async ({ context, page, sent, app, unknown }) => {
        await open(page, app, '/support')
        const other = await context.newPage()
        await open(other, app, '/terms')
        assert(sent.length > 0, 'the reader was not counted before')
        await signInFrom(other, unknown)
        const before = sent.length
        await hide(other)
        // The first tab hears of the change and loads itself again.
        await page.waitForTimeout(2 * QUIET_MS)
        await hide(page)
        for (const tab of [page, other]) await open(tab, app, '/')
        assert(sent.length === before, `then sent ${sent.at(-1)?.raw}`)
        const kept = await stored(page, CONSENT_KEY)
        assert(kept === 'granted', `the choice became ${kept}`)
      }
    )
    scenario(
      'an account that never answers is not counted, and nothing is kept',
      { account: 'no answer', allowedBefore: true },
      async ({ page, sent, app }) => {
        await open(page, app, '/')
        await page.waitForTimeout(5_500)
        await hide(page)
        expectQuiet(sent, 'without an answer')
        const kept = await stored(page, CONSENT_KEY)
        assert(kept === 'granted', `the choice became ${kept}`)
      }
    )
  }

  function noKeyCases() {
    scenario(
      'without a server key no page asks or sends',
      { allowedBefore: true },
      async ({ page, sent, app }) => {
        for (const [url] of COUNTED) {
          await open(page, app, url)
          assert((await question(page).count()) === 0, `${url} asks`)
        }
        await hide(page)
        expectQuiet(sent, 'without a key')
      }
    )
  }

  /** Queues `cases` in every engine and runs them all against one app. */
  async function against(env: Record<string, string>, cases: () => void) {
    const server = await launchProductionApp({ backend, env })
    const browsers: Browser[] = []
    try {
      await Promise.all(
        engines.map(async (engine) => {
          const browser = await ENGINES[engine]!.launch()
          browsers.push(browser)
          console.log(`${engine} ${browser.version()}, build ${state}`)
          at = { engine, browser, app: server, queue: [] }
          const { queue } = at
          cases()
          await runAll(queue)
        })
      )
    } finally {
      await Promise.all(browsers.map((browser) => browser.close()))
      server.kill()
    }
  }

  try {
    await against(env, state === 'on' ? onCases : offCases)
    if (state === 'on')
      await against({ ...env, ANALYTICS_POSTHOG_KEY: '' }, noKeyCases)
  } finally {
    for (const server of [backend, receiver]) {
      server.closeAllConnections()
      server.close()
    }
  }
  const strays = received.filter(
    ({ body }) =>
      !sentIds.has((JSON.parse(body) as { distinct_id: string }).distinct_id)
  )
  if (strays.length > 0) failures.push(`${strays.length} unexplained events`)
  if (state === 'on') {
    console.log(`slowest page view: ${slowestView} of ${QUIET_MS} ms`)
    if (slowestView > QUIET_MS / 2)
      failures.push('the wait is too short to prove that nothing was sent')
  }
  console.log(`\n${passed} passed, ${failures.length} failed`)
  for (const failure of failures) console.log(`- ${failure}`)
  if (failures.length > 0) process.exitCode = 1
}

await main()
