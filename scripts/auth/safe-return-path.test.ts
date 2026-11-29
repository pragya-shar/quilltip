import { describe, expect, it } from 'vitest'

import {
  buildLoginHref,
  buildRegisterHref,
  getSafeReturnPath,
  resolveAuthReturnPath,
} from '../../lib/auth/safeReturnPath'
import {
  buildWelcomeHref,
  welcomeDestination,
} from '../../lib/profile/welcomeDestination'
import {
  FIXTURE_ARTICLE_PATH,
  FIXTURE_WRITER,
  fixtureArticlePath,
} from '../perf/convex-fixture'

// The post-sign-in return path (#814): kept as written when it lands on this
// site with one leading slash as a browser resolves it, and when one more
// decode could not change its shape; refused otherwise.

const ORIGIN = 'https://www.example.test'
const FALLBACK = '/fallback'

/** Where a browser on `ORIGIN` would go for `path`. */
function destination(path: string): URL {
  return new URL(path, ORIGIN)
}

/**
 * Whether a layer that decodes the path and resolves it again (up to three
 * times) would get two leading slashes or another origin.
 */
function leavesAfterDecoding(path: string): boolean {
  let candidate = destination(path).pathname
  for (let round = 0; round < 3; round += 1) {
    try {
      candidate = decodeURIComponent(candidate)
    } catch {
      return false
    }
    const url = destination(candidate)
    if (url.origin !== ORIGIN || url.pathname.startsWith('//')) return true
    candidate = url.pathname
  }
  return false
}

describe('ordinary return paths are kept as written', () => {
  it.each([
    '/',
    '/write',
    '/write?desk=writing',
    '/#try-it',
    '/support',
    '/articles',
    '/library',
    '/settings',
    '/dashboard/stats',
    '/dashboard?tab=stats',
    '/wallet/practice',
    '/writer/an-article',
    '/writer/an-article?highlight=abc#p2',
    '/writer/an-article?bookmark=1',
    '/chris/untitled',
    '/articles?tag=a//b',
    '/a?b=c#//d',
    '/?//other.example',
    '/#//other.example',
    '/a/../b',
    '/a/./b',
    '/café/article',
    '/caf%C3%A9/article',
    '/%E6%97%A5%E6%9C%AC/%F0%9F%93%9D',
    '/a%20b',
    '/%20x',
    '/100%',
    '/@other.example',
    '/＠other.example',
    '/:443/x',
  ])('keeps %s', (path) => {
    expect(getSafeReturnPath(path, FALLBACK)).toBe(path)
  })

  it('keeps the fixture writer and article paths', () => {
    for (const path of [
      `/${FIXTURE_WRITER}`,
      `/${FIXTURE_WRITER}?tab=articles&page=2`,
      FIXTURE_ARTICLE_PATH,
      `${FIXTURE_ARTICLE_PATH}?highlight=h1#passage-3`,
      fixtureArticlePath(2),
    ]) {
      expect(getSafeReturnPath(path, FALLBACK)).toBe(path)
    }
  })

  // Only the resolved path is checked: the query and the hash are kept as
  // written, encoded slashes and percent signs included.
  it.each([
    '/search?q=100%25&u=%2Fx',
    '/articles?q=%2F%5C%25%00',
    '/articles?q=%7F',
    '/writer/an-article#%2F%25%5C%0A',
    '/writer/an-article?u=%252F#x%2Fy',
  ])('keeps %s, whose query or hash holds encoded characters', (path) => {
    expect(getSafeReturnPath(path, FALLBACK)).toBe(path)
  })

  it('trims surrounding spaces and nothing else', () => {
    expect(getSafeReturnPath('  /write?x=1 ', FALLBACK)).toBe('/write?x=1')
  })

  it('keeps a very long ordinary path', () => {
    const long = `/writer/${'a'.repeat(20_000)}?q=${'b'.repeat(20_000)}`
    expect(getSafeReturnPath(long, FALLBACK)).toBe(long)
  })
})

describe('values that are not a path on this site are refused', () => {
  it.each([
    null,
    undefined,
    '',
    '   ',
    'write',
    'https://other.example',
    'HTTPS://other.example',
    '//other.example',
    ' //other.example',
    '/\\other.example',
    '\\\\other.example',
    '/\tother.example',
    '/\t/other.example',
    '/\n/other.example',
    '/\r\n/other.example',
    '/\u0000/other.example',
    'javascript:alert(1)',
    'data:text/html,x',
    '/write?q=\u007f',
  ])('refuses %j', (path) => {
    expect(getSafeReturnPath(path, FALLBACK)).toBe(FALLBACK)
  })
})

describe('paths that resolve to two leading slashes are refused (#814)', () => {
  // A browser removes dot segments before it goes, so these resolve to a path
  // that starts with two slashes.
  it.each([
    '/.//other.example',
    '/..//other.example/x',
    '/a/..//other.example',
    '/a/b/../..//other.example',
    '/././/other.example?x=1',
    '/.//other.example#frag',
    '/.//other.example/write',
    '/.//other.example/100%',
  ])('refuses %s', (path) => {
    expect(destination(path).pathname.startsWith('//')).toBe(true)
    expect(getSafeReturnPath(path, FALLBACK)).toBe(FALLBACK)
  })

  // `%2e` is a dot to the resolver; it is not in the encoded-character rule,
  // so these rely on resolution alone.
  it.each([
    '/%2e//other.example',
    '/%2E//other.example',
    '/%2e%2e//other.example',
    '/%2E%2e//other.example',
    '/.%2e//other.example',
    '/%2e.//other.example',
    '/a/%2e%2e//other.example',
    '/x/%2E%2E/%2E%2E//other.example',
  ])('refuses %s, an encoded dot segment', (path) => {
    expect(destination(path).pathname.startsWith('//')).toBe(true)
    expect(getSafeReturnPath(path, FALLBACK)).toBe(FALLBACK)
  })

  it.each(['/%2e/write', '/%2E%2E/write', '/a/%2e%2e/b', '/a/.%2e/b'])(
    'keeps %s, an encoded dot segment that resolves to one leading slash',
    (path) => {
      expect(destination(path).pathname.startsWith('//')).toBe(false)
      expect(getSafeReturnPath(path, FALLBACK)).toBe(path)
    }
  )

  // `trim()` also removes whitespace that a URL parser keeps (U+00A0,
  // U+2028, U+FEFF, U+3000), so the path that is resolved must be the
  // trimmed one, the one returned. Resolved untrimmed, these would read as
  // `/%C2%A0//…` and pass, and the browser would go to `//…`.
  it.each([
    ' /.//other.example',
    ' /%2e//other.example',
    '/.//other.example ',
    '/%2e//other.example ',
    '\u00a0/.//other.example',
    '\u00a0/%2e//other.example',
    '\u2028/.//other.example',
    '\ufeff/%2e//other.example',
    '\u3000/.//other.example',
    '/.//other.example\u00a0',
    '\t/.//other.example',
  ])(
    'refuses %j, whitespace around a path that resolves to two leading slashes',
    (path) => {
      expect(destination(path.trim()).pathname.startsWith('//')).toBe(true)
      expect(getSafeReturnPath(path, FALLBACK)).toBe(FALLBACK)
    }
  )

  it('refuses a very long path that resolves to two leading slashes', () => {
    const long = `/${'./'.repeat(10_000)}/other.example`
    expect(destination(long).pathname).toBe('//other.example')
    expect(getSafeReturnPath(long, FALLBACK)).toBe(FALLBACK)
    const climb = `${'/a'.repeat(5_000)}${'/..'.repeat(5_000)}//other.example`
    expect(getSafeReturnPath(climb, FALLBACK)).toBe(FALLBACK)
  })
})

describe('paths whose shape one more decode would change are refused', () => {
  // An encoded slash, backslash, percent sign or control character in the
  // resolved path, in either letter case, also double encoded.
  it.each([
    '/%2F/x',
    '/%2f%2fx',
    '/%5C/x',
    '/%5cx',
    '/%09/x',
    '/%0A/x',
    '/%0D%0A/x',
    '/%2e%2e%2f%2fx',
    '/%252F/x',
    '/%252e//x',
    '/%25252F/x',
    '/%00/x',
    '/%1f/x',
    '/%7f/x',
    '/%7F/x',
    '/a/%2F/x',
    '/http%3A%2F%2Fother.example',
    '/%2F/other.example?q=100%',
    '/%2F/other.example#%E0',
  ])('refuses %s', (path) => {
    expect(getSafeReturnPath(path, FALLBACK)).toBe(FALLBACK)
  })
})

describe('every accepted path lands on this site with one leading slash', () => {
  const candidates = [
    '/',
    '/write',
    '/a/../b',
    '/..',
    '/./',
    '/.//other.example',
    '/..//other.example',
    '/%2e//other.example',
    '/x/%2e%2e//other.example',
    '/. /other.example',
    '/ /other.example',
    '/　/other.example',
    '/?//other.example',
    '/#//other.example',
    '/;//other.example',
    '/@other.example',
    '/%2F/other.example',
    '/%5C/other.example',
    '/%09/other.example',
    '/%252F/other.example',
    '/%2e%2e%2f%2fother.example',
    '/%E3%80%80/other.example',
    '/%3F//other.example',
    '/%23//other.example',
    '/x%2e%2e//other.example',
  ]

  it.each(candidates)('%s', (candidate) => {
    const safe = getSafeReturnPath(candidate, '/')
    const url = destination(safe)
    expect(url.origin).toBe(ORIGIN)
    expect(url.pathname.startsWith('//')).toBe(false)
    // And no later decode changes that.
    expect(leavesAfterDecoding(safe)).toBe(false)
  })
})

describe('every consumer goes through the check', () => {
  const reader = (record: Record<string, string>) => ({
    get: (name: string) => record[name] ?? null,
  })

  it('the sign-in page reads redirect, then returnTo, then next', () => {
    const all = { redirect: '/a', returnTo: '/b', next: '/c' }
    expect(resolveAuthReturnPath(reader(all))).toBe('/a')
    expect(resolveAuthReturnPath(reader({ returnTo: '/b', next: '/c' }))).toBe(
      '/b'
    )
    expect(resolveAuthReturnPath(reader({ next: '/c' }))).toBe('/c')
  })

  it('the sign-in page falls through an unsafe value to the next one', () => {
    expect(
      resolveAuthReturnPath(
        reader({ redirect: '/.//other.example', returnTo: '/write' })
      )
    ).toBe('/write')
    expect(
      resolveAuthReturnPath(
        reader({ returnTo: '/%2F/other.example', next: '/library' })
      )
    ).toBe('/library')
    expect(resolveAuthReturnPath(reader({ next: '/..//other.example' }))).toBe(
      '/'
    )
    expect(resolveAuthReturnPath(reader({ returnTo: '/write' }))).toBe('/write')
  })

  it('the sign-in and sign-up links drop an unsafe path and keep a safe one', () => {
    expect(buildLoginHref('/.//other.example')).toBe('/login?returnTo=%2F')
    expect(buildRegisterHref('/%2F/other.example')).toBe(
      '/register?returnTo=%2F'
    )
    expect(buildLoginHref('/writer/an-article?highlight=abc#p2')).toBe(
      '/login?returnTo=%2Fwriter%2Fan-article%3Fhighlight%3Dabc%23p2'
    )
  })

  it('the welcome step drops an unsafe path and keeps a safe one', () => {
    expect(welcomeDestination('/.//other.example')).toBe('/write')
    expect(buildWelcomeHref('/.//other.example')).toBe('/welcome')
    expect(welcomeDestination('/articles')).toBe('/articles')
    expect(buildWelcomeHref('/articles')).toBe('/welcome?next=%2Farticles')
  })
})
