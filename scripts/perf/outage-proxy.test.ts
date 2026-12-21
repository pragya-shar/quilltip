import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { ARTICLE_ROUTE_HEADER } from '../../lib/seo/articleRoute'
import {
  READ_DEADLINE_HEADER,
  REQUEST_READ_BUDGET_MS,
} from '../../lib/seo/readDeadline'
import { PUBLIC_READ_TIMEOUT_MS } from '../../lib/seo/publicReadTimeout'
import { NEAR_MISS_BODY, PAUSED_BODY } from './paused-deployment-fixture'

/**
 * proxy.ts against a stand-in backend (#609): the check and its one retry,
 * the 503 outage response, the 5 s outage memory, and the headers it passes
 * to pages.
 *
 * The backend is a stub of the global fetch: no socket, so an answer comes
 * only when the test's clock says. The clock is fake (setTimeout, Date and
 * performance), and so is the read limit: publicQuery's
 * `AbortSignal.timeout`, which fake timers do not move, is replaced by a
 * signal that a fake timer aborts with the same reason. The tests then
 * assert when each request is answered, on that clock, and in which order
 * the reads start and end (#742). One test runs on real timers, with the
 * real `AbortSignal.timeout`, to check the wiring the stub stands in for.
 *
 * The times come from the code: the read limit is PUBLIC_READ_TIMEOUT_MS
 * (1500, publicQuery's signal); a route check's budget is
 * ROUTE_CHECK_BUDGET_MS, two limits and 50 ms (3050) from the request's
 * arrival (proxy.ts). A route read carries its own retry (hedgedRouteRead):
 * the first read may run two limits, the retry starts after one limit (or at
 * once when the first fails with the backend down) and runs one, and the
 * first answer wins. A failed read fails every request waiting for it
 * (oneReadAtATime). A failed check is remembered for 5 s at once when the
 * backend is down, and when it failed by time limits only, only if another
 * check failed in the 10 s before it (noteFailedCheck).
 */

type Mode =
  | 'answering'
  | 'silent'
  | 'failing'
  | 'slow-once'
  | 'function-error'
  | 'client-error'
  | 'paused'
  | 'near-miss'
  | 'delayed'
  | 'refused'
const backend = {
  mode: 'answering' as Mode,
  reads: 0,
  slowOnceUsed: false,
  /** 'delayed': each read answers after this long, with the state at its start. */
  delayMs: 0,
  /** 'delayed': per-read delays, used in turn before `delayMs`. */
  delays: [] as number[],
  /** The article is hidden: route checks for it answer "missing". */
  hidden: false,
  /** 'delayed': reads running now, and the most at one time. */
  inFlight: 0,
  maxInFlight: 0,
  /** Each read's start and abort, in order: "read 1 start", "read 1 aborted". */
  events: [] as string[],
  /** When each read started, on the test's clock. */
  startedAt: [] as number[],
  /** The signal each read was given. */
  signals: [] as (AbortSignal | undefined)[],
  /**
   * What the next reads do, one entry per read, before `mode` applies:
   * hang until aborted, a 5xx, a function that threw (560), or an answer
   * after `delayMs`.
   */
  next: [] as ('hang' | '5xx' | 'threw' | { delayMs: number })[],
}

function answer(path: string, args: { username?: string; slug?: string }) {
  if (path === 'publicRoutes:publicRouteExists') return false
  if (path === 'publicRoutes:resolvePublicRoute') {
    if (args.username === 'nobody') return { kind: 'missing' }
    if (args.slug && backend.hidden) return { kind: 'missing' }
    return args.slug ? { kind: 'found', version: 'a1:1' } : { kind: 'found' }
  }
  throw new Error(`no stand-in for ${path}`)
}

function stubBackend(input: RequestInfo | URL, init?: RequestInit) {
  backend.reads += 1
  const signal = init?.signal ?? undefined
  const n = backend.reads
  backend.events.push(`read ${n} start`)
  backend.startedAt.push(performance.now())
  backend.signals.push(signal)
  signal?.addEventListener('abort', () =>
    backend.events.push(`read ${n} aborted`)
  )
  const hang = () =>
    new Promise<Response>((_, reject) =>
      signal?.addEventListener('abort', () => reject(signal.reason))
    )
  const step = backend.next.shift()
  if (step === 'hang') return hang()
  if (step === '5xx')
    return Promise.resolve(new Response('backend error', { status: 500 }))
  if (step === 'threw')
    return Promise.resolve(
      Response.json(
        { status: 'error', errorMessage: 'Uncaught Error: stand-in' },
        { status: 560 }
      )
    )
  if (step) {
    const { path, args } = JSON.parse(String(init?.body)) as {
      path: string
      args: [{ username?: string; slug?: string }]
    }
    const value = answer(path, args[0])
    return new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          resolve(Response.json({ status: 'success', value, logLines: [] })),
        step.delayMs
      )
      signal?.addEventListener('abort', () => {
        clearTimeout(timer)
        reject(signal.reason)
      })
    })
  }
  if (backend.mode === 'silent') return hang()
  if (backend.mode === 'slow-once' && !backend.slowOnceUsed) {
    backend.slowOnceUsed = true
    return hang()
  }
  if (backend.mode === 'failing')
    return Promise.resolve(new Response('backend error', { status: 500 }))
  // No answer at all: the connection is refused.
  if (backend.mode === 'refused')
    return Promise.reject(new TypeError('fetch failed'))
  // Reachable but wrong: a function that threw (Convex answers 560 with an
  // error body), or a 4xx such as a function this backend does not have.
  if (backend.mode === 'function-error')
    return Promise.resolve(
      Response.json(
        { status: 'error', errorMessage: 'Could not find public function' },
        { status: 560 }
      )
    )
  if (backend.mode === 'paused')
    return Promise.resolve(Response.json(PAUSED_BODY, { status: 200 }))
  if (backend.mode === 'near-miss')
    return Promise.resolve(Response.json(NEAR_MISS_BODY, { status: 200 }))
  if (backend.mode === 'client-error')
    return Promise.resolve(new Response('bad request', { status: 400 }))
  const body = JSON.parse(String(init?.body)) as {
    path: string
    args: [{ username?: string; slug?: string }]
  }
  void input
  if (backend.mode === 'delayed') {
    // The answer reflects the state when the read started.
    const value = answer(body.path, body.args[0])
    backend.inFlight += 1
    backend.maxInFlight = Math.max(backend.maxInFlight, backend.inFlight)
    return new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          resolve(Response.json({ status: 'success', value, logLines: [] })),
        backend.delays.shift() ?? backend.delayMs
      )
      signal?.addEventListener('abort', () => {
        clearTimeout(timer)
        reject(signal.reason)
      })
    }).finally(() => {
      backend.inFlight -= 1
    })
  }
  return Promise.resolve(
    Response.json({
      status: 'success',
      value: answer(body.path, body.args[0]),
      logLines: [],
    })
  )
}

/**
 * The path that declares an outage here: an article the legacy page serves.
 * On this line the old article list (`/articles`) redirects before any
 * check, so an article takes its place.
 */
const CHECKED = '/fixture-writer/the-ferry'

let proxy: (request: NextRequest) => Promise<Response>
const request = (
  path: string,
  init: {
    method?: string
    headers?: Record<string, string>
    signal?: AbortSignal
  } = {}
) => proxy(new NextRequest(`https://quilltip.test${path}`, init))
const forwarded = (response: Response, name: string) =>
  response.headers.get(`x-middleware-request-${name}`)
/**
 * A request sent now: `at` is when it was answered on the test's clock, and
 * `response` its answer, once there is one. A request with no answer when a
 * test expects one is a failed assertion, not a hang.
 */
function send(path: string, init?: Parameters<typeof request>[1]) {
  const sent: { response?: Response; at?: number } = {}
  void request(path, init).then((response) => {
    sent.response = response
    sent.at = performance.now()
  })
  return sent
}

/** The answer of a request sent with send(), which must have come. */
function answerOf(sent: ReturnType<typeof send>) {
  expect(sent.response, 'the request has an answer by now').toBeDefined()
  return sent as { response: Response; at: number }
}

/** The read limit's abort reason, as the real AbortSignal.timeout gives it. */
const timeoutReason = () =>
  new DOMException('The operation was aborted due to timeout', 'TimeoutError')

beforeEach(async () => {
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', 'http://127.0.0.1:3299')
  vi.stubGlobal('fetch', vi.fn(stubBackend))
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'],
  })
  vi.setSystemTime(new Date('2026-11-28T12:00:00Z'))
  // The read limit on the test's clock (fake timers leave the real one alone).
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(timeoutReason()), ms)
    return controller.signal
  })
  Object.assign(backend, {
    mode: 'answering',
    reads: 0,
    slowOnceUsed: false,
    delayMs: 0,
    delays: [],
    hidden: false,
    inFlight: 0,
    maxInFlight: 0,
    events: [],
    startedAt: [],
    signals: [],
    next: [],
  })
  // A fresh module: the outage memory and the "found" reuse start empty.
  vi.resetModules()
  proxy = (await import('../../proxy')).proxy
  // Importing the proxy again for every test is slow on a busy machine. The
  // hook measures nothing: every timed step runs on the fake clock.
}, 60_000)

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('a healthy backend', () => {
  it('checks an article with one read and passes the deadline to the page', async () => {
    const response = await request(CHECKED)
    expect(response.status).toBe(200)
    expect(backend.reads).toBe(1)
    expect(forwarded(response, READ_DEADLINE_HEADER)).toBe(
      String(Date.now() + REQUEST_READ_BUDGET_MS)
    )
  })

  it('passes its own route answers and drops what a client sent', async () => {
    const sent = {
      [ARTICLE_ROUTE_HEADER]: 'found forged',
      [READ_DEADLINE_HEADER]: '9999999999999',
    }
    const article = await request('/fixture-writer/the-lamp', { headers: sent })
    expect(forwarded(article, ARTICLE_ROUTE_HEADER)).toBe('found a1:1')
    const writer = await request('/fixture-writer', { headers: sent })
    expect(forwarded(writer, ARTICLE_ROUTE_HEADER)).toBe('found')
    const apiHandle = await request('/apiary', { headers: sent })
    expect(forwarded(apiHandle, ARTICLE_ROUTE_HEADER)).toBe('found')
    for (const response of [article, writer, apiHandle])
      expect(forwarded(response, READ_DEADLINE_HEADER)).not.toBe(
        '9999999999999'
      )
    const home = await request('/', { headers: sent })
    expect(forwarded(home, ARTICLE_ROUTE_HEADER)).toBeNull()
    expect(forwarded(home, READ_DEADLINE_HEADER)).toBeNull()
  })

  it('stamps "missing" on a missing writer and leaves the 404 to the page', async () => {
    const response = await request('/nobody')
    // The page's notFound() sets the status; a status here would make the
    // host serve its prerendered 404 instead of the shell's.
    expect(response.status).toBe(200)
    expect(response.headers.get('x-middleware-next')).toBe('1')
    expect(forwarded(response, ARTICLE_ROUTE_HEADER)).toBe('missing')
  })

  it.each(['/_NEXT', '/_Vercel'])(
    '%s with no answer from the check carries no status: the writer page answers it',
    async (path) => {
      backend.mode = 'function-error'
      const response = await request(path)
      expect(response.status).toBe(200)
      expect(forwarded(response, ARTICLE_ROUTE_HEADER)).toBe('unknown')
    }
  )

  it('makes no read for / or for a path that starts with @', async () => {
    await request('/')
    await request('/@fixture-writer')
    expect(backend.reads).toBe(0)
  })
})

describe('one slow query against a healthy backend', () => {
  it('is absorbed by the retry: the page is served', async () => {
    backend.mode = 'slow-once'
    const sent = send('/fixture-writer/the-lamp')
    await vi.advanceTimersByTimeAsync(PUBLIC_READ_TIMEOUT_MS)
    // Read 1 hangs; the retry starts at one limit (1500), answers at once,
    // and read 1, still running, is aborted then.
    const { response, at } = answerOf(sent)
    expect(response.status).toBe(200)
    expect(at).toBe(PUBLIC_READ_TIMEOUT_MS)
    expect(backend.events).toEqual([
      'read 1 start',
      'read 2 start',
      'read 1 aborted',
    ])
    expect(backend.startedAt).toEqual([0, PUBLIC_READ_TIMEOUT_MS])
  })
})

describe('a backend that answers wrongly', () => {
  it.each(['function-error', 'client-error'] as const)(
    '%s: no outage, no retry; the page renders and reads for itself',
    async (mode) => {
      backend.mode = mode
      const list = await request(CHECKED)
      expect(list.status).toBe(200)
      const article = await request('/fixture-writer/the-lamp')
      expect(article.status).toBe(200)
      expect(forwarded(article, ARTICLE_ROUTE_HEADER)).toBe('unknown')
      // One read each, no retry, and no outage declared.
      expect(backend.reads).toBe(2)
      backend.mode = 'answering'
      expect((await request(CHECKED)).status).toBe(200)
    }
  )
})

describe('a paused deployment', () => {
  it('answers 503 with Retry-After, as an unreachable backend does', async () => {
    backend.mode = 'paused'
    const sent = send(CHECKED)
    // No timer is advanced: the refusal must come at virtual time 0, because
    // both tries fail at once (a paused deployment answers).
    await vi.advanceTimersByTimeAsync(0)
    const { response, at } = answerOf(sent)
    expect(at).toBe(0)
    expect(response.status).toBe(503)
    expect(response.headers.get('retry-after')).toBe('30')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(backend.reads).toBe(2)
    expect((await request('/fixture-writer/the-lamp')).status).toBe(503)
    expect((await request('/fixture-writer')).status).toBe(503)
    expect(backend.reads).toBe(2)
    // The home page reads nothing, so it keeps its 200.
    expect((await request('/')).status).toBe(200)
    expect(backend.reads).toBe(2)
  })

  it('answers a writer page first checked during the pause with 503', async () => {
    backend.mode = 'paused'
    expect((await request('/fixture-writer')).status).toBe(503)
    expect(backend.reads).toBe(2)
  })

  it('a near miss (the same body shape and status, another message) is not an outage', async () => {
    backend.mode = 'near-miss'
    expect((await request(CHECKED)).status).toBe(200)
    const article = await request('/fixture-writer/the-lamp')
    expect(article.status).toBe(200)
    expect(forwarded(article, ARTICLE_ROUTE_HEADER)).toBe('unknown')
    expect(backend.reads).toBe(2)
  })
})

describe('route checks for one path, one at a time (#630)', () => {
  const PATH = '/fixture-writer/the-lamp'
  /** proxy.ts ROUTE_CHECK_BUDGET_MS: two read limits and 50 ms. */
  const BUDGET_MS = 2 * PUBLIC_READ_TIMEOUT_MS + 50

  it('five requests on a dead backend all answer 503 at the second limit', async () => {
    backend.mode = 'silent'
    // Arrivals at 0, 0, 100, 200 and 300.
    const sent = [send(PATH), send(PATH)]
    for (const step of [100, 100, 100]) {
      await vi.advanceTimersByTimeAsync(step)
      sent.push(send(PATH))
    }
    await vi.advanceTimersByTimeAsync(2 * PUBLIC_READ_TIMEOUT_MS)
    // The first request's read 1 runs to its two limits (3000); its retry,
    // read 2, starts at 1500 and runs to 3000. The four waiters wait for the
    // next read, and the failure fails them with it. Every request is then
    // answered at 3000, inside each one's budget (its arrival + 3050).
    for (const one of sent) {
      const { response, at } = answerOf(one)
      expect(response.status).toBe(503)
      expect(at).toBe(2 * PUBLIC_READ_TIMEOUT_MS)
    }
    expect(backend.startedAt).toEqual([0, PUBLIC_READ_TIMEOUT_MS])
    expect(backend.events).toEqual([
      'read 1 start',
      'read 2 start',
      'read 1 aborted',
      'read 2 aborted',
    ])
  })

  it('a burst of ten on a slow but healthy path: no 503, no outage, one read at a time', async () => {
    // Each read takes 1.4 s: slow, but inside the limit.
    backend.mode = 'delayed'
    backend.delayMs = 1400
    const sent = [send(PATH)]
    for (let i = 1; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(150)
      sent.push(send(PATH))
    }
    await vi.advanceTimersByTimeAsync(2 * 1400)
    // Read 1 answers the first request at 1400. The nine that arrived while
    // it ran (150 to 1350) wait for read 2, which starts at 1400 and answers
    // them all at 2800.
    expect(answerOf(sent[0]!).at).toBe(1400)
    for (const one of sent) {
      const { response, at } = answerOf(one)
      expect(response.status).toBe(200)
      expect(forwarded(response, ARTICLE_ROUTE_HEADER)).toBe('found a1:1')
      if (one !== sent[0]) expect(at).toBe(2 * 1400)
    }
    expect(backend.startedAt).toEqual([0, 1400])
    expect(backend.maxInFlight).toBe(1)
    backend.mode = 'answering'
    expect((await request(CHECKED)).status).toBe(200)
  })

  it('a requester going away does not stop the read its waiters share', async () => {
    // A runs read 1. B queues first, so read 2 is B's; C waits for read 2 too.
    // B goes away while read 2 runs: C must still get read 2's answer.
    backend.mode = 'delayed'
    backend.delayMs = 600
    const gone = new AbortController()
    const a = send(PATH)
    await vi.advanceTimersByTimeAsync(50)
    const b = send(PATH, { signal: gone.signal })
    await vi.advanceTimersByTimeAsync(50)
    const c = send(PATH)
    await vi.advanceTimersByTimeAsync(700)
    gone.abort() // at 800, while read 2 (600 to 1200) runs
    await vi.advanceTimersByTimeAsync(400)
    // Read 1 answers A at 600; read 2 starts then and answers C at 1200.
    expect(answerOf(a).at).toBe(600)
    const waiter = answerOf(c)
    expect(waiter.at).toBe(1200)
    expect(waiter.response.status).toBe(200)
    expect(forwarded(waiter.response, ARTICLE_ROUTE_HEADER)).toBe('found a1:1')
    void b
    expect(backend.startedAt).toEqual([0, 600])
  })

  it('a request queued behind a slow read gets its own fresh answer, with no outage', async () => {
    // Each read takes 1.2 s: slow, but inside the limit.
    backend.mode = 'delayed'
    backend.delayMs = 1200
    const a = send(PATH)
    await vi.advanceTimersByTimeAsync(100)
    const b = send(PATH)
    await vi.advanceTimersByTimeAsync(2 * 1200)
    // B waited for A's read (to 1200), then for its own read 2 (to 2400),
    // which started after B arrived.
    expect(answerOf(a).at).toBe(1200)
    expect(answerOf(b).at).toBe(2 * 1200)
    for (const one of [a, b]) {
      expect(answerOf(one).response.status).toBe(200)
      expect(forwarded(answerOf(one).response, ARTICLE_ROUTE_HEADER)).toBe(
        'found a1:1'
      )
    }
    expect(backend.startedAt).toEqual([0, 1200])
    // Not an outage: the next request is checked as usual.
    backend.mode = 'answering'
    expect((await request(CHECKED)).status).toBe(200)
  })

  it('reads a little over one limit: no 503; a queued request whose own read outruns its budget goes on unchecked', async () => {
    // Each read takes 1600: longer than one limit, shorter than two.
    backend.mode = 'delayed'
    backend.delayMs = PUBLIC_READ_TIMEOUT_MS + 100
    const a = send(PATH)
    await vi.advanceTimersByTimeAsync(100)
    const b = send(PATH)
    await vi.advanceTimersByTimeAsync(BUDGET_MS)
    // A: read 1 (0) answers at 1600, before its retry (read 2, 1500) does,
    // so A gets the page. B waited for it, then gets read 3 (1600, answers
    // at 3200), with its retry read 4 at 3100. B's budget ends at
    // 100 + 3050 = 3150, while its read runs inside its limits: no backend
    // failure, so B goes on unchecked, never a 503.
    expect(answerOf(a).response.status).toBe(200)
    expect(answerOf(a).at).toBe(PUBLIC_READ_TIMEOUT_MS + 100)
    expect(answerOf(b).response.status).toBe(200)
    expect(forwarded(answerOf(b).response, ARTICLE_ROUTE_HEADER)).toBe(
      'unknown'
    )
    expect(answerOf(b).at).toBe(100 + BUDGET_MS)
    expect(backend.startedAt).toEqual([
      0,
      PUBLIC_READ_TIMEOUT_MS,
      PUBLIC_READ_TIMEOUT_MS + 100,
      2 * PUBLIC_READ_TIMEOUT_MS + 100,
    ])
  })

  it('a chain of waits: a running read inside the limit, then a read over one limit still gives the page', async () => {
    backend.mode = 'delayed'
    backend.delays = [1400, 1600, 1600]
    const a = send(PATH)
    await vi.advanceTimersByTimeAsync(100)
    const b = send(PATH)
    await vi.advanceTimersByTimeAsync(BUDGET_MS)
    // Read 1 answers A at 1400. B waited for it, then gets read 2 (1400),
    // whose retry, read 3, starts at 1400 + 1500 = 2900. Read 2 answers at
    // 3000, inside B's budget (100 + 3050 = 3150).
    expect(answerOf(a).response.status).toBe(200)
    expect(answerOf(a).at).toBe(1400)
    expect(answerOf(b).response.status).toBe(200)
    expect(forwarded(answerOf(b).response, ARTICLE_ROUTE_HEADER)).toBe(
      'found a1:1'
    )
    expect(answerOf(b).at).toBe(1400 + 1600)
    expect(backend.startedAt).toEqual([0, 1400, 1400 + PUBLIC_READ_TIMEOUT_MS])
  })

  it('two requests waiting for one read over one limit both get its answer', async () => {
    backend.mode = 'delayed'
    backend.delays = [1000, 1600, 1600]
    const a = send(PATH)
    await vi.advanceTimersByTimeAsync(100)
    const b = send(PATH)
    await vi.advanceTimersByTimeAsync(100)
    const c = send(PATH)
    await vi.advanceTimersByTimeAsync(BUDGET_MS)
    // Read 1 answers A at 1000. B and C wait for read 2 (1000), whose
    // retry, read 3, starts at 2500; read 2 answers both at 2600, inside
    // their budgets, and read 3 is aborted then.
    expect(answerOf(a).response.status).toBe(200)
    expect(answerOf(a).at).toBe(1000)
    for (const one of [b, c]) {
      expect(answerOf(one).response.status).toBe(200)
      expect(forwarded(answerOf(one).response, ARTICLE_ROUTE_HEADER)).toBe(
        'found a1:1'
      )
      expect(answerOf(one).at).toBe(1000 + 1600)
    }
    expect(backend.startedAt).toEqual([0, 1000, 1000 + PUBLIC_READ_TIMEOUT_MS])
    expect(backend.events).toContain('read 3 aborted')
  })

  it('a request that arrives after a hide never gets "found"', async () => {
    backend.mode = 'delayed'
    backend.delayMs = 300
    const before = send(PATH) // read 1 sees it visible
    await vi.advanceTimersByTimeAsync(100)
    backend.hidden = true
    await vi.advanceTimersByTimeAsync(50)
    const after = send(PATH)
    await vi.advanceTimersByTimeAsync(2 * 300)
    // Read 1 answers "before" at 300. "after" arrived during read 1, after
    // the hide: it waits for read 2 (300 to 600), which sees the hide.
    expect(answerOf(before).response.status).toBe(200)
    expect(answerOf(before).at).toBe(300)
    expect(answerOf(after).at).toBe(600)
    // The page reads "missing" and answers 404 itself.
    expect(answerOf(after).response.status).toBe(200)
    expect(forwarded(answerOf(after).response, ARTICLE_ROUTE_HEADER)).toBe(
      'missing'
    )
  })
})

describe('the read limit on real timers', () => {
  // The article check makes two reads, both ended by the second limit, so
  // this test does 2 * 1500 = 3000 ms of real work. Its
  // timeout gives five times that for a loaded machine. Liveness only: the
  // assertions are on order and outcome.
  const REAL_TIMER_TEST_MS = 5 * 2 * PUBLIC_READ_TIMEOUT_MS
  // The tests above replace AbortSignal.timeout with a signal a fake timer
  // aborts. This one keeps the real one: the real signal reaches the real
  // fetch call, publicQuery reads its abort as a read timeout, and its
  // reason is the one the stub gives. It asserts the outcome and the order;
  // the read limit is PUBLIC_READ_TIMEOUT_MS, so it takes two real limits.
  it(
    'a silent backend: both reads are aborted in turn, and the page answers 503',
    async () => {
      vi.useRealTimers()
      vi.mocked(AbortSignal.timeout).mockRestore()
      backend.mode = 'silent'
      const response = await request(CHECKED)
      expect(response.status).toBe(503)
      // Read 2 starts while read 1 runs; both end at the second limit, in
      // either order on a real clock.
      expect(backend.events.slice(0, 2)).toEqual([
        'read 1 start',
        'read 2 start',
      ])
      expect(backend.events.slice(2).sort()).toEqual([
        'read 1 aborted',
        'read 2 aborted',
      ])
      const stub = timeoutReason()
      for (const signal of backend.signals) {
        expect(signal?.aborted).toBe(true)
        const reason: unknown = signal!.reason
        expect(reason).toBeInstanceOf(DOMException)
        expect((reason as DOMException).name).toBe(stub.name)
        expect(Object.getPrototypeOf(reason)).toBe(Object.getPrototypeOf(stub))
      }
    },
    REAL_TIMER_TEST_MS
  )
})

describe('an outage', () => {
  it.each(['silent', 'failing'] as const)(
    '%s backend: 503 within two limits, with Retry-After, no-store and the readable body',
    async (mode) => {
      backend.mode = mode
      const sent = send(CHECKED)
      await vi.advanceTimersByTimeAsync(2 * PUBLIC_READ_TIMEOUT_MS)
      const { response, at } = answerOf(sent)
      // Silent: each try hangs to its limit (1500), so the 503 comes at the
      // second limit, 3000. Failing: both tries fail at once, at 0.
      expect(at).toBe(mode === 'silent' ? 2 * PUBLIC_READ_TIMEOUT_MS : 0)
      expect(response.status).toBe(503)
      expect(response.headers.get('retry-after')).toBe('30')
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(response.headers.get('content-type')).toContain('text/html')
      const policy = response.headers.get('content-security-policy') ?? ''
      expect(policy).toContain("default-src 'none'")
      expect(policy).not.toContain('unsafe-inline')
      const html = await response.text()
      expect(html).toContain(
        '<h1>This article could not be loaded right now.</h1>'
      )
      expect(policy).toContain(html.match(/nonce="([^"]+)"/)![1]!)
      expect(backend.reads).toBe(2)
    }
  )

  it('remembers the outage for 5 s: 100 requests make no read, and the memory does not renew itself', async () => {
    backend.mode = 'failing'
    expect((await request(CHECKED)).status).toBe(503)
    const declaredAt = Date.now()
    const readsAfterDeclaring = backend.reads
    const paths = [CHECKED, '/fixture-writer', '/fixture-writer/the-lamp']
    for (let i = 0; i < 100; i++) {
      vi.setSystemTime(declaredAt + i * 40) // 0 to 3.96 s, inside the memory
      expect((await request(paths[i % 3]!)).status).toBe(503)
    }
    expect(backend.reads).toBe(readsAfterDeclaring)

    // The backend recovers. Requests just before the memory ends still get
    // 503; the first after it checks again and gets the page.
    backend.mode = 'answering'
    vi.setSystemTime(declaredAt + 4999)
    expect((await request(CHECKED)).status).toBe(503)
    vi.setSystemTime(declaredAt + 5001)
    expect((await request(CHECKED)).status).toBe(200)
    expect(backend.reads).toBe(readsAfterDeclaring + 1)
  })

  it('answers HEAD with the same headers and no body', async () => {
    backend.mode = 'failing'
    const response = await request('/fixture-writer/the-lamp', {
      method: 'HEAD',
    })
    expect(response.status).toBe(503)
    expect(response.headers.get('retry-after')).toBe('30')
    expect(await response.text()).toBe('')
  })

  it('redirects the old article list before any read', async () => {
    backend.mode = 'silent'
    const response = await request('/articles')
    expect(response.status).toBe(308)
    expect(new URL(response.headers.get('location')!).pathname).toBe('/')
    expect(backend.reads).toBe(0)
  })

  it('keeps / at 200 with no read', async () => {
    backend.mode = 'silent'
    expect((await request('/')).status).toBe(200)
    expect(backend.reads).toBe(0)
  })

  it('reaches a writer page inside its "found" window only once a checked path declared the outage', async () => {
    // Found while the backend answered: the next 60 s reuse that answer.
    expect((await request('/fixture-writer')).status).toBe(200)
    backend.mode = 'failing'
    // The gap: no check runs, so the page gets its own 200 fallback.
    const reused = await request('/fixture-writer')
    expect(reused.status).toBe(200)
    expect(backend.reads).toBe(1)
    // A checked path declares the outage; then the writer page answers 503.
    expect((await request(CHECKED)).status).toBe(503)
    expect((await request('/fixture-writer')).status).toBe(503)
  })
})

describe('right after a backend push: slow first reads and the outage memory', () => {
  const PATH = '/fixture-writer/the-lamp'

  it('a first read that answers at 2 s gives the page, not 503', async () => {
    backend.mode = 'delayed'
    backend.delays = [2000, 2000]
    const sent = send(PATH)
    // Up to the answer only: later, read 1's spent limit fires on its own.
    await vi.advanceTimersByTimeAsync(2000)
    // Read 1 keeps running past one limit; its retry starts at 1500. Read 1
    // answers first, at 2000, and the retry is aborted.
    const { response, at } = answerOf(sent)
    expect(response.status).toBe(200)
    expect(forwarded(response, ARTICLE_ROUTE_HEADER)).toBe('found a1:1')
    expect(at).toBe(2000)
    expect(backend.startedAt).toEqual([0, PUBLIC_READ_TIMEOUT_MS])
    expect(backend.events).toEqual([
      'read 1 start',
      'read 2 start',
      'read 2 aborted',
    ])
  })

  it('one failure by time limits only answers its own request 503, and the next request checks again', async () => {
    backend.mode = 'silent'
    const first = send(PATH)
    await vi.advanceTimersByTimeAsync(2 * PUBLIC_READ_TIMEOUT_MS)
    expect(answerOf(first).response.status).toBe(503)
    expect(answerOf(first).at).toBe(2 * PUBLIC_READ_TIMEOUT_MS)
    expect(backend.reads).toBe(2)
    // Not remembered: the next request reads, and gets the page.
    backend.mode = 'answering'
    const next = send(CHECKED)
    await vi.advanceTimersByTimeAsync(0)
    expect(answerOf(next).response.status).toBe(200)
    expect(backend.reads).toBe(3)
  })

  it('a second failed check within 10 s is remembered, also by time limits only', async () => {
    backend.mode = 'silent'
    const first = send(PATH)
    await vi.advanceTimersByTimeAsync(2 * PUBLIC_READ_TIMEOUT_MS)
    expect(answerOf(first).response.status).toBe(503)
    // 4 s later (7 s), still hanging: checked again, and failed again at 10 s.
    await vi.advanceTimersByTimeAsync(4000)
    const second = send(CHECKED)
    await vi.advanceTimersByTimeAsync(2 * PUBLIC_READ_TIMEOUT_MS)
    expect(answerOf(second).response.status).toBe(503)
    expect(backend.reads).toBe(4)
    // Now remembered: 503 at once, with no read, on every checked path.
    const after = send('/fixture-writer')
    await vi.advanceTimersByTimeAsync(0)
    expect(answerOf(after).response.status).toBe(503)
    expect(backend.reads).toBe(4)
  })

  it('a failure by time limits only more than 10 s after the last failed check is again not remembered', async () => {
    backend.mode = 'silent'
    const first = send(PATH)
    await vi.advanceTimersByTimeAsync(2 * PUBLIC_READ_TIMEOUT_MS)
    expect(answerOf(first).response.status).toBe(503)
    await vi.advanceTimersByTimeAsync(10_001)
    const second = send(PATH)
    await vi.advanceTimersByTimeAsync(2 * PUBLIC_READ_TIMEOUT_MS)
    expect(answerOf(second).response.status).toBe(503)
    const third = send(PATH)
    await vi.advanceTimersByTimeAsync(0)
    expect(
      third.response,
      'checked again, not answered at once'
    ).toBeUndefined()
    expect(backend.reads).toBe(5)
    await vi.advanceTimersByTimeAsync(2 * PUBLIC_READ_TIMEOUT_MS)
  })

  it('two paths whose checks fail together are one event: not remembered; the next round is', async () => {
    backend.mode = 'silent'
    // Two readers right after a push, on two articles, at the same moment.
    const both = [send(PATH), send(CHECKED)]
    await vi.advanceTimersByTimeAsync(2 * PUBLIC_READ_TIMEOUT_MS)
    for (const one of both) {
      expect(answerOf(one).response.status).toBe(503)
      expect(answerOf(one).at).toBe(2 * PUBLIC_READ_TIMEOUT_MS)
    }
    expect(backend.reads).toBe(4)
    // Not remembered: the next request checks again.
    const next = send(PATH)
    await vi.advanceTimersByTimeAsync(0)
    expect(next.response, 'checked again, not answered at once').toBeUndefined()
    // That check started after the failure was noted: when it fails too, by
    // the end of this second round, the hanging backend is remembered.
    await vi.advanceTimersByTimeAsync(2 * PUBLIC_READ_TIMEOUT_MS)
    expect(answerOf(next).response.status).toBe(503)
    expect(answerOf(next).at).toBe(4 * PUBLIC_READ_TIMEOUT_MS)
    expect(backend.reads).toBe(6)
    const after = send('/fixture-writer')
    await vi.advanceTimersByTimeAsync(0)
    expect(answerOf(after).response.status).toBe(503)
    expect(backend.reads).toBe(6)
  })

  it('a check that started after a noted failure counts, though a failure that ran alongside that one was noted later', async () => {
    backend.mode = 'silent'
    const a = send(PATH) // fails at 3000: noted
    await vi.advanceTimersByTimeAsync(1000)
    const b = send(CHECKED) // ran alongside A; fails at 4000
    await vi.advanceTimersByTimeAsync(2500)
    // At 3500: A's failure is noted, B's is not yet.
    expect(answerOf(a).response.status).toBe(503)
    expect(b.response).toBeUndefined()
    const c = send('/fixture-writer/the-third') // starts after A's note
    await vi.advanceTimersByTimeAsync(2 * PUBLIC_READ_TIMEOUT_MS)
    expect(answerOf(b).response.status).toBe(503)
    expect(answerOf(c).response.status).toBe(503)
    expect(answerOf(c).at).toBe(3500 + 2 * PUBLIC_READ_TIMEOUT_MS)
    // C is a second failure after A's note: remembered.
    const readsBefore = backend.reads
    const after = send(PATH)
    await vi.advanceTimersByTimeAsync(0)
    expect(answerOf(after).response.status).toBe(503)
    expect(backend.reads).toBe(readsBefore)
  })

  it.each(['refused', 'failing'] as const)(
    '%s (no answer, or a 5xx): remembered at once, as before',
    async (mode) => {
      backend.mode = mode
      const first = send(PATH)
      await vi.advanceTimersByTimeAsync(0)
      expect(answerOf(first).response.status).toBe(503)
      expect(answerOf(first).at).toBe(0)
      expect(backend.reads).toBe(2)
      const next = send(CHECKED)
      await vi.advanceTimersByTimeAsync(0)
      expect(answerOf(next).response.status).toBe(503)
      expect(backend.reads).toBe(2)
    }
  )

  it('a dead backend still answers 503 by the second limit', async () => {
    backend.mode = 'delayed'
    // Each read would answer only after three limits.
    backend.delayMs = 3 * PUBLIC_READ_TIMEOUT_MS
    const sent = send(PATH)
    await vi.advanceTimersByTimeAsync(3 * PUBLIC_READ_TIMEOUT_MS)
    const { response, at } = answerOf(sent)
    expect(response.status).toBe(503)
    expect(at).toBe(2 * PUBLIC_READ_TIMEOUT_MS)
    expect(backend.startedAt).toEqual([0, PUBLIC_READ_TIMEOUT_MS])
  })
})

describe('mixed failures, and a backend that hangs for a minute', () => {
  const PATH = '/fixture-writer/the-lamp'

  it('the first read hangs and the retry gets a 5xx: 503 when the first read ends, remembered at once', async () => {
    backend.next = ['hang', '5xx']
    const sent = send(PATH)
    await vi.advanceTimersByTimeAsync(2 * PUBLIC_READ_TIMEOUT_MS)
    expect(answerOf(sent).response.status).toBe(503)
    expect(answerOf(sent).at).toBe(2 * PUBLIC_READ_TIMEOUT_MS)
    const next = send(CHECKED)
    await vi.advanceTimersByTimeAsync(0)
    expect(answerOf(next).response.status).toBe(503)
    expect(backend.reads).toBe(2)
  })

  it('the first read gets a 5xx and the retry hangs: 503 at one limit, remembered at once', async () => {
    backend.next = ['5xx', 'hang']
    const sent = send(PATH)
    await vi.advanceTimersByTimeAsync(2 * PUBLIC_READ_TIMEOUT_MS)
    expect(answerOf(sent).response.status).toBe(503)
    expect(answerOf(sent).at).toBe(PUBLIC_READ_TIMEOUT_MS)
    const next = send(CHECKED)
    await vi.advanceTimersByTimeAsync(0)
    expect(answerOf(next).response.status).toBe(503)
    expect(backend.reads).toBe(2)
  })

  it('the retry gets a wrong answer while the first read hangs: unchecked, never 503, and not remembered', async () => {
    backend.next = ['hang', 'threw']
    const sent = send(PATH)
    await vi.advanceTimersByTimeAsync(2 * PUBLIC_READ_TIMEOUT_MS)
    // The wrong answer decides once the first read has ended: the backend
    // answered, so the page renders and reads for itself.
    expect(answerOf(sent).response.status).toBe(200)
    expect(forwarded(answerOf(sent).response, ARTICLE_ROUTE_HEADER)).toBe(
      'unknown'
    )
    expect(answerOf(sent).at).toBe(2 * PUBLIC_READ_TIMEOUT_MS)
    const next = send(CHECKED)
    await vi.advanceTimersByTimeAsync(0)
    expect(answerOf(next).response.status).toBe(200)
    expect(backend.reads).toBe(3)
  })

  it('the retry gets a wrong answer while the first read still runs: the first read answers', async () => {
    backend.next = [{ delayMs: 2500 }, 'threw']
    const sent = send(PATH)
    await vi.advanceTimersByTimeAsync(2500)
    expect(answerOf(sent).response.status).toBe(200)
    expect(forwarded(answerOf(sent).response, ARTICLE_ROUTE_HEADER)).toBe(
      'found a1:1'
    )
    expect(answerOf(sent).at).toBe(2500)
  })

  /**
   * A backend silent for 60 s, with a new writer path every `everyMs`, so no
   * request shares another's read. Counts the requests that waited the full
   * check (503 after about 3 s; the rest got 503 at once from the memory)
   * and the backend reads.
   */
  async function hangForAMinute(everyMs: number) {
    backend.mode = 'silent'
    const sent: { one: ReturnType<typeof send>; at: number }[] = []
    for (let t = 0; t < 60_000; t += everyMs) {
      sent.push({ one: send(`/w${t}`), at: performance.now() })
      await vi.advanceTimersByTimeAsync(everyMs)
    }
    await vi.advanceTimersByTimeAsync(2 * PUBLIC_READ_TIMEOUT_MS)
    for (const { one } of sent) expect(answerOf(one).response.status).toBe(503)
    const waited = sent.filter(
      ({ one, at }) => answerOf(one).at - at >= 2 * PUBLIC_READ_TIMEOUT_MS - 100
    ).length
    return { waited, reads: backend.reads }
  }

  // The same steady state as before the timeouts-only rule (bcc80fbb1: 18
  // waits and 36 reads at 1/s; 180 and 360 at 10/s): the checks that were
  // already running when the outage was declared renew it as they fail. The
  // rule's one cost is the extra first round of waits at the start. Without
  // renewal it was 25 and 50, and 250 and 500.
  it('one request a second: about as many full waits and reads as before the rule', async () => {
    expect(await hangForAMinute(1000)).toEqual({ waited: 21, reads: 42 })
  })

  it('ten requests a second: about as many full waits and reads as before the rule', async () => {
    expect(await hangForAMinute(100)).toEqual({ waited: 205, reads: 410 })
  }, 60_000)
})
