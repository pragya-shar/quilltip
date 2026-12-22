import { NextRequest, NextResponse } from 'next/server'
import { api } from '@/convex/_generated/api'
import { atHandleRedirect } from '@/lib/routing/atHandle'
import { publicContentPath } from '@/lib/routing/publicContentPath'
import { redirectFor } from '@/lib/routing/redirects'
import {
  buildContentSecurityPolicy,
  createNonce,
  NONCE_HEADER,
} from '@/lib/security/contentSecurityPolicy'
import { PUBLIC_READ_TIMEOUT_MS } from '@/lib/seo/publicReadTimeout'
import {
  ARTICLE_ROUTE_HEADER,
  formatArticleRoute,
  formatWriterRoute,
} from '@/lib/seo/articleRoute'
import {
  countsAsOutage,
  publicQueryUntil,
  ReadTimeout,
} from '@/lib/seo/publicQuery'
import { oneReadAtATime } from '@/lib/seo/oneReadAtATime'
import { readingListState } from '@/lib/seo/readingListState'
import {
  READ_DEADLINE_HEADER,
  REQUEST_READ_BUDGET_MS,
  formatReadDeadline,
} from '@/lib/seo/readDeadline'
import { outageBodyFor, outagePathKind } from '@/lib/outage/outageBody'
import {
  OUTAGE_RETRY_AFTER_SECONDS,
  outageContentSecurityPolicy,
} from '@/lib/outage/outageHtml'

const ROUTE_CHECK_TIMEOUT_MS = PUBLIC_READ_TIMEOUT_MS

// A writer page's name and article titles repaint when these typefaces arrive,
// which sets the largest paint on slow phones. The stylesheet only reveals them
// after the content renders, so send them with the response, before the HTML
// is parsed. Only while that page serves the route: next.config.ts reads the
// route tree at build (lib/routing/legacyWriterPage.ts), so the preloads stop
// by themselves when the shell's writer page replaces it.
const LEGACY_WRITER_PAGE = process.env.QUILLTIP_LEGACY_WRITER_PAGE !== '0'
const WRITER_PAGE_FONT_PRELOADS = [
  '</prototype/fonts/library-syne.woff2>; rel=preload; as=font; type="font/woff2"; crossorigin',
  '</prototype/fonts/library-alegreya.woff2>; rel=preload; as=font; type="font/woff2"; crossorigin',
].join(', ')

type RouteCheck =
  | { kind: 'found'; version?: string }
  | { kind: 'missing' }
  | { kind: 'moved'; username: string }
  // /articles: the backend answered its list state.
  | { kind: 'list' }
  // The check and its retry failed, or an outage is remembered
  // (noteFailedCheck).
  | { kind: 'outage' }

/**
 * Outage memory, per server instance (#609). Once a failed check is
 * remembered (noteFailedCheck), every public reading request answers 503 at
 * once, with no backend read, until this time. The proxy cannot tell a
 * prefetch from a document load (Next.js removes the flight headers before
 * it runs), so this bounds an outage to one two-limit check per 5 s however
 * many links are prefetched.
 *
 * Only a failed check sets it (noteFailedCheck); a 503 served from it never
 * renews it. After it expires the next request checks again, and the first
 * good answer ends the outage. The cost: one failed check on one path makes
 * this instance answer 503 on every checked path for up to 5 s. The 503
 * response itself is `no-store`.
 */
const OUTAGE_MEMORY_MS = 5000
let outageUntil = 0

/**
 * A check that failed by time limits only, with no network error and no
 * 5xx, is what a backend shows for a moment after a push (its first reads
 * load new code). Alone it answers its own request 503 but is not
 * remembered. A second one is: a check that started after a failed check
 * was noted, and failed within this window of it. Checks that ran at the
 * same time (two readers right after a push) fail as one event, and a
 * backend that only hangs is remembered from the next round of checks.
 * While the outage is remembered, every failed check renews it, as before.
 */
const TIMEOUTS_ONLY_WINDOW_MS = 10_000
/**
 * When the last failed check that began a round, or renewed the memory, was
 * noted.
 */
let lastFailedCheckAt = -Infinity

/**
 * Records a failed check that started at `startedAt`: the outage memory
 * starts or is renewed, or waits for a second failure. A failure whose check
 * started before the last noted one ran alongside it: while nothing is
 * remembered it neither counts nor moves that note. While the outage is
 * remembered, any failed check renews it and moves the note, so a backend
 * that hangs stays remembered as long as checks that were already running
 * keep failing (as before this rule), and the next round counts.
 */
function noteFailedCheck(timeoutsOnly: boolean, startedAt: number) {
  const now = Date.now()
  const afterTheLast = lastFailedCheckAt <= startedAt
  const remembered = now < outageUntil
  if (
    !timeoutsOnly ||
    remembered ||
    (afterTheLast && now - lastFailedCheckAt <= TIMEOUTS_ONLY_WINDOW_MS)
  )
    outageUntil = now + OUTAGE_MEMORY_MS
  if (afterTheLast || remembered) lastFailedCheckAt = now
}

/** The backend is down: a timeout, a network failure or a 5xx. */
const FAILED = Symbol('failed')
/**
 * The backend answered, but wrongly: a function that threw or a 4xx (for
 * example a frontend deployed ahead of its backend). Never an outage: the
 * request goes on unchecked and the page reads for itself.
 */
const WRONG = Symbol('wrong')

async function attempt<T>(
  read: () => Promise<T>
): Promise<T | typeof FAILED | typeof WRONG> {
  try {
    return await read()
  } catch (error) {
    return countsAsOutage(error) ? FAILED : WRONG
  }
}

/**
 * The list check, retried once: a single slow or failed query against a
 * healthy backend still gives the page. Two failures make the check fail.
 * The retry touches only this check, never the page's reads.
 */
async function checkWithRetry<T>(
  read: () => Promise<T>
): Promise<T | typeof FAILED | typeof WRONG> {
  const startedAt = Date.now()
  let timedOut = true
  const once = () =>
    read().catch((error: unknown) => {
      if (!(error instanceof ReadTimeout)) timedOut = false
      throw error
    })
  const first = await attempt(once)
  if (first !== FAILED) return first
  const second = await attempt(once)
  if (second === FAILED) noteFailedCheck(timedOut, startedAt)
  return second
}

/**
 * One route read, with its retry started alongside (#609): the first read
 * may run two limits, and the retry starts after one limit (or at once, when
 * the first fails sooner with the backend down) with one limit, so both end
 * by the second limit, as two reads in turn did. The first answer wins and
 * the other read is aborted. A first read that is only slow, as a backend's
 * first reads after a push are, still gives the page. A wrong answer
 * (a function that threw, a 4xx) is no outage and gets no retry.
 *
 * When both fail, it records one failed check (noteFailedCheck), however
 * many requests wait for this read.
 */
async function hedgedRouteRead(target: {
  username: string
  slug?: string
}): Promise<RouteCheck> {
  const startedAt = Date.now()
  // The reads still running, each stoppable on its own.
  const open = new Set<AbortController>()
  const read = (limitMs: number) => {
    const stop = new AbortController()
    open.add(stop)
    return publicQueryUntil(
      stop.signal,
      limitMs,
      api.publicRoutes.resolvePublicRoute,
      target
    ).finally(() => open.delete(stop))
  }
  const errors: unknown[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const first = read(2 * ROUTE_CHECK_TIMEOUT_MS)
    const early = await Promise.race([
      first.then(
        (value) => ({ value }),
        (error: unknown) => ({ error })
      ),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ROUTE_CHECK_TIMEOUT_MS)
      }),
    ])
    if (early && 'value' in early) return early.value
    if (early) {
      if (!countsAsOutage(early.error)) throw early.error
      errors.push(early.error)
    }
    const rivals = [read(ROUTE_CHECK_TIMEOUT_MS)]
    if (!early) rivals.push(first)
    return await new Promise<RouteCheck>((resolve, reject) => {
      let left = rivals.length
      for (const rival of rivals)
        rival.then(resolve, (error: unknown) => {
          errors.push(error)
          if (--left === 0) reject(error)
        })
    })
  } catch (error) {
    if (errors.length > 0 && errors.every(countsAsOutage))
      noteFailedCheck(
        errors.every((e) => e instanceof ReadTimeout),
        startedAt
      )
    throw errors.find((e) => !countsAsOutage(e)) ?? error
  } finally {
    clearTimeout(timer)
    for (const stop of open) stop.abort()
  }
}

/**
 * Check `/articles`, writer and article URLs before the page renders, so a
 * missing one's page answers 404 at once (its notFound(), told by the
 * route header), an earlier handle redirects, and an unreachable
 * backend answers 503 (#609). (These pages once streamed behind a root
 * loading boundary that fixed the status at 200; they no longer do, #428.)
 * Every full load of these pages makes one backend read here; `/` makes none.
 */
/**
 * Recent "found" answers for writer pages, per server instance. A found writer
 * page renders normally and reads the writer itself, so reusing the answer
 * briefly only skips a backend round trip before the HTML starts. Missing and
 * moved answers are never reused, so handle changes take effect at once.
 *
 * Article pages always ask: the answer carries the article's version, which
 * decides whether the page may use its cached copy, so an article that was
 * unpublished, deleted or replaced leaves the page at once.
 */
const FOUND_TTL_MS = 60_000
const FOUND_CACHE_LIMIT = 500
const recentlyFound = new Map<string, number>()

function foundKey(target: { username: string; slug?: string }) {
  return `${target.username}\u0000${target.slug ?? ''}`
}

function wasRecentlyFound(key: string) {
  const expires = recentlyFound.get(key)
  if (expires === undefined) return false
  if (expires > Date.now()) return true
  recentlyFound.delete(key)
  return false
}

function rememberFound(key: string) {
  if (recentlyFound.size >= FOUND_CACHE_LIMIT) {
    // Maps keep insertion order: drop the oldest entry.
    const oldest = recentlyFound.keys().next().value
    if (oldest !== undefined) recentlyFound.delete(oldest)
  }
  recentlyFound.set(key, Date.now() + FOUND_TTL_MS)
}

/**
 * Route checks for one path: at most one read in flight and one queued
 * (lib/seo/oneReadAtATime.ts, #630). A request that arrives while a read
 * runs waits for the next read, which starts after it arrived.
 */
const routeChecks = oneReadAtATime<RouteCheck>()

/**
 * How long the proxy may spend on one request's route check: two read limits
 * (the check and its retry, which both end by the second limit,
 * hedgedRouteRead) and a small margin, so that the reads' own time limits
 * always end them first. Measured from the request's arrival, so time spent
 * waiting for another request's read (#630) counts too.
 */
const ROUTE_CHECK_BUDGET_MS = 2 * ROUTE_CHECK_TIMEOUT_MS + 50

/**
 * A request whose budget ran out while it waited for its path's next read,
 * not while its own read ran. The backend has not failed this request, so it
 * is not an outage: the request goes on unchecked and the page reads for
 * itself. The answer is never wrong; it costs one uncached article read.
 */
class QueuedTimeout extends Error {}

/**
 * One attempt of a request's route check. It joins its path's reads
 * (lib/seo/oneReadAtATime.ts): a read that fails, fails its waiters too, so a
 * dead backend still counts against every request; an answer always comes
 * from a read that started after the request arrived. The attempt stops at
 * the request's budget.
 */
function routeCheckAttempt(
  target: { username: string; slug?: string },
  deadline: number
): Promise<RouteCheck> {
  const { result, first } = routeChecks(foundKey(target), () =>
    hedgedRouteRead(target)
  )
  // Other waiters may still use this read; this attempt has stopped waiting.
  result.catch(() => {})
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    result,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            first
              ? new ReadTimeout(ROUTE_CHECK_TIMEOUT_MS)
              : new QueuedTimeout('waited past the route check budget')
          ),
        Math.max(0, deadline - performance.now())
      )
    }),
  ]).finally(() => clearTimeout(timer))
}

async function checkPublicContent(
  request: NextRequest
): Promise<RouteCheck | null> {
  const pathKind = outagePathKind(request.nextUrl.pathname)
  if (!pathKind) return null
  // A declared outage answers every public reading path at once, writer
  // pages inside their "found" window included.
  if (Date.now() < outageUntil) return { kind: 'outage' }
  // This skip is meant for client navigations and link prefetches (RSC
  // requests), whose status no crawler reads. Next.js removes the RSC header
  // before the proxy runs (next/dist/server/web/adapter.js), under
  // `next start` and on the host alike, so those are checked as well.
  if (request.headers.get('rsc') === '1') return null

  if (pathKind === 'articles') {
    const state = await checkWithRetry(() =>
      readingListState(ROUTE_CHECK_TIMEOUT_MS)
    )
    if (state === WRONG) return null
    return state === FAILED ? { kind: 'outage' } : { kind: 'list' }
  }

  const target = publicContentPath(request.nextUrl.pathname)
  if (!target) return null
  const key = target.slug === undefined ? foundKey(target) : null
  if (key && wasRecentlyFound(key)) return { kind: 'found' }

  // A monotonic clock: the budget must not move with the wall clock.
  const deadline = performance.now() + ROUTE_CHECK_BUDGET_MS
  // The read carries its own retry (hedgedRouteRead): one attempt.
  const check = await attempt(() => routeCheckAttempt(target, deadline))
  if (check === WRONG) return null
  if (check === FAILED) return { kind: 'outage' }
  if (key && check.kind === 'found') rememberFound(key)
  return check
}

/** Headers every response gets, the outage response included. */
function setSecurityHeaders(response: NextResponse, csp: string | null) {
  response.headers.set('X-Frame-Options', 'DENY')
  response.headers.set('X-Content-Type-Options', 'nosniff')
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
  response.headers.set('X-XSS-Protection', '1; mode=block')
  response.headers.set(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=()'
  )
  if (csp) response.headers.set('Content-Security-Policy', csp)
  // HSTS only in production
  if (process.env.NODE_ENV === 'production') {
    response.headers.set(
      'Strict-Transport-Security',
      'max-age=31536000; includeSubDomains; preload'
    )
  }
}

/**
 * The outage response (#609): 503, `Retry-After`, `no-store`, and the body of
 * the path's root layout, with its own policy (only its nonce'd style
 * loads). A HEAD request gets the same headers and no body.
 */
function outageResponse(
  request: NextRequest,
  outage: NonNullable<ReturnType<typeof outageBodyFor>>,
  nonce: string
): NextResponse {
  const body =
    request.method === 'HEAD'
      ? null
      : outage.body(outage.kind, new URL(request.url), nonce)
  const response = new NextResponse(body, {
    status: 503,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Retry-After': String(OUTAGE_RETRY_AFTER_SECONDS),
      'Cache-Control': 'no-store',
    },
  })
  setSecurityHeaders(response, outageContentSecurityPolicy(nonce))
  return response
}

/**
 * One-segment addresses with a handle's shape that the host answers with a
 * page of its own instead of the writer page: Next.js's status pages at
 * `/404` and `/500`, and the home page at `/index`. (Under `next start`,
 * `/index` reaches the writer page, which answers 404 too.) Exact case, and
 * only without a second segment: `/500/x` and `/INDEX` have no page of their
 * own.
 */
const ANSWERED_BEFORE_THE_WRITER_PAGE: ReadonlySet<string> = new Set([
  '404',
  '500',
  'index',
])

/**
 * Whether a "missing" answer for an address keeps the proxy's 404, because
 * Next.js or the host may answer it with a page of its own, which never calls
 * notFound() (one has status 500, one is the home page). That is the fixed
 * list above, and every first segment that starts with "_": some of those are
 * Next.js's own pages, and none is a link to a writer or an article, because
 * a handle starts with a letter or digit (HANDLE_PATTERN,
 * lib/profile/handleRules.ts).
 */
function mayHaveAnotherPage(target: {
  username: string
  slug?: string
}): boolean {
  return (
    target.username.startsWith('_') ||
    (target.slug === undefined &&
      ANSWERED_BEFORE_THE_WRITER_PAGE.has(target.username))
  )
}

function movedUrl(request: NextRequest, username: string) {
  const url = request.nextUrl.clone()
  const target = publicContentPath(url.pathname)
  url.pathname = target?.slug
    ? `/${encodeURIComponent(username)}/${encodeURIComponent(target.slug)}`
    : `/${encodeURIComponent(username)}`
  return url
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl
  // A legacy path a rebuilt surface replaced: one permanent redirect from
  // the table in lib/routing/redirects (one file per package).
  const redirected = redirectFor(new URL(request.nextUrl.href))
  if (redirected) return NextResponse.redirect(redirected, 308)
  // `/@handle`, as people write a writer's address: the writer path, before
  // the route check reads `@handle` as an unknown writer.
  const atHandle = atHandleRedirect(new URL(request.nextUrl.href))
  if (atHandle) return NextResponse.redirect(atHandle, 308)
  const startedAt = Date.now()
  const check = await checkPublicContent(request)

  // Production pages get a per-request nonce. Next.js reads it from the
  // request's CSP header and adds it to every script it renders, so the
  // policy needs no 'unsafe-inline'. Development keeps no policy, because
  // Fast Refresh evaluates code at run time.
  const nonce = createNonce()
  const csp =
    process.env.NODE_ENV === 'production'
      ? buildContentSecurityPolicy(nonce, {
          NEXT_PUBLIC_CONVEX_URL: process.env.NEXT_PUBLIC_CONVEX_URL,
          NEXT_PUBLIC_HORIZON_URL: process.env.NEXT_PUBLIC_HORIZON_URL,
          NEXT_PUBLIC_SOROBAN_RPC_URL: process.env.NEXT_PUBLIC_SOROBAN_RPC_URL,
          NEXT_PUBLIC_STELLAR_RPC_URL: process.env.NEXT_PUBLIC_STELLAR_RPC_URL,
          NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID:
            process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID,
          VERCEL_ENV: process.env.VERCEL_ENV,
        })
      : null

  if (check?.kind === 'outage') {
    const outage = outageBodyFor(pathname)
    if (outage) return outageResponse(request, outage, nonce)
  }

  const requestHeaders = new Headers(request.headers)
  // Only the proxy's own answer may reach the article page: a copy the client
  // sent is removed on every request. A request that arrives marked as RSC
  // is not checked above, so it carries no answer and the page asks itself.
  requestHeaders.delete(ARTICLE_ROUTE_HEADER)
  requestHeaders.delete(READ_DEADLINE_HEADER)
  const target = publicContentPath(pathname)
  if (target && request.headers.get('rsc') !== '1') {
    const answer =
      check?.kind === 'found' || check?.kind === 'missing'
        ? check
        : ({ kind: 'unknown' } as const)
    requestHeaders.set(
      ARTICLE_ROUTE_HEADER,
      target.slug !== undefined
        ? formatArticleRoute(answer)
        : formatWriterRoute({ kind: answer.kind })
    )
  }
  // The page's reads get only what is left of the request's budget (#609).
  if (check) {
    requestHeaders.set(
      READ_DEADLINE_HEADER,
      formatReadDeadline(startedAt + REQUEST_READ_BUDGET_MS)
    )
  }
  if (csp) {
    requestHeaders.set('Content-Security-Policy', csp)
    // Server components read the nonce here for scripts Next.js does not
    // render itself (the theme script).
    requestHeaders.set(NONCE_HEADER, nonce)
  }

  // Missing: the request goes on like any other, with the "missing" answer
  // in its headers. The page reads it and calls notFound(), which sets the
  // 404 and renders the route's not-found screen in the shell, per request,
  // with this request's nonce. No status here: a host that sees a 404 from
  // the proxy serves the site's prerendered 404 instead, a bare page whose
  // inline scripts carry no nonce, so the policy refuses them. Not a rewrite
  // to the same address: Next.js compares a rewrite's host with the one the
  // server was started on, and a server bound to one interface (127.0.0.1)
  // took it for another site and fetched it from localhost, which timed out
  // (#542). The one exception: an address that Next.js or the host may answer
  // with a page of its own (mayHaveAnotherPage) keeps the 404, as before.
  // Moved: a temporary redirect to the writer's current handle. Writers can
  // switch back to an earlier handle, so browsers must not cache the
  // redirect (a cached Alice -> Bob would loop once Alice is current).
  const keepsNotFoundStatus =
    check?.kind === 'missing' && target !== null && mayHaveAnotherPage(target)
  const response =
    check?.kind === 'moved'
      ? NextResponse.redirect(movedUrl(request, check.username), 307)
      : NextResponse.next({
          ...(keepsNotFoundStatus && { status: 404 }),
          request: { headers: requestHeaders },
        })

  if (check?.kind === 'moved') {
    response.headers.set('Cache-Control', 'no-store')
  }
  if (
    LEGACY_WRITER_PAGE &&
    check?.kind === 'found' &&
    !publicContentPath(pathname)?.slug
  ) {
    response.headers.append('Link', WRITER_PAGE_FONT_PRELOADS)
  }

  // Security headers (apply to all routes)
  setSecurityHeaders(response, csp)

  // Handle dynamic article routes with additional headers
  if (pathname.match(/^\/[^\/]+\/[^\/]+$/)) {
    // Add headers to improve RSC streaming reliability
    response.headers.set(
      'Cache-Control',
      'no-cache, no-store, max-age=0, must-revalidate'
    )
    response.headers.set('X-Accel-Buffering', 'no') // Disable nginx buffering
  }

  return response
}

export const config = {
  matcher: [
    /*
     * Match all request paths except:
     * - /api and /api/... (API routes). Only that segment: a writer's handle
     *   may start with "api" (/apiary/...), and writer pages need the
     *   proxy's headers and checks.
     * - /_next/static/... and /_next/image... (static files and the image
     *   optimizer; handles cannot start with "_").
     * - /favicon.ico exactly (the dot is escaped, so no other path matches).
     * The public /p/<code>/card image also receives security headers.
     * Matching is case-sensitive, as routing is: /API/x is a writer page.
     * scripts/perf/proxy-matcher.test.ts compiles this list as Next.js does.
     */
    '/((?!api(?:/|$)|_next/static|_next/image|favicon\\.ico$).*)',
  ],
}
