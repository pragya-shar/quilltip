import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { proxy } from '../../proxy'
import { ARTICLE_ROUTE_HEADER } from '../../lib/seo/articleRoute'

/**
 * The proxy hands the page the request headers it passes on; Next.js then
 * replaces the incoming headers with exactly that set (`x-middleware-override-
 * headers` lists them, `x-middleware-request-<name>` carries each value). A
 * client's copy of the internal route header must never be in it.
 *
 * A stand-in backend answers the checks. (An unreachable backend is an outage
 * since #609: the proxy answers 503 and passes nothing on; see
 * outage-proxy.test.ts.)
 */

const FORGED = 'found forged:1'
/** A handle the stand-in backend knows nothing about. */
const MISSING_WRITER = 'nobody-here'
const passed = (response: Response) => ({
  names: (response.headers.get('x-middleware-override-headers') ?? '').split(
    ','
  ),
  route: response.headers.get(`x-middleware-request-${ARTICLE_ROUTE_HEADER}`),
})

const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL
beforeAll(() => {
  process.env.NEXT_PUBLIC_CONVEX_URL = 'http://127.0.0.1:3299'
  vi.stubGlobal(
    'fetch',
    async (_input: RequestInfo | URL, init?: RequestInit) => {
      const { path, args } = JSON.parse(String(init?.body)) as {
        path: string
        args: [{ username?: string; slug?: string }]
      }
      const value =
        path === 'publicRoutes:publicRouteExists'
          ? false
          : JSON.stringify(args).includes(MISSING_WRITER) ||
              // No handle starts with "_" (lib/profile/handleRules.ts).
              args[0].username?.startsWith('_')
            ? { kind: 'missing' }
            : args[0].slug
              ? { kind: 'found', version: 'a1:1' }
              : { kind: 'found' }
      return Response.json({ status: 'success', value, logLines: [] })
    }
  )
})
afterAll(() => {
  process.env.NEXT_PUBLIC_CONVEX_URL = convexUrl
  vi.unstubAllGlobals()
})

const load = (path: string, headers: Record<string, string> = {}) =>
  proxy(
    new NextRequest(`http://localhost${path}`, {
      headers: {
        accept: 'text/html',
        [ARTICLE_ROUTE_HEADER]: FORGED,
        ...headers,
      },
    })
  )

test.each(['/signin', '/you', '/'])(
  'a full load of %s passes on no route header',
  async (path) => {
    const { names, route } = passed(await load(path))
    // The proxy did pass the request's headers on, just not this one.
    expect(names).toContain('accept')
    expect(names).not.toContain(ARTICLE_ROUTE_HEADER)
    expect(route).toBeNull()
  }
)

test('a redirected path passes on no route header', async () => {
  // The old article list is a permanent redirect to the home page.
  const response = await load('/articles')
  expect(response.status).toBe(308)
  expect(new URL(response.headers.get('location')!).pathname).toBe('/')
  const { route } = passed(response)
  expect(response.headers.get('x-middleware-override-headers')).toBeNull()
  expect(route).toBeNull()
})

test.each([
  ['an article', '/fixture-writer/an-article', 'found a1:1'],
  // Writer pages carry the proxy's answer too since #609, without a version.
  ['a writer', '/fixture-writer', 'found'],
])("%s load passes on only the proxy's own answer", async (_, path, answer) => {
  const { names, route } = passed(await load(path))
  expect(names).toContain(ARTICLE_ROUTE_HEADER)
  expect(route).toBe(answer)
})

test.each([
  ['a navigation', { rsc: '1' }],
  ['a prefetch', { rsc: '1', 'next-router-prefetch': '1' }],
])(
  '%s request marked as RSC passes on no route header',
  async (_kind, headers) => {
    const { names, route } = passed(
      await load('/fixture-writer/an-article', headers)
    )
    expect(names).not.toContain(ARTICLE_ROUTE_HEADER)
    expect(route).toBeNull()
  }
)

test('a forged "missing" on an article load is replaced by the proxy\'s answer', async () => {
  const { route } = passed(
    await load('/fixture-writer/an-article', {
      [ARTICLE_ROUTE_HEADER]: 'missing',
    })
  )
  expect(route).toBe('found a1:1')
})

// A missing writer, article or page: the proxy passes the request on with
// its headers and the "missing" answer, and sets no status. The page reads
// the answer and calls notFound(), which sets the 404 and renders the
// route's not-found screen in the shell, with the request's nonce. A status
// set here makes the host serve the site's prerendered 404 instead, whose
// inline scripts carry no nonce. The proxy names no address to fetch either:
// a rewrite carried the request's host, which a server bound to 127.0.0.1
// alone took for another site and fetched from localhost, timing out (#542).
test.each([
  ['a missing writer', `/${MISSING_WRITER}`],
  ['a missing article', `/${MISSING_WRITER}/no-such-article`],
  ['a missing page', `/${MISSING_WRITER}-page`],
  ['a missing writer, by HEAD', `/${MISSING_WRITER}`, 'HEAD'],
])(
  '%s goes on to its page with no status of its own and no rewrite',
  async (_, path, method = 'GET') => {
    const response = await proxy(
      new NextRequest(`http://localhost${path}`, {
        method,
        headers: { accept: 'text/html', [ARTICLE_ROUTE_HEADER]: FORGED },
      })
    )
    // The same answer as a found page's: only the route header differs.
    const found = await load('/fixture-writer')
    expect(response.status).toBe(found.status)
    expect(response.status).toBe(200)
    expect(response.headers.get('x-middleware-rewrite')).toBeNull()
    expect(response.headers.get('x-middleware-next')).toBe('1')
    expect(response.headers.get('location')).toBeNull()
    const { names, route } = passed(response)
    expect(names).toContain('accept')
    expect(route).toBe('missing')
  }
)

// A first segment no handle can have (it starts with "_"): never a link to a
// writer or an article, and Next.js serves pages of its own at some of these
// addresses. The proxy's "missing" answer keeps its 404 there, so the host
// answers them as before; the request headers and the route answer pass on
// as for every other path.
test.each([
  '/_global-error',
  '/_not-found',
  '/_anything',
  // A framework word in another case: not excluded by publicContentPath
  // (exact case), so the check runs, and the rule keeps the 404.
  '/_NEXT',
  '/_Vercel',
  '/_global-error/x',
  '/_not-found/x',
  '/_anything/x',
])('%s, which no handle can start, keeps the 404', async (path) => {
  const response = await load(path)
  expect(response.status).toBe(404)
  expect(response.headers.get('x-middleware-rewrite')).toBeNull()
  expect(response.headers.get('x-middleware-next')).toBe('1')
  const { names, route } = passed(response)
  expect(names).toContain('accept')
  expect(route).toBe('missing')
})
