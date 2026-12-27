// @vitest-environment happy-dom
/**
 * Product analytics consent, opt-out, DNT/GPC, private-route exclusion, and
 * page-speed reporting: proves exactly what leaves the browser in each state.
 */
import { act, createElement, useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let currentPathname = '/articles'
const reporterMounts = vi.fn()
// Reporter imports started by the next/dynamic stand-in, so a test can wait
// for them to finish instead of counting timer ticks.
const reporterLoads: Promise<unknown>[] = []

vi.mock('../../components/analytics/analytics.css', () => ({}))
vi.mock('next/navigation', () => ({ usePathname: () => currentPathname }))
vi.mock('next/link', () => import('../../e2e/fixtures/nft/link'))
// next/dynamic loads the reporter on demand; here it loads at once.
vi.mock('next/dynamic', () => ({
  default: (load: () => Promise<React.ComponentType>) =>
    function Dynamic() {
      const [Loaded, setLoaded] = useState<React.ComponentType | null>(null)
      useEffect(() => {
        const loading = load().then((component) => setLoaded(() => component))
        reporterLoads.push(loading)
      }, [])
      return Loaded ? createElement(Loaded) : null
    },
}))
// One measurement per mounted reporter, as Next.js reports buffered entries.
vi.mock('next/web-vitals', () => ({
  useReportWebVitals: (
    report: (metric: { name: string; value: number; rating: string }) => void
  ) => {
    useEffect(() => {
      reporterMounts()
      report({ name: 'LCP', value: 1873.4, rating: 'good' })
    }, [report])
  },
}))

const sent: {
  event: string
  distinctId: string
  path?: string
  properties: Record<string, unknown>
}[] = []
const sentRequests: { url: string; init: RequestInit; rawBody: string }[] = []
let root: Root
let container: HTMLElement

async function flush() {
  for (let index = 0; index < 5; index++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
}

/** Lets every started reporter import finish and render. */
async function settle() {
  await flush()
  await act(async () => {
    await Promise.all(reporterLoads)
  })
  await flush()
}

async function renderConsent() {
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.resetModules()
  const { AnalyticsConsent } =
    await import('../../components/analytics/AnalyticsConsent')
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(createElement(AnalyticsConsent)))
  await flush()
}

function button(name: string): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find(
    (element) => element.textContent === name
  )
  if (!found) throw new Error(`No ${name} button`)
  return found
}

function stubBrowserSignals(
  overrides: {
    doNotTrack?: string | null
    globalPrivacyControl?: boolean
  } = {}
) {
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const rawBody = String(init.body ?? '')
    sentRequests.push({ url, init, rawBody })
    sent.push(JSON.parse(rawBody))
    return new Response(null, { status: 204 })
  })
  vi.stubGlobal('navigator', {
    ...navigator,
    doNotTrack: overrides.doNotTrack ?? null,
    globalPrivacyControl: overrides.globalPrivacyControl ?? false,
    sendBeacon: (url: string, body: string) => {
      sentRequests.push({ url, init: { method: 'POST', body }, rawBody: body })
      sent.push(JSON.parse(body))
      return true
    },
  })
}

beforeEach(() => {
  currentPathname = '/articles'
  sent.length = 0
  sentRequests.length = 0
  reporterLoads.length = 0
  reporterMounts.mockClear()
  window.localStorage.clear()
  window.history.replaceState(null, '', '/articles?email=someone@example.com')
  stubBrowserSignals()
})

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

test('before a choice, nothing is measured or sent and no id is stored', async () => {
  await renderConsent()
  await settle()
  expect(container.textContent).toContain('Allow')
  expect(reporterMounts).not.toHaveBeenCalled()
  expect(sent).toEqual([])
  expect(window.localStorage.getItem('quilltip.analytics-id')).toBeNull()
})

test('after "No thanks", nothing is measured or sent and no id is stored', async () => {
  await renderConsent()
  await act(async () => button('No thanks').click())
  await settle()
  expect(reporterMounts).not.toHaveBeenCalled()
  expect(sent).toEqual([])
  expect(window.localStorage.getItem('quilltip.analytics-consent')).toBe(
    'denied'
  )
  expect(window.localStorage.getItem('quilltip.analytics-id')).toBeNull()
})

test('after "Allow", pageview and web_vital carry only safe public paths and fixed properties', async () => {
  await renderConsent()
  await act(async () => button('Allow').click())
  await vi.waitFor(() => expect(reporterMounts).toHaveBeenCalledTimes(1), {
    timeout: 5000,
  })
  await settle()
  expect(reporterMounts).toHaveBeenCalledTimes(1)

  const storedId = window.localStorage.getItem('quilltip.analytics-id')
  expect(storedId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  )

  const pageview = sent.find((event) => event.event === '$pageview')
  expect(pageview).toEqual({
    event: '$pageview',
    distinctId: storedId,
    path: '/articles',
    properties: {},
  })

  const vital = sent.find((event) => event.event === 'web_vital')
  expect(vital).toEqual({
    event: 'web_vital',
    distinctId: storedId,
    path: '/articles',
    properties: {
      metric: 'LCP',
      rating: 'good',
      band: '1500-1999',
      route: 'articles',
    },
  })
  expect(
    sentRequests.every(
      (req) =>
        req.init.mode === 'cors' &&
        req.init.referrerPolicy === 'no-referrer' &&
        req.init.credentials === 'omit'
    )
  ).toBe(true)
  expect(JSON.stringify(sent)).not.toContain('someone@example.com')
  expect(JSON.stringify(sent)).not.toContain('device')
})

test('sent payloads carry page kind only: no article link, writer handle, title, referrer, or error leaves the browser', async () => {
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    document.title = 'Notes on the Analytical Engine · ada_lovelace · Quilltip'
    Object.defineProperty(document, 'referrer', {
      configurable: true,
      value: 'https://quilltip.test/charles_babbage/difference-engine',
    })

    // Writer page -> '/[writer]'.
    currentPathname = '/ada_lovelace'
    window.history.replaceState(null, '', '/ada_lovelace?from=secret_ref#bio')
    await renderConsent()
    await act(async () => button('Allow').click())
    await vi.waitFor(() => expect(reporterMounts).toHaveBeenCalledTimes(1), {
      timeout: 5000,
    })
    await settle()

    expect(sent.find((e) => e.event === '$pageview')?.path).toBe('/[writer]')
    expect(sent.find((e) => e.event === 'web_vital')).toMatchObject({
      path: '/[writer]',
      properties: {
        metric: 'LCP',
        rating: 'good',
        band: '1500-1999',
        route: 'other',
      },
    })

    // Navigate to an article page -> '/[writer]/[article]', even when fetch fails.
    const countBeforeArticle = sent.length
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      const rawBody = String(init.body ?? '')
      sentRequests.push({ url, init, rawBody })
      sent.push(JSON.parse(rawBody))
      throw new Error('network down')
    })
    currentPathname = '/ada_lovelace/notes-on-the-analytical-engine'
    window.history.pushState(
      null,
      '',
      '/ada_lovelace/notes-on-the-analytical-engine?token=secret_tok#s-1'
    )
    await act(async () => {
      const { AnalyticsConsent } =
        await import('../../components/analytics/AnalyticsConsent')
      root.render(createElement(AnalyticsConsent))
    })
    await settle()

    const articleEvents = sent.slice(countBeforeArticle)
    expect(articleEvents.find((e) => e.event === '$pageview')?.path).toBe(
      '/[writer]/[article]'
    )

    // Navigate to a second article -> counts a second '/[writer]/[article]' visit.
    const countBeforeSecond = sent.length
    currentPathname = '/grace_hopper/compiler-notes'
    window.history.pushState(null, '', '/grace_hopper/compiler-notes')
    await act(async () => {
      const { AnalyticsConsent } =
        await import('../../components/analytics/AnalyticsConsent')
      root.render(createElement(AnalyticsConsent))
    })
    await settle()
    const secondArticlePageviews = sent
      .slice(countBeforeSecond)
      .filter((e) => e.event === '$pageview')
    expect(secondArticlePageviews).toHaveLength(1)
    expect(secondArticlePageviews[0]?.path).toBe('/[writer]/[article]')

    // Home -> '/'.
    currentPathname = '/'
    window.history.pushState(null, '', '/')
    await act(async () => {
      const { AnalyticsConsent } =
        await import('../../components/analytics/AnalyticsConsent')
      root.render(createElement(AnalyticsConsent))
    })
    await settle()
    expect(sent.at(-1)?.path).toBe('/')

    // Inspect EVERY outbound request (URL, options, headers, raw JSON body) and console output.
    expect(sentRequests.length).toBeGreaterThanOrEqual(4)
    for (const req of sentRequests) {
      expect(req.url).toBe('/api/analytics')
      expect(req.init.mode).toBe('cors')
      expect(req.init.credentials).toBe('omit')
      expect(req.init.referrerPolicy).toBe('no-referrer')
      expect(req.init.keepalive).toBe(true)
    }
    const wire = JSON.stringify({
      sentRequests,
      errors: errorSpy.mock.calls,
      warns: warnSpy.mock.calls,
    })
    for (const forbidden of [
      'ada_lovelace',
      'notes-on-the-analytical-engine',
      'Notes on the Analytical Engine',
      'charles_babbage',
      'difference-engine',
      'grace_hopper',
      'compiler-notes',
      'secret_ref',
      'secret_tok',
      'network down',
      'device',
    ]) {
      expect(wire, forbidden).not.toContain(forbidden)
    }
  } finally {
    errorSpy.mockRestore()
    warnSpy.mockRestore()
  }
})

test('withdrawing consent clears the stored identifier and stops sending at once', async () => {
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.resetModules()
  const { setAnalyticsVisitor, track } =
    await import('../../lib/analytics/track')
  const { writeConsent } = await import('../../lib/analytics/consent')
  setAnalyticsVisitor('signed-out')

  writeConsent('granted')
  track('$pageview')
  expect(sent).toHaveLength(1)
  expect(window.localStorage.getItem('quilltip.analytics-id')).not.toBeNull()

  writeConsent('denied')
  expect(window.localStorage.getItem('quilltip.analytics-id')).toBeNull()
  track('$pageview')
  expect(sent).toHaveLength(1)
})

test('DNT or GPC enabled after opt-in clears the stored identifier and stops sending', async () => {
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.resetModules()
  const { setAnalyticsVisitor, track } =
    await import('../../lib/analytics/track')
  const { readConsent, writeConsent } =
    await import('../../lib/analytics/consent')
  setAnalyticsVisitor('signed-out')

  writeConsent('granted')
  track('$pageview')
  expect(sent).toHaveLength(1)
  expect(window.localStorage.getItem('quilltip.analytics-id')).not.toBeNull()

  // Visitor turns on Global Privacy Control after earlier opt-in.
  stubBrowserSignals({ globalPrivacyControl: true })
  expect(readConsent()).toBe('denied')
  expect(window.localStorage.getItem('quilltip.analytics-id')).toBeNull()
  track('$pageview')
  expect(sent).toHaveLength(1)

  // Same for Do Not Track.
  stubBrowserSignals({ doNotTrack: null, globalPrivacyControl: false })
  writeConsent('granted')
  track('$pageview')
  expect(sent).toHaveLength(2)
  expect(window.localStorage.getItem('quilltip.analytics-id')).not.toBeNull()

  stubBrowserSignals({ doNotTrack: '1' })
  track('$pageview')
  expect(window.localStorage.getItem('quilltip.analytics-id')).toBeNull()
  expect(sent).toHaveLength(2)
})

test('private routes, free text, identities, wallets, and secrets never leave the browser', async () => {
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.resetModules()
  const { setAnalyticsVisitor, track } =
    await import('../../lib/analytics/track')
  const { writeConsent } = await import('../../lib/analytics/consent')
  setAnalyticsVisitor('signed-out')
  writeConsent('granted')

  const privatePaths = [
    '/write',
    '/write/l-12345678-1234-1234-1234-1234567890ab',
    '/pocket',
    '/you',
    '/shelf',
    '/signin',
    '/signin/',
    '/Signin',
    '/SIGNIN',
    '/%73ignin',
    '/signin/reset#code=12345678',
    '/p/secret-share-code',
    '/dashboard/wallet',
    '/dashboard/stats',
    '/ops/chain',
    '/wallet/practice',
    '/contact',
    '/contact#volunteer',
    '/system',
  ]

  for (const privatePath of privatePaths) {
    window.history.replaceState(null, '', privatePath)
    track('$pageview', {
      email: 'reader@example.test',
      wallet: 'G'.repeat(56),
      body: 'private text',
    })
    track('web_vital', {
      metric: 'LCP',
      rating: 'good',
      band: '1500-1999',
      route: 'other',
    })
  }
  expect(sent).toEqual([])

  // feedback_sent from /you sends only the allowlisted category and omits the private path.
  window.history.replaceState(null, '', '/you')
  track('feedback_sent', {
    category: 'bug',
    message: 'free text must never leave',
    email: 'reader@example.test',
    wallet: 'G'.repeat(56),
  })
  expect(sent).toHaveLength(1)
  expect(sent[0]).toEqual({
    event: 'feedback_sent',
    distinctId: window.localStorage.getItem('quilltip.analytics-id'),
    properties: { category: 'bug' },
  })
  expect(sent[0]?.path).toBeUndefined()
  expect(JSON.stringify(sent)).not.toContain('/you')
  expect(JSON.stringify(sent)).not.toContain('free text')
  expect(JSON.stringify(sent)).not.toContain('reader@example.test')
  expect(JSON.stringify(sent)).not.toContain('G'.repeat(20))
})

test('AnalyticsConsent does not render prompt or measure vitals on a private route', async () => {
  currentPathname = '/dashboard/wallet'
  window.history.replaceState(null, '', '/dashboard/wallet')
  await renderConsent()
  await settle()
  expect(container.textContent).toBe('')
  expect(reporterMounts).not.toHaveBeenCalled()
  expect(sent).toEqual([])
})

test('first load on /contact, /contact#volunteer, and /signin shows no prompt and sends nothing, enabled or disabled', async () => {
  for (const enabled of ['true', 'false'] as const) {
    for (const [pathname, url] of [
      ['/contact', '/contact'],
      ['/contact', '/contact#volunteer'],
      ['/signin', '/signin'],
      ['/signin/', '/signin/'],
    ] as const) {
      sent.length = 0
      sentRequests.length = 0
      reporterLoads.length = 0
      reporterMounts.mockClear()
      window.localStorage.clear()
      currentPathname = pathname
      window.history.replaceState(null, '', url)
      vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', enabled)
      vi.resetModules()
      const { AnalyticsConsent } =
        await import('../../components/analytics/AnalyticsConsent')
      const { track } = await import('../../lib/analytics/track')
      const el = document.createElement('div')
      document.body.append(el)
      const localRoot = createRoot(el)
      await act(async () => localRoot.render(createElement(AnalyticsConsent)))
      await settle()
      expect(el.textContent, `${enabled} ${url}`).toBe('')
      expect(reporterMounts).not.toHaveBeenCalled()
      track('$pageview')
      expect(sent).toEqual([])
      expect(window.localStorage.getItem('quilltip.analytics-id')).toBeNull()
      await act(async () => localRoot.unmount())
      el.remove()
    }
  }
})

test('SPA navigation to /contact and /signin hides the prompt, unmounts vitals, and sends nothing', async () => {
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.resetModules()
  const { AnalyticsConsent } =
    await import('../../components/analytics/AnalyticsConsent')
  const { track } = await import('../../lib/analytics/track')

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)

  // Start on a public route before consent: prompt shows.
  currentPathname = '/articles'
  window.history.replaceState(null, '', '/articles')
  await act(async () => root.render(createElement(AnalyticsConsent)))
  await settle()
  expect(container.textContent).toContain('Allow')

  // SPA-navigate to /contact#volunteer and /signin before consent: prompt disappears, 0 events.
  for (const [nextPath, nextUrl] of [
    ['/contact', '/contact#volunteer'],
    ['/signin', '/signin'],
  ] as const) {
    currentPathname = nextPath
    window.history.pushState(null, '', nextUrl)
    await act(async () => root.render(createElement(AnalyticsConsent)))
    await settle()
    expect(container.textContent, nextUrl).toBe('')
    expect(sent).toEqual([])
  }

  // SPA-navigate back to /articles and opt in: sends pageview + web_vital.
  currentPathname = '/articles'
  window.history.pushState(null, '', '/articles')
  await act(async () => root.render(createElement(AnalyticsConsent)))
  await settle()
  await act(async () => button('Allow').click())
  await vi.waitFor(() => expect(reporterMounts).toHaveBeenCalledTimes(1), {
    timeout: 5000,
  })
  await settle()
  const countAfterArticles = sent.length
  expect(countAfterArticles).toBeGreaterThanOrEqual(2)

  // SPA-navigate to /contact#volunteer and /signin after opt-in: 0 new events, even if track() is called.
  for (const [nextPath, nextUrl] of [
    ['/contact', '/contact#volunteer'],
    ['/signin', '/signin'],
  ] as const) {
    currentPathname = nextPath
    window.history.pushState(null, '', nextUrl)
    await act(async () => root.render(createElement(AnalyticsConsent)))
    await settle()
    track('$pageview')
    track('web_vital', {
      metric: 'LCP',
      rating: 'good',
      band: '1500-1999',
      route: 'other',
    })
    expect(sent, nextUrl).toHaveLength(countAfterArticles)
  }
  expect(JSON.stringify(sent)).not.toContain('/contact')
  expect(JSON.stringify(sent)).not.toContain('/signin')

  // SPA-navigate back to /articles: resumes recording public pageview.
  currentPathname = '/articles'
  window.history.pushState(null, '', '/articles')
  await act(async () => root.render(createElement(AnalyticsConsent)))
  await settle()
  expect(sent.length).toBeGreaterThan(countAfterArticles)
  expect(sent.at(-1)?.path).toBe('/articles')
})

test('track sends nothing when disabled or without consent, even when called', async () => {
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'false')
  vi.resetModules()
  let { setAnalyticsVisitor, track } = await import('../../lib/analytics/track')
  let { writeConsent } = await import('../../lib/analytics/consent')
  setAnalyticsVisitor('signed-out')
  writeConsent('granted')
  track('$pageview')
  expect(sent).toEqual([])

  window.localStorage.clear()
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.resetModules()
  ;({ setAnalyticsVisitor, track } = await import('../../lib/analytics/track'))
  ;({ writeConsent } = await import('../../lib/analytics/consent'))
  setAnalyticsVisitor('signed-out')
  track('web_vital', { metric: 'LCP' })
  writeConsent('denied')
  track('web_vital', { metric: 'LCP' })
  expect(sent).toEqual([])
  writeConsent('granted')
  track('web_vital', { metric: 'LCP' })
  expect(sent).toHaveLength(1)
})

test('track skips analytics without fetch and never falls back to sendBeacon', async () => {
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.resetModules()
  const { setAnalyticsVisitor, track } =
    await import('../../lib/analytics/track')
  const { writeConsent } = await import('../../lib/analytics/consent')
  setAnalyticsVisitor('signed-out')
  writeConsent('granted')

  const beaconSpy = vi.fn(() => true)
  vi.stubGlobal('fetch', undefined)
  vi.stubGlobal('navigator', {
    ...navigator,
    doNotTrack: null,
    globalPrivacyControl: false,
    sendBeacon: beaconSpy,
  })

  expect(() => track('$pageview')).not.toThrow()
  expect(beaconSpy).not.toHaveBeenCalled()
  expect(sent).toEqual([])
})
