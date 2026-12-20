// Public reading without scripts (#428): a reader whose scripts never run can
// still find and read a public article. Runs against a production build with
// the fixture backend of perf:budget; needs no secrets.
//
//   NEXT_PUBLIC_CONVEX_URL=http://127.0.0.1:3299 bun run build
//   bun run perf:no-script-reading
//
// In Chromium and WebKit, at 375 px, with JavaScript disabled and with every
// /_next/static script blocked:
// - the home page shows a link to the article list;
// - the list shows a link named after the article, and following it by
//   native navigation shows the article's title and prose;
// - the writer's page shows the writer and a link to the article;
// - the sign-in pages (/signin, its reset page, and the older /login,
//   /register and /reset-password that redirect there) say that signing in
//   needs JavaScript with JavaScript off, and show the form with scripts
//   blocked (an inline script holds a press until they load);
// - an unpublished article, an unknown article and an unknown writer answer
//   404 and show no article text, and no public list names the unpublished
//   article;
// - with scripts on, a signed-in section sends a signed-out reader to sign in;
//   a page a package lists in signedOutLanding instead ends on that
//   package's page, which offers a plain link to sign in, scripts on and off.
// The assertions use roles, link targets and visible text only, never class
// names or file paths, so the same check can run against redesigned pages:
// change READING below.
//
// Each page is waited for to its DOMContentLoaded and its own heading or
// link, never its load event: with JavaScript off, WebKit can commit a page
// whose cancelled font requests leave it with no load event (#686). The run
// ends at the first failed step, a page that does not open included, and
// reports every failure collected up to it by name.

import { chromium, webkit, type Browser, type Page } from '@playwright/test'
import {
  FIXTURE_ARTICLE_PATH,
  FIXTURE_DRAFT,
  FIXTURE_WRITER,
} from './convex-fixture'
import { startFixtureBackend } from './fixture-backend'
import { fixtureBackendPort, startProductionApp } from './production-app'
import { SIGNED_OUT_LANDING } from './routes'

import type { WayHome } from './routes/types'

export type { WayHome }

/** The way-home locator of READING on a page. */
export function wayHomeOn(page: Page, wayHome: WayHome) {
  const scope = wayHome.within ? page.getByRole(wayHome.within) : page
  return scope.getByRole(wayHome.role, { name: wayHome.name, exact: true })
}

/** The public reading routes and what a reader must see on them. */
export const READING = {
  home: '/',
  /** Today (`/`) lists the articles: its opening and More to read link to
   * them ("Read more: {title}"); the old list at /articles redirects here. */
  list: '/',
  writer: `/${FIXTURE_WRITER}`,
  writerName: 'Fixture Writer',
  article: FIXTURE_ARTICLE_PATH,
  articleTitle: 'The Lamp on Orchard Street',
  /** A sentence from the article's body. */
  prose: 'came on every evening at a quarter past six',
  /** An unpublished article of the writer: its URL answers 404. */
  draft: {
    path: `/${FIXTURE_WRITER}/${FIXTURE_DRAFT.slug}`,
    title: FIXTURE_DRAFT.title,
    text: FIXTURE_DRAFT.text,
  },
  /** Paths that must answer 404 with no article text. */
  unreachable: [
    `/${FIXTURE_WRITER}/no-such-article`,
    '/no-such-writer-428',
    '/no-such-writer-428/no-such-article',
  ],
  /** Sign-in pages and the older addresses that redirect to them. */
  authPages: [
    '/signin',
    '/signin/reset',
    '/login',
    '/register',
    '/reset-password',
  ],
  /** What a sign-in page says with JavaScript off: signing in cannot work
   * without it, and the page says so instead of showing a dead form. */
  authNeedsScript: /needs JavaScript/,
  /**
   * How a reader finds the way home on a public page at 375 px without
   * scripts: a role and accessible name, inside an optional landmark. v2:
   * the header's wordmark link.
   */
  wayHome: {
    within: 'banner',
    role: 'link',
    name: 'Quilltip home',
  } as WayHome,
  /**
   * A signed-in section and where it sends a signed-out reader. The redirect
   * runs in the browser, so this one load has scripts on.
   */
  signedIn: {
    // /dashboard is a package's landing (signedOutLanding); /dashboard/stats
    // still ends at sign-in, so both kinds are checked.
    paths: ['/dashboard', '/dashboard/stats'],
    signInPath: '/signin',
  },
}

const CONVEX_PORT = fixtureBackendPort()
/**
 * The app's address: the app this check starts, or PERF_BASE_URL when it
 * starts none. Set once the app reports its port.
 */
let BASE_URL = process.env.PERF_BASE_URL ?? ''
const ENGINES = (process.env.PERF_READING_ENGINES ?? 'chromium,webkit').split(
  ','
)

type Mode = 'javascript off' | 'scripts blocked'

/** The step that failed first: the run ends there (#686). */
class StepFailed extends Error {}

/** Records a failed step and ends the run at it. */
function failStep(failures: string[], line: string): never {
  failures.push(line)
  throw new StepFailed(line)
}

/** How long a page may take to reach DOMContentLoaded. */
const OPEN_TIMEOUT_MS = 15_000

/** Opens a path to its DOMContentLoaded; a page that does not open is a failed step. */
async function open(page: Page, path: string, fail: (what: string) => never) {
  try {
    await page.goto(BASE_URL + path, {
      waitUntil: 'domcontentloaded',
      timeout: OPEN_TIMEOUT_MS,
    })
  } catch (error) {
    fail(`${path} did not open: ${firstLine(error)}`)
  }
}

function firstLine(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).split(
    '\n'
  )[0]!
}

async function newPage(browser: Browser, mode: Mode): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    javaScriptEnabled: mode !== 'javascript off',
  })
  if (mode === 'scripts blocked')
    await context.route(/\/_next\/static\/.*\.js(\?|$)/, (route) =>
      route.abort()
    )
  return context.newPage()
}

/** Visible within 2 s (no script needed: the HTML must already show it). */
// The first visible match: a header title shown only after a scroll may
// come first in the page.
const shown = (locator: ReturnType<Page['locator']>) =>
  locator
    .filter({ visible: true })
    .first()
    .waitFor({ state: 'visible', timeout: 2000 })
    .then(() => true)
    .catch(() => false)

async function check(
  page: Page,
  failures: string[],
  label: string,
  mode: Mode
) {
  const fail = (what: string) => failStep(failures, `${label}: ${what}`)

  // A home that is not itself the list links to it.
  if (READING.home !== READING.list) {
    await open(page, READING.home, fail)
    if (!(await shown(page.locator(`a[href="${READING.list}"]`))))
      fail(`${READING.home} shows no link to ${READING.list}`)
  }

  await open(page, READING.list, fail)
  const articleLink = page.getByRole('link', { name: READING.articleTitle })
  if (!(await shown(articleLink))) {
    fail(`${READING.list} shows no link named "${READING.articleTitle}"`)
  } else {
    await articleLink
      .first()
      .click({ timeout: 10_000 })
      .catch((error: unknown) =>
        fail(`the article link could not be followed: ${firstLine(error)}`)
      )
    await page
      .waitForURL((url) => url.pathname === READING.article, {
        timeout: 20_000,
        waitUntil: 'domcontentloaded',
      })
      .catch(() => {})
    if (new URL(page.url()).pathname !== READING.article)
      fail(`following the article link did not open ${READING.article}`)
  }

  await open(page, READING.article, fail)
  if (
    !(await shown(
      page.getByRole('heading', { level: 1, name: READING.articleTitle })
    ))
  )
    fail(`${READING.article} shows no heading "${READING.articleTitle}"`)
  if (!(await shown(page.getByText(READING.prose))))
    fail(`${READING.article} shows no prose ("${READING.prose}")`)

  await open(page, READING.writer, fail)
  if (
    !(await shown(
      page.getByRole('heading', { level: 1, name: READING.writerName })
    ))
  )
    fail(`${READING.writer} shows no heading "${READING.writerName}"`)
  if (!(await shown(page.getByRole('link', { name: READING.articleTitle }))))
    fail(`${READING.writer} shows no link named "${READING.articleTitle}"`)

  const scriptsOff = mode === 'javascript off'
  for (const path of READING.authPages) {
    await open(page, path, fail)
    if (!new URL(page.url()).pathname.startsWith('/signin'))
      fail(`${path} ended at ${new URL(page.url()).pathname}, not sign-in`)
    if (scriptsOff) {
      if (!(await shown(page.getByText(READING.authNeedsScript))))
        fail(`${path} does not say that signing in needs JavaScript`)
      if (await page.getByRole('textbox').first().isVisible())
        fail(`${path} shows a form that cannot work without JavaScript`)
    } else if (!(await shown(page.getByRole('textbox'))))
      fail(`${path} shows no form field`)
  }
}

type Landing = (typeof SIGNED_OUT_LANDING)[number]

/**
 * A protected old page that ends, for a signed-out reader, on a package's
 * page that offers sign-in itself: with scripts on and with JavaScript off,
 * the visit ends at `endsAt`, `main` holds the sign-in link back to it and
 * no money, and with no script following the link opens the sign-in page,
 * which says signing in needs JavaScript.
 */
async function checkLanding(
  browser: Browser,
  landing: Landing,
  failures: string[]
) {
  const signIn = READING.signedIn.signInPath
  const href = `${signIn}?returnTo=${encodeURIComponent(landing.endsAt)}`
  for (const scripts of [true, false]) {
    const label = `${landing.path}, signed out, scripts ${scripts ? 'on' : 'off'}`
    const fail = (what: string) => failStep(failures, `${label}: ${what}`)
    const context = await browser.newContext({ javaScriptEnabled: scripts })
    try {
      const page = await context.newPage()
      await open(page, landing.path, fail)
      await page
        .waitForURL((url) => url.pathname === landing.endsAt, {
          timeout: 15_000,
          waitUntil: 'domcontentloaded',
        })
        .catch(() => {})
      const reached = new URL(page.url()).pathname
      console.log(`${label} -> ${reached}`)
      if (reached !== landing.endsAt)
        fail(`ended at ${reached}, expected ${landing.endsAt}`)
      const main = page.getByRole('main')
      const link = main.getByRole('link', {
        name: landing.signInLink,
        exact: true,
      })
      if (!(await shown(link)))
        fail(`main shows no link named "${landing.signInLink}"`)
      const target = await link.first().getAttribute('href')
      if (target !== href)
        fail(`the sign-in link goes to ${target}, expected ${href}`)
      if (/\$\s?\d/.test(await main.innerText()))
        fail('main shows a money figure')
      if (scripts) continue
      await link
        .first()
        .click({ timeout: 10_000 })
        .catch((error: unknown) =>
          fail(`the sign-in link could not be followed: ${firstLine(error)}`)
        )
      await page
        .waitForURL((url) => url.pathname === signIn, {
          timeout: 15_000,
          waitUntil: 'domcontentloaded',
        })
        .catch(() => {})
      const after = new URL(page.url())
      if (after.pathname !== signIn)
        fail(`following the sign-in link ended at ${after.pathname}`)
      else if (!(await shown(page.getByText(READING.authNeedsScript))))
        fail(`${signIn} does not say that signing in needs JavaScript`)
    } finally {
      await context.close()
    }
  }
}

async function main() {
  const backend = startFixtureBackend(CONVEX_PORT)
  const app = await startProductionApp({ portVar: 'PERF_APP_PORT', backend })
  if (app) BASE_URL = app.baseUrl
  const failures: string[] = []
  try {
    // Guards: no article text on a draft or unknown path, and a 404.
    for (const path of [READING.draft.path, ...READING.unreachable]) {
      const response = await fetch(BASE_URL + path, { redirect: 'manual' })
      const body = await response.text()
      if (response.status !== 404)
        failStep(failures, `${path}: status ${response.status}, expected 404`)
      if (
        body.includes(READING.prose) ||
        body.includes(READING.articleTitle) ||
        body.includes(READING.draft.title) ||
        body.includes(READING.draft.text)
      )
        failStep(failures, `${path}: the response contains article text`)
    }
    // Guard: the draft is in no public list.
    for (const path of [READING.home, READING.list, READING.writer]) {
      const body = await (await fetch(BASE_URL + path)).text()
      if (
        body.includes(READING.draft.title) ||
        body.includes(READING.draft.path)
      )
        failStep(
          failures,
          `${path}: the response names the unpublished article`
        )
    }
    // Guard: each signed-in section sends a signed-out reader to sign in,
    // or, for a page a package lists, to that package's page, which offers
    // sign-in itself (signedOutLanding).
    for (const path of READING.signedIn.paths) {
      const landing = SIGNED_OUT_LANDING.find((entry) => entry.path === path)
      const browser = await chromium.launch()
      try {
        if (landing) {
          await checkLanding(browser, landing, failures)
          continue
        }
        const page = await browser.newPage()
        const fail = (what: string) =>
          failStep(failures, `${path}, signed out: ${what}`)
        await open(page, path, fail)
        await page
          .waitForURL((url) => url.pathname === READING.signedIn.signInPath, {
            timeout: 15_000,
            waitUntil: 'domcontentloaded',
          })
          .catch(() => {})
        const reached = new URL(page.url()).pathname
        console.log(`signed out ${path} -> ${reached}`)
        if (reached !== READING.signedIn.signInPath)
          fail(`ended at ${reached}, expected ${READING.signedIn.signInPath}`)
      } finally {
        await browser.close()
      }
    }
    for (const name of ENGINES) {
      const browser = await (name === 'webkit' ? webkit : chromium).launch()
      try {
        for (const mode of ['javascript off', 'scripts blocked'] as Mode[]) {
          const page = await newPage(browser, mode)
          try {
            await check(page, failures, `${name}, ${mode}`, mode)
            console.log(`${name.padEnd(9)} ${mode.padEnd(16)} reads`)
          } catch (error) {
            console.log(`${name.padEnd(9)} ${mode.padEnd(16)} FAILS`)
            throw error
          } finally {
            await page.context().close()
          }
        }
      } finally {
        await browser.close()
      }
    }
  } catch (error) {
    // A failed step is already recorded; anything else that stopped the run
    // is reported with the failures collected before it.
    if (!(error instanceof StepFailed))
      failures.push(`the check stopped: ${firstLine(error)}`)
  } finally {
    app?.kill()
    backend.closeAllConnections()
    backend.close()
  }
  if (failures.length > 0) {
    console.error(
      `\nNo-script reading check failed (the run ended at the first failed step):\n- ${failures.join('\n- ')}`
    )
    process.exit(1)
  }
  console.log('\nNo-script reading check passed.')
  process.exit(0)
}

if (import.meta.main) await main()
