// @vitest-environment happy-dom
/**
 * Main-shell analytics consent block, isolated late loader, AppShell afterMain
 * slot, and You settings row: verifies the consent block copy, focus
 * preservation, storage-blocked handling, page-kind-only outbound payloads,
 * DNT/GPC/refusal invariants, buffered vitals filtering, and route exclusions.
 */
import { act, createElement, useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let currentPathname = '/ada_lovelace/notes-on-the-analytical-engine'
const reporterMounts = vi.fn()
const reporterLoads: Promise<unknown>[] = []
const receivedVitalsCallbacks: ((metric: {
  id?: string
  name: string
  value: number
  rating: string
}) => void)[] = []

vi.mock('../../components/analytics/shellAnalytics.css', () => ({}))
vi.mock('next/navigation', () => ({ usePathname: () => currentPathname }))
// Who is signed in, and what their own account row says when it is read.
let session = { isLoading: false, isAuthenticated: false }
type AccountRow = { _id: string; isTestAccount?: boolean }
// The underscore keeps the name out of every random id: "ada" can stand in one.
const ADA: AccountRow = { _id: 'ada_1' }
const readAccount = vi.fn(async (): Promise<AccountRow | null> => ADA)
const convexClient = { query: readAccount, url: 'https://quilltip.test' }
vi.mock('convex/react', () => ({
  useConvex: () => convexClient,
  useConvexAuth: () => session,
}))
vi.mock('next/link', () => import('../../e2e/fixtures/system/link'))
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
vi.mock('next/web-vitals', () => ({
  useReportWebVitals: (
    report: (metric: {
      id?: string
      name: string
      value: number
      rating: string
    }) => void
  ) => {
    receivedVitalsCallbacks.push(report)
    useEffect(() => {
      reporterMounts()
      report({
        id: 'v4-lcp-initial',
        name: 'LCP',
        value: 1873.4,
        rating: 'good',
      })
    }, [report])
  },
}))

// Mocks for YouView row order tests.
vi.mock('@convex-dev/auth/react', () => ({
  useAuthActions: () => ({ signOut: vi.fn(async () => {}) }),
}))
vi.mock('../../hooks/profile/useProfile', () => ({
  useProfile: () => ({
    status: 'ready',
    passkeyAccount: false,
    profile: {
      name: 'Ada Lovelace',
      username: 'ada_lovelace',
      avatar: undefined,
    },
  }),
}))
vi.mock('../../shell/balance', () => ({
  useBalanceReading: () => ({ status: 'ready', available: null }),
}))
vi.mock('../../shell/signOut/SignOutControl', () => ({
  SignOutControl: () => createElement('button', { type: 'button' }, 'Sign out'),
}))

const sent: {
  event: string
  distinctId: string
  path?: string
  properties: Record<string, unknown>
}[] = []
const sentRequests: { url: string; init: RequestInit; rawBody: string }[] = []
let root: Root | null = null
let container: HTMLElement | null = null

async function flush() {
  for (let index = 0; index < 5; index++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
}

async function settle() {
  await flush()
  await act(async () => {
    await Promise.all(reporterLoads)
  })
  await flush()
}

async function unmountMounted() {
  const mountedRoot = root
  const mountedContainer = container
  await act(async () => mountedRoot?.unmount())
  root = null
  mountedContainer?.remove()
  container = null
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

async function renderShellConsent() {
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.resetModules()
  const mod = await import('../../components/analytics/ShellAnalyticsConsent')
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root!.render(createElement(mod.ShellAnalyticsConsent)))
  await flush()
  return mod.ShellAnalyticsConsent
}

function button(name: string): HTMLButtonElement {
  const found = [...(container?.querySelectorAll('button') ?? [])].find(
    (element) => element.textContent?.trim() === name
  )
  if (!found) throw new Error(`No ${name} button`)
  return found
}

beforeEach(() => {
  session = { isLoading: false, isAuthenticated: false }
  readAccount.mockReset().mockImplementation(async () => ADA)
  currentPathname = '/ada_lovelace/notes-on-the-analytical-engine'
  sent.length = 0
  sentRequests.length = 0
  reporterLoads.length = 0
  receivedVitalsCallbacks.length = 0
  reporterMounts.mockClear()
  window.localStorage.clear()
  document.title = 'Notes on the Analytical Engine · ada_lovelace · Quilltip'
  Object.defineProperty(document, 'referrer', {
    configurable: true,
    value: 'https://quilltip.test/charles_babbage/difference-engine',
  })
  window.history.replaceState(
    null,
    '',
    '/ada_lovelace/notes-on-the-analytical-engine?ref=secret#s-1'
  )
  stubBrowserSignals()
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  container?.remove()
  container = null
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

test('renders exact in-flow copy with equal buttons, no focus steal, no live region on entry, and no id before choice', async () => {
  const focusBefore = document.createElement('button')
  document.body.append(focusBefore)
  focusBefore.focus()

  try {
    await renderShellConsent()
    await settle()

    const section = container!.querySelector('section')
    expect(section).not.toBeNull()
    expect(section?.getAttribute('aria-label')).toBe('Analytics preference')
    expect(section?.getAttribute('aria-live')).toBeNull()
    expect(section?.querySelector('[aria-live], [role="status"]')).toBeNull()
    expect(document.activeElement).toBe(focusBefore)

    const heading = section?.querySelector('h2')
    expect(heading?.textContent).toBe('Allow analytics?')

    const body = section?.querySelector('p')?.textContent ?? ''
    expect(body).toContain(
      'With your permission, Quilltip counts visits by kind of public page (such as an article page, a writer page, or Today), records page-speed ratings and ranges for those pages, and counts when you send feedback (and which kind you chose) or join the waitlist. No article link or writer handle is sent. A random ID in this browser links visits; it is not your account.'
    )
    const link = section?.querySelector('a')
    expect(link?.textContent).toBe('What we count')
    expect(link?.getAttribute('href')).toBe('/privacy#analytics')

    const allow = button('Allow')
    const noThanks = button('No thanks')
    expect(allow.getAttribute('data-variant')).toBe('secondary')
    expect(noThanks.getAttribute('data-variant')).toBe('secondary')

    expect(reporterMounts).not.toHaveBeenCalled()
    expect(sent).toEqual([])
    expect(window.localStorage.getItem('quilltip.analytics-id')).toBeNull()
  } finally {
    focusBefore.remove()
  }
})

test('No thanks creates no ID, sends nothing, and moves focus to the confirmation line', async () => {
  const ShellAnalyticsConsent = await renderShellConsent()
  await act(async () => button('No thanks').click())
  await settle()

  const status = container!.querySelector('p[role="status"]')
  expect(status).not.toBeNull()
  expect(status?.getAttribute('tabindex')).toBe('-1')
  expect(document.activeElement).toBe(status)
  expect(status?.textContent).toBe(
    'Analytics stays off for this browser. Change this anytime in Privacy.'
  )
  expect(status?.querySelector('a')?.getAttribute('href')).toBe(
    '/privacy#analytics'
  )

  expect(window.localStorage.getItem('quilltip.analytics-consent')).toBe(
    'denied'
  )
  expect(window.localStorage.getItem('quilltip.analytics-id')).toBeNull()
  expect(reporterMounts).not.toHaveBeenCalled()
  expect(sent).toEqual([])

  // On navigation to another public page, the confirmation line disappears and nothing renders.
  currentPathname = '/'
  window.history.pushState(null, '', '/')
  await act(async () => root!.render(createElement(ShellAnalyticsConsent)))
  await settle()
  expect(container!.textContent).toBe('')
  expect(sent).toEqual([])
})

test('Allow creates random ID, focuses confirmation line, and sends page-kind-only payloads with no handle, slug, title, referrer, or device', async () => {
  await renderShellConsent()
  await act(async () => button('Allow').click())
  await vi.waitFor(() => expect(reporterMounts).toHaveBeenCalledTimes(1), {
    timeout: 5000,
  })
  await settle()

  const status = container!.querySelector('p[role="status"]')
  expect(status).not.toBeNull()
  expect(document.activeElement).toBe(status)
  expect(status?.textContent).toBe(
    'Analytics is on for this browser. Change this anytime in Privacy.'
  )
  expect(status?.querySelector('a')?.getAttribute('href')).toBe(
    '/privacy#analytics'
  )

  const storedId = window.localStorage.getItem('quilltip.analytics-id')
  expect(storedId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  )

  expect(sent.find((e) => e.event === '$pageview')).toEqual({
    event: '$pageview',
    distinctId: storedId,
    path: '/[writer]/[article]',
    properties: {},
  })
  expect(sent.find((e) => e.event === 'web_vital')).toEqual({
    event: 'web_vital',
    distinctId: storedId,
    path: '/[writer]/[article]',
    properties: {
      metric: 'LCP',
      rating: 'good',
      band: '1500-1999',
      route: 'article',
    },
  })

  expect(sentRequests.length).toBeGreaterThanOrEqual(2)
  for (const req of sentRequests) {
    expect(req.url).toBe('/api/analytics')
    expect(req.init.mode).toBe('cors')
    expect(req.init.credentials).toBe('omit')
    expect(req.init.referrerPolicy).toBe('no-referrer')
    expect(req.init.keepalive).toBe(true)
  }
  const wire = JSON.stringify(sentRequests)
  for (const forbidden of [
    'ada_lovelace',
    'notes-on-the-analytical-engine',
    'Notes on the Analytical Engine',
    'charles_babbage',
    'difference-engine',
    'secret',
    'device',
  ]) {
    expect(wire, forbidden).not.toContain(forbidden)
  }
})

test('DNT and GPC suppress the block, create no ID, and send nothing', async () => {
  for (const signals of [
    { doNotTrack: '1' },
    { globalPrivacyControl: true },
  ] as const) {
    sent.length = 0
    sentRequests.length = 0
    window.localStorage.clear()
    stubBrowserSignals(signals)
    await renderShellConsent()
    await settle()
    expect(container!.textContent, JSON.stringify(signals)).toBe('')
    expect(window.localStorage.getItem('quilltip.analytics-id')).toBeNull()
    expect(sent).toEqual([])
    await act(async () => root?.unmount())
    root = null
    container?.remove()
    container = null
  }
})

test('omits the consent question on /search before a choice while still counting /search page views after Allow', async () => {
  // Before any choice: /search renders no prompt and sends nothing.
  currentPathname = '/search'
  window.history.replaceState(null, '', '/search?q=secret')
  const ShellAnalyticsConsent = await renderShellConsent()
  await settle()
  expect(container!.textContent).toBe('')
  expect(sent).toEqual([])
  expect(window.localStorage.getItem('quilltip.analytics-id')).toBeNull()

  // Move to Today, click Allow, then move back to /search: still no prompt on
  // /search, and one $pageview is sent with path '/search' (query stripped).
  currentPathname = '/'
  window.history.pushState(null, '', '/')
  await act(async () => root!.render(createElement(ShellAnalyticsConsent)))
  await settle()
  expect(container!.textContent).toContain('Allow analytics?')
  await act(async () => button('Allow').click())
  await settle()

  currentPathname = '/search'
  window.history.pushState(null, '', '/search?q=secret')
  await act(async () => root!.render(createElement(ShellAnalyticsConsent)))
  await settle()

  expect(container!.textContent).toBe('')
  const views = sent.filter((e) => e.event === '$pageview')
  expect(views.map((v) => v.path)).toEqual(['/', '/search'])
  expect(JSON.stringify(sentRequests)).not.toContain('secret')
})

test('excludes /privacy prompt duplication and excludes /contact, /signin, and private routes on load and SPA navigation', async () => {
  // On /privacy before choice: no duplicate block in afterMain.
  currentPathname = '/privacy'
  window.history.replaceState(null, '', '/privacy')
  const ShellAnalyticsConsent = await renderShellConsent()
  await settle()
  expect(container!.textContent).toBe('')
  expect(sent).toEqual([])

  // SPA navigation to /contact#volunteer, /signin, and private routes: nothing renders, 0 events.
  for (const [nextPath, nextUrl] of [
    ['/contact', '/contact#volunteer'],
    ['/signin', '/signin'],
    ['/write', '/write'],
    ['/pocket', '/pocket'],
    ['/you', '/you'],
  ] as const) {
    currentPathname = nextPath
    window.history.pushState(null, '', nextUrl)
    await act(async () => root!.render(createElement(ShellAnalyticsConsent)))
    await settle()
    expect(container!.textContent, nextUrl).toBe('')
    expect(sent, nextUrl).toEqual([])
    expect(window.localStorage.getItem('quilltip.analytics-id')).toBeNull()
  }

  // SPA navigation to writer page -> prompt shows; Allow records '/[writer]' only.
  currentPathname = '/ada_lovelace'
  window.history.pushState(null, '', '/ada_lovelace')
  await act(async () => root!.render(createElement(ShellAnalyticsConsent)))
  await settle()
  expect(container!.textContent).toContain('Allow analytics?')
  await act(async () => button('Allow').click())
  await settle()
  expect(sent.find((e) => e.event === '$pageview')?.path).toBe('/[writer]')
  const countAfterWriter = sent.length

  // SPA navigation after consent to /contact#volunteer and /signin sends zero events.
  for (const [nextPath, nextUrl] of [
    ['/contact', '/contact#volunteer'],
    ['/signin', '/signin'],
  ] as const) {
    currentPathname = nextPath
    window.history.pushState(null, '', nextUrl)
    await act(async () => root!.render(createElement(ShellAnalyticsConsent)))
    await settle()
    expect(sent, nextUrl).toHaveLength(countAfterWriter)
  }
  expect(JSON.stringify(sentRequests)).not.toContain('ada_lovelace')
  expect(JSON.stringify(sentRequests)).not.toContain('/contact')
  expect(JSON.stringify(sentRequests)).not.toContain('/signin')
})

test('DeferredAnalyticsShell loads after mount and fails silently when import rejects', async () => {
  vi.resetModules()
  vi.doMock('../../components/analytics/ShellAnalyticsConsent', () => {
    throw new Error('chunk missing')
  })
  const { DeferredAnalyticsShell } =
    await import('../../shell/DeferredAnalyticsShell')

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root!.render(createElement(DeferredAnalyticsShell)))
  await flush()
  expect(container.textContent).toBe('')

  await act(async () => root!.unmount())
  vi.resetModules()
  vi.doMock('../../components/analytics/ShellAnalyticsConsent', () => ({
    ShellAnalyticsConsent: () => createElement('div', null, 'loaded-consent'),
  }))
  const { DeferredAnalyticsShell: DeferredLoaded } =
    await import('../../shell/DeferredAnalyticsShell')
  root = createRoot(container)
  await act(async () => root!.render(createElement(DeferredLoaded)))
  await flush()
  expect(container.textContent).toBe('loaded-consent')
  vi.doUnmock('../../components/analytics/ShellAnalyticsConsent')
})

test('storage blocked shows the blocked notice on Allow and No thanks, sends nothing, and does not re-ask on later pages in this visit', async () => {
  for (const choice of ['Allow', 'No thanks'] as const) {
    sent.length = 0
    sentRequests.length = 0
    reporterLoads.length = 0
    reporterMounts.mockClear()
    window.localStorage.clear()
    currentPathname = '/ada_lovelace/notes-on-the-analytical-engine'
    window.history.replaceState(
      null,
      '',
      '/ada_lovelace/notes-on-the-analytical-engine'
    )
    const originalDescriptor = Object.getOwnPropertyDescriptor(
      window,
      'localStorage'
    )
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: () => null,
        setItem: () => {
          throw new Error('QuotaExceededError')
        },
        removeItem: () => {
          throw new Error('QuotaExceededError')
        },
        clear: () => {},
      },
    })

    try {
      const ShellAnalyticsConsent = await renderShellConsent()
      const { track } = await import('../../lib/analytics/track')
      await act(async () => button(choice).click())
      await settle()

      const status = container!.querySelector('p[role="status"]')
      expect(status, choice).not.toBeNull()
      expect(document.activeElement, choice).toBe(status)
      expect(status?.textContent, choice).toBe(
        'Your browser blocked saving this choice, so analytics stays off.'
      )
      expect(reporterMounts, choice).not.toHaveBeenCalled()
      track('$pageview')
      track('web_vital', {
        metric: 'LCP',
        rating: 'good',
        band: '1500-1999',
        route: 'article',
      })
      expect(sent, choice).toEqual([])
      expect(window.localStorage.getItem('quilltip.analytics-id')).toBeNull()

      // Moving to another public page in the same visit must NOT ask again.
      currentPathname = '/articles'
      window.history.pushState(null, '', '/articles')
      await act(async () => root!.render(createElement(ShellAnalyticsConsent)))
      await settle()
      expect(container!.textContent, `${choice} after navigation`).toBe('')
      expect(sent, `${choice} after navigation`).toEqual([])
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(window, 'localStorage', originalDescriptor)
      }
      await act(async () => root?.unmount())
      root = null
      container?.remove()
      container = null
    }
  }
})

test('WebVitalsReporter keeps a stable callback on article-to-article navigation and keeps first value only for a repeated metric id', async () => {
  const navSpy = vi
    .spyOn(performance, 'getEntriesByType')
    .mockImplementation((type: string) =>
      type === 'navigation'
        ? ([
            {
              name: 'https://quilltip.test/ada_lovelace/notes-on-the-analytical-engine',
            },
          ] as unknown as PerformanceEntryList)
        : []
    )

  try {
    const ShellAnalyticsConsent = await renderShellConsent()
    await act(async () => button('Allow').click())
    await vi.waitFor(() => expect(reporterMounts).toHaveBeenCalledTimes(1), {
      timeout: 5000,
    })
    await settle()

    expect(sent.filter((e) => e.event === 'web_vital')).toHaveLength(1)
    expect(receivedVitalsCallbacks).toHaveLength(1)

    // Move to a second article (same page kind, never touched an excluded route):
    // callback identity stays identical, reporter stays mounted once, buffered
    // LCP is not resent, and a new INP still reports.
    currentPathname = '/grace_hopper/compiler-notes'
    window.history.pushState(null, '', '/grace_hopper/compiler-notes')
    await act(async () => root!.render(createElement(ShellAnalyticsConsent)))
    await settle()

    expect(receivedVitalsCallbacks.length).toBeGreaterThanOrEqual(2)
    expect(
      Object.is(receivedVitalsCallbacks[0], receivedVitalsCallbacks[1])
    ).toBe(true)
    expect(reporterMounts).toHaveBeenCalledTimes(1)
    expect(sent.filter((e) => e.event === 'web_vital')).toHaveLength(1)
    expect(sent.filter((e) => e.event === '$pageview')).toHaveLength(2)

    receivedVitalsCallbacks[0]!({
      id: 'v4-inp-article',
      name: 'INP',
      value: 120,
      rating: 'good',
    })
    // Repeated metric id with a larger value keeps the first value only.
    receivedVitalsCallbacks[0]!({
      id: 'v4-inp-article',
      name: 'INP',
      value: 620,
      rating: 'poor',
    })
    const vitals = sent.filter((e) => e.event === 'web_vital')
    expect(vitals).toHaveLength(2)
    expect(vitals[1]?.properties).toMatchObject({
      metric: 'INP',
      rating: 'good',
    })
  } finally {
    navSpy.mockRestore()
  }
})

test('page-speed values are dropped for the rest of a page load after leaving the initial page kind, shell unmount, or denial while page views continue and a full load clears the mark', async () => {
  // 1 & 2 (with consent granted first): article -> /pocket or /contact#volunteer
  // -> article, then a late INP/CLS arrives on the second article: page view
  // continues, reporter stays at 1 mount, and the late vital is dropped.
  for (const [detourPath, detourUrl] of [
    ['/pocket', '/pocket'],
    ['/contact', '/contact#volunteer'],
  ] as const) {
    sent.length = 0
    sentRequests.length = 0
    reporterLoads.length = 0
    receivedVitalsCallbacks.length = 0
    reporterMounts.mockClear()
    window.localStorage.clear()
    currentPathname = '/ada_lovelace/notes-on-the-analytical-engine'
    window.history.replaceState(
      null,
      '',
      '/ada_lovelace/notes-on-the-analytical-engine'
    )

    try {
      const ShellAnalyticsConsent = await renderShellConsent()
      await act(async () => button('Allow').click())
      await vi.waitFor(() => expect(reporterMounts).toHaveBeenCalledTimes(1), {
        timeout: 5000,
      })
      await settle()
      expect(
        sent.filter((e) => e.event === 'web_vital'),
        detourUrl
      ).toHaveLength(1)

      // Move to excluded route.
      currentPathname = detourPath
      window.history.pushState(null, '', detourUrl)
      await act(async () => root!.render(createElement(ShellAnalyticsConsent)))
      await settle()

      // Return to a public article: page view is counted, reporter does not
      // remount, and any late INP or CLS arriving on the second article is dropped.
      currentPathname = '/grace_hopper/compiler-notes'
      window.history.pushState(null, '', '/grace_hopper/compiler-notes')
      await act(async () => root!.render(createElement(ShellAnalyticsConsent)))
      await settle()

      expect(reporterMounts, detourUrl).toHaveBeenCalledTimes(1)
      expect(
        sent.filter((e) => e.event === '$pageview'),
        detourUrl
      ).toHaveLength(2)

      receivedVitalsCallbacks[0]!({
        id: `v4-inp-after-${detourPath}`,
        name: 'INP',
        value: 280,
        rating: 'needs-improvement',
      })
      receivedVitalsCallbacks[0]!({
        id: `v4-cls-after-${detourPath}`,
        name: 'CLS',
        value: 0.14,
        rating: 'needs-improvement',
      })
      expect(
        sent.filter((e) => e.event === 'web_vital'),
        detourUrl
      ).toHaveLength(1)
    } finally {
      await unmountMounted()
    }
  }

  // 3 (before any choice made): article -> /contact -> article, and only then
  // Allow: page view is sent, but no page-speed value (buffered or late) is sent.
  {
    sent.length = 0
    sentRequests.length = 0
    reporterLoads.length = 0
    receivedVitalsCallbacks.length = 0
    reporterMounts.mockClear()
    window.localStorage.clear()
    currentPathname = '/ada_lovelace/notes-on-the-analytical-engine'
    window.history.replaceState(
      null,
      '',
      '/ada_lovelace/notes-on-the-analytical-engine'
    )

    try {
      const ShellAnalyticsConsent = await renderShellConsent()
      await settle()

      currentPathname = '/contact'
      window.history.pushState(null, '', '/contact#volunteer')
      await act(async () => root!.render(createElement(ShellAnalyticsConsent)))
      await settle()

      currentPathname = '/grace_hopper/compiler-notes'
      window.history.pushState(null, '', '/grace_hopper/compiler-notes')
      await act(async () => root!.render(createElement(ShellAnalyticsConsent)))
      await settle()

      await act(async () => button('Allow').click())
      await settle()

      expect(sent.filter((e) => e.event === '$pageview')).toHaveLength(1)
      expect(reporterMounts).not.toHaveBeenCalled()
      expect(sent.filter((e) => e.event === 'web_vital')).toHaveLength(0)
    } finally {
      await unmountMounted()
    }
  }

  // 4 (cross-kind public detour): article -> Today (`/`) -> article drops all
  // later page-speed values while page views continue on Today and the article.
  {
    sent.length = 0
    sentRequests.length = 0
    reporterLoads.length = 0
    receivedVitalsCallbacks.length = 0
    reporterMounts.mockClear()
    window.localStorage.clear()
    currentPathname = '/ada_lovelace/notes-on-the-analytical-engine'
    window.history.replaceState(
      null,
      '',
      '/ada_lovelace/notes-on-the-analytical-engine'
    )

    try {
      const ShellAnalyticsConsent = await renderShellConsent()
      await act(async () => button('Allow').click())
      await vi.waitFor(() => expect(reporterMounts).toHaveBeenCalledTimes(1), {
        timeout: 5000,
      })
      await settle()
      expect(sent.filter((e) => e.event === 'web_vital')).toHaveLength(1)

      currentPathname = '/'
      window.history.pushState(null, '', '/')
      await act(async () => root!.render(createElement(ShellAnalyticsConsent)))
      await settle()

      currentPathname = '/grace_hopper/compiler-notes'
      window.history.pushState(null, '', '/grace_hopper/compiler-notes')
      await act(async () => root!.render(createElement(ShellAnalyticsConsent)))
      await settle()

      expect(sent.filter((e) => e.event === '$pageview')).toHaveLength(3)
      receivedVitalsCallbacks[0]!({
        id: 'v4-cls-after-today',
        name: 'CLS',
        value: 0.08,
        rating: 'good',
      })
      expect(sent.filter((e) => e.event === 'web_vital')).toHaveLength(1)
    } finally {
      await unmountMounted()
    }
  }

  // 5 (not-found detour): article -> not-found page -> article drops all later
  // page-speed values while page views resume on the second article.
  {
    sent.length = 0
    sentRequests.length = 0
    reporterLoads.length = 0
    receivedVitalsCallbacks.length = 0
    reporterMounts.mockClear()
    window.localStorage.clear()
    currentPathname = '/ada_lovelace/notes-on-the-analytical-engine'
    window.history.replaceState(
      null,
      '',
      '/ada_lovelace/notes-on-the-analytical-engine'
    )

    const notFoundMarker = document.createElement('div')
    notFoundMarker.setAttribute('data-not-found', '')
    try {
      const ShellAnalyticsConsent = await renderShellConsent()
      await act(async () => button('Allow').click())
      await vi.waitFor(() => expect(reporterMounts).toHaveBeenCalledTimes(1), {
        timeout: 5000,
      })
      await settle()
      expect(sent.filter((e) => e.event === 'web_vital')).toHaveLength(1)

      document.body.append(notFoundMarker)
      currentPathname = '/nosuchwriter/nosucharticle'
      window.history.pushState(null, '', '/nosuchwriter/nosucharticle')
      await act(async () => root!.render(createElement(ShellAnalyticsConsent)))
      await settle()

      notFoundMarker.remove()
      currentPathname = '/grace_hopper/compiler-notes'
      window.history.pushState(null, '', '/grace_hopper/compiler-notes')
      await act(async () => root!.render(createElement(ShellAnalyticsConsent)))
      await settle()

      expect(sent.filter((e) => e.event === '$pageview')).toHaveLength(2)
      receivedVitalsCallbacks[0]!({
        id: 'v4-inp-after-not-found',
        name: 'INP',
        value: 210,
        rating: 'needs-improvement',
      })
      expect(sent.filter((e) => e.event === 'web_vital')).toHaveLength(1)
    } finally {
      notFoundMarker.remove()
      await unmountMounted()
    }
  }

  // 6 (early route change before hydration): initial load on Today (`/`),
  // already navigated to an article before ShellAnalyticsConsent mounts:
  // page view sends, no page-speed value sends.
  {
    sent.length = 0
    sentRequests.length = 0
    reporterLoads.length = 0
    receivedVitalsCallbacks.length = 0
    reporterMounts.mockClear()
    window.localStorage.clear()
    currentPathname = '/grace_hopper/compiler-notes'
    window.history.replaceState(null, '', '/grace_hopper/compiler-notes')
    const navSpy = vi
      .spyOn(performance, 'getEntriesByType')
      .mockImplementation((type: string) =>
        type === 'navigation'
          ? ([
              { name: 'https://quilltip.test/' },
            ] as unknown as PerformanceEntryList)
          : []
      )

    try {
      await renderShellConsent()
      await act(async () => button('Allow').click())
      await settle()

      expect(sent.filter((e) => e.event === '$pageview')).toHaveLength(1)
      expect(reporterMounts).not.toHaveBeenCalled()
      expect(sent.filter((e) => e.event === 'web_vital')).toHaveLength(0)
    } finally {
      navSpy.mockRestore()
      await unmountMounted()
    }
  }

  // 7 (shell unmount in between): leaving the app shell and returning in the
  // same page load without a full reload drops later vitals while page views
  // continue; a subsequent full load clears the mark.
  {
    sent.length = 0
    sentRequests.length = 0
    reporterLoads.length = 0
    receivedVitalsCallbacks.length = 0
    reporterMounts.mockClear()
    window.localStorage.clear()
    currentPathname = '/ada_lovelace/notes-on-the-analytical-engine'
    window.history.replaceState(
      null,
      '',
      '/ada_lovelace/notes-on-the-analytical-engine'
    )

    try {
      const ShellAnalyticsConsent = await renderShellConsent()
      await act(async () => button('Allow').click())
      await vi.waitFor(() => expect(reporterMounts).toHaveBeenCalledTimes(1), {
        timeout: 5000,
      })
      await settle()
      expect(sent.filter((e) => e.event === 'web_vital')).toHaveLength(1)

      // Unmount ShellAnalyticsConsent (simulating leaving the app shell).
      await unmountMounted()

      // Remount the same module instance in the same page load on another article.
      currentPathname = '/grace_hopper/compiler-notes'
      window.history.pushState(null, '', '/grace_hopper/compiler-notes')
      container = document.createElement('div')
      document.body.append(container)
      root = createRoot(container)
      await act(async () => root!.render(createElement(ShellAnalyticsConsent)))
      await settle()

      // Page view continues; reporter does not remount; late INP is dropped.
      expect(sent.filter((e) => e.event === '$pageview')).toHaveLength(2)
      expect(reporterMounts).toHaveBeenCalledTimes(1)
      receivedVitalsCallbacks[0]!({
        id: 'v4-inp-after-unmount',
        name: 'INP',
        value: 310,
        rating: 'needs-improvement',
      })
      expect(sent.filter((e) => e.event === 'web_vital')).toHaveLength(1)
    } finally {
      await unmountMounted()
    }

    // Full page load (fresh module graph) clears the page-load mark so vitals
    // resume on the next full load with consent still granted.
    sent.length = 0
    reporterLoads.length = 0
    receivedVitalsCallbacks.length = 0
    reporterMounts.mockClear()
    currentPathname = '/grace_hopper/compiler-notes'
    window.history.replaceState(null, '', '/grace_hopper/compiler-notes')
    try {
      await renderShellConsent()
      await vi.waitFor(() => expect(reporterMounts).toHaveBeenCalledTimes(1), {
        timeout: 5000,
      })
      await settle()
      expect(sent.filter((e) => e.event === 'web_vital')).toHaveLength(1)
    } finally {
      await unmountMounted()
    }
  }

  // 8 (Allow -> No thanks -> Allow within the same page load): drops all later
  // vitals while page views resume after re-grant.
  {
    sent.length = 0
    sentRequests.length = 0
    reporterLoads.length = 0
    receivedVitalsCallbacks.length = 0
    reporterMounts.mockClear()
    window.localStorage.clear()
    currentPathname = '/ada_lovelace/notes-on-the-analytical-engine'
    window.history.replaceState(
      null,
      '',
      '/ada_lovelace/notes-on-the-analytical-engine'
    )

    try {
      const ShellAnalyticsConsent = await renderShellConsent()
      await act(async () => button('Allow').click())
      await vi.waitFor(() => expect(reporterMounts).toHaveBeenCalledTimes(1), {
        timeout: 5000,
      })
      await settle()
      expect(sent.filter((e) => e.event === 'web_vital')).toHaveLength(1)

      const { writeConsent } = await import('../../lib/analytics/consent')
      await act(async () => {
        writeConsent('denied')
      })
      await settle()

      receivedVitalsCallbacks[0]!({
        id: 'v4-inp-while-denied',
        name: 'INP',
        value: 190,
        rating: 'good',
      })
      expect(sent.filter((e) => e.event === 'web_vital')).toHaveLength(1)

      await act(async () => {
        writeConsent('granted')
      })
      currentPathname = '/grace_hopper/compiler-notes'
      window.history.pushState(null, '', '/grace_hopper/compiler-notes')
      await act(async () => root!.render(createElement(ShellAnalyticsConsent)))
      await settle()

      // Page view resumes on the next article, reporter stays at 1 mount, and
      // any later INP in this page load is dropped.
      expect(sent.filter((e) => e.event === '$pageview')).toHaveLength(2)
      expect(reporterMounts).toHaveBeenCalledTimes(1)
      receivedVitalsCallbacks[0]!({
        id: 'v4-inp-after-reallow',
        name: 'INP',
        value: 240,
        rating: 'needs-improvement',
      })
      expect(sent.filter((e) => e.event === 'web_vital')).toHaveLength(1)
    } finally {
      await unmountMounted()
    }
  }
})

test('buffered web_vital is dropped after an excluded first load OR a cross-kind public navigation, and kept on same-kind loads', async () => {
  for (const [initialUrl, currentPath, expectVital] of [
    ['https://quilltip.test/contact#volunteer', '/articles', false],
    ['https://quilltip.test/signin', '/articles', false],
    ['https://quilltip.test/write', '/articles', false],
    // Cross-kind public SPA navigation (article -> writer): intentionally dropped.
    ['https://quilltip.test/ada_lovelace/first-essay', '/ada_lovelace', false],
    // Same-kind public load (article -> article): kept.
    [
      'https://quilltip.test/ada_lovelace/first-essay',
      '/ada_lovelace/first-essay',
      true,
    ],
  ] as const) {
    sent.length = 0
    sentRequests.length = 0
    reporterLoads.length = 0
    receivedVitalsCallbacks.length = 0
    reporterMounts.mockClear()
    window.localStorage.clear()
    currentPathname = currentPath
    window.history.replaceState(null, '', currentPath)

    const navSpy = vi
      .spyOn(performance, 'getEntriesByType')
      .mockImplementation((type: string) =>
        type === 'navigation'
          ? ([{ name: initialUrl }] as unknown as PerformanceEntryList)
          : []
      )

    try {
      await renderShellConsent()
      await act(async () => button('Allow').click())
      if (expectVital) {
        await vi.waitFor(
          () => expect(reporterMounts).toHaveBeenCalledTimes(1),
          {
            timeout: 5000,
          }
        )
      }
      await settle()

      if (!expectVital) {
        expect(
          reporterMounts,
          `${initialUrl} -> ${currentPath}`
        ).not.toHaveBeenCalled()
      }

      expect(
        sent.filter((e) => e.event === '$pageview'),
        `${initialUrl} -> ${currentPath}`
      ).toHaveLength(1)
      expect(
        sent.filter((e) => e.event === 'web_vital'),
        `${initialUrl} -> ${currentPath}`
      ).toHaveLength(expectVital ? 1 : 0)
    } finally {
      navSpy.mockRestore()
      await act(async () => root?.unmount())
      root = null
      container?.remove()
      container = null
    }
  }
})

test('not-found pages are never counted via data-not-found marker, late vitals, or same-path consent grant, and returning to Today with a stale title restores counting', async () => {
  // Case 1: synchronous data-not-found marker rendered by app/(app)/not-found.tsx.
  const marker = document.createElement('div')
  marker.setAttribute('data-not-found', '')
  document.body.append(marker)
  try {
    currentPathname = '/nosuchwriter/nosucharticle'
    window.history.replaceState(null, '', '/nosuchwriter/nosucharticle')
    window.localStorage.setItem('quilltip.analytics-consent', 'granted')
    await renderShellConsent()
    await settle()
    expect(container!.textContent).toBe('')
    expect(reporterMounts).not.toHaveBeenCalled()
    expect(sent).toEqual([])
  } finally {
    marker.remove()
    await unmountMounted()
  }

  // Case 2 (late web_vital callback guard): if a late metric fires after
  // data-not-found enters the DOM before unmount, WebVitalsReporter drops it.
  {
    sent.length = 0
    receivedVitalsCallbacks.length = 0
    reporterLoads.length = 0
    reporterMounts.mockClear()
    window.localStorage.clear()
    currentPathname = '/ada_lovelace/notes-on-the-analytical-engine'
    window.history.replaceState(
      null,
      '',
      '/ada_lovelace/notes-on-the-analytical-engine'
    )
    await renderShellConsent()
    await act(async () => button('Allow').click())
    await vi.waitFor(() => expect(receivedVitalsCallbacks.length).toBe(1), {
      timeout: 5000,
    })
    await settle()
    const vitalsBefore = sent.filter((e) => e.event === 'web_vital').length

    const lateMarker = document.createElement('div')
    lateMarker.setAttribute('data-not-found', '')
    document.body.append(lateMarker)
    try {
      receivedVitalsCallbacks[0]!({
        id: 'v4-cls-not-found',
        name: 'CLS',
        value: 0.01,
        rating: 'good',
      })
      expect(sent.filter((e) => e.event === 'web_vital')).toHaveLength(
        vitalsBefore
      )
    } finally {
      lateMarker.remove()
      await unmountMounted()
    }
  }

  // Case 3 (page-view effect guard): if consent transitions to granted on the
  // same pathname after data-not-found enters the DOM, no $pageview is sent.
  {
    sent.length = 0
    reporterLoads.length = 0
    reporterMounts.mockClear()
    window.localStorage.clear()
    currentPathname = '/nosuchwriter'
    window.history.replaceState(null, '', '/nosuchwriter')
    await renderShellConsent()
    const { writeConsent } = await import('../../lib/analytics/consent')

    const dynamicMarker = document.createElement('div')
    dynamicMarker.setAttribute('data-not-found', '')
    document.body.append(dynamicMarker)
    try {
      await act(async () => {
        writeConsent('granted')
      })
      await settle()
      expect(sent).toEqual([])
    } finally {
      dynamicMarker.remove()
      await unmountMounted()
    }
  }

  // Case 4 (return from not-found to Today with a stale title): when the
  // data-not-found marker leaves the DOM on navigation back to Today (`/`),
  // a stale not-found document.title must not suppress the prompt or view.
  for (const staleTitle of [
    'Page not found · Quilltip',
    'Writer not found · Quilltip',
  ] as const) {
    sent.length = 0
    reporterLoads.length = 0
    reporterMounts.mockClear()
    window.localStorage.clear()

    const returningMarker = document.createElement('div')
    returningMarker.setAttribute('data-not-found', '')
    document.body.append(returningMarker)
    document.title = staleTitle
    currentPathname = '/nosuchwriter'
    window.history.replaceState(null, '', '/nosuchwriter')

    try {
      const ShellAnalyticsConsent = await renderShellConsent()
      await settle()
      expect(container!.textContent, staleTitle).toBe('')

      // Navigate back to Today: marker leaves the DOM while stale title lingers.
      returningMarker.remove()
      currentPathname = '/'
      window.history.pushState(null, '', '/')
      await act(async () => root!.render(createElement(ShellAnalyticsConsent)))
      await settle()

      expect(container!.textContent, staleTitle).toContain('Allow analytics?')
      await act(async () => button('Allow').click())
      await settle()

      const views = sent.filter((e) => e.event === '$pageview')
      expect(views, staleTitle).toHaveLength(1)
      expect(views[0]?.path, staleTitle).toBe('/')
    } finally {
      returningMarker.remove()
      await unmountMounted()
    }
  }
})

test('shell and writer not-found pages render the data-not-found marker', async () => {
  vi.resetModules()
  const [{ default: AppNotFound }, { default: WriterNotFound }] =
    await Promise.all([
      import('../../app/(app)/not-found'),
      import('../../app/(app)/(public)/[username]/(writer)/not-found'),
    ])

  for (const [label, Component] of [
    ['app/(app)/not-found.tsx', AppNotFound],
    ['app/(app)/(public)/[username]/(writer)/not-found.tsx', WriterNotFound],
  ] as const) {
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    try {
      await act(async () => root!.render(createElement(Component)))
      expect(container.querySelector('[data-not-found]'), label).not.toBeNull()
    } finally {
      await unmountMounted()
    }
  }
})

test('AppShell adds zero nodes when afterMain is omitted and places afterMain last inside main when provided', async () => {
  vi.resetModules()
  vi.doMock('../../shell/NavBar', () => ({ NavBar: () => null }))
  vi.doMock('../../shell/NavRail', () => ({ NavRail: () => null }))
  const { AppShell } = await import('../../shell/AppShell')

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () =>
    root!.render(
      createElement(
        AppShell,
        null,
        createElement('article', null, 'Article body')
      )
    )
  )
  const mainOff = container.querySelector('main#content')!
  expect(mainOff.children).toHaveLength(1)
  expect(mainOff.children[0]?.tagName).toBe('ARTICLE')

  await act(async () =>
    root!.render(
      createElement(AppShell, {
        children: createElement('article', null, 'Article body'),
        afterMain: createElement(
          'section',
          { 'aria-label': 'Analytics preference' },
          'Prompt'
        ),
      })
    )
  )
  const mainOn = container.querySelector('main#content')!
  expect(mainOn.children).toHaveLength(2)
  expect(mainOn.children[0]?.tagName).toBe('ARTICLE')
  expect(mainOn.children[1]?.tagName).toBe('SECTION')
})

test('YouView hides the Product analytics row when off and renders it above Send feedback when on', async () => {
  vi.resetModules()
  const { YouView } = await import('../../components/you/YouView')

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)

  // Off (default): row does not exist.
  await act(async () => root!.render(createElement(YouView, {})))
  expect(container.textContent).not.toContain('Product analytics')
  expect(container.textContent).toContain('Send feedback')

  // On: Product analytics row links to /privacy#analytics and appears before Send feedback.
  await act(async () =>
    root!.render(createElement(YouView, { analyticsEnabled: true }))
  )
  const link = container.querySelector('a[href="/privacy#analytics"]')
  expect(link).not.toBeNull()
  expect(link?.textContent).toContain('Product analytics')

  const rows = [...container.querySelectorAll('.qt-row')]
  const analyticsIndex = rows.findIndex((row) =>
    row.textContent?.includes('Product analytics')
  )
  const feedbackIndex = rows.findIndex((row) =>
    row.textContent?.includes('Send feedback')
  )
  expect(analyticsIndex).toBeGreaterThan(-1)
  expect(feedbackIndex).toBe(rows.length - 1)
  expect(analyticsIndex).toBeLessThan(feedbackIndex)
})

const CONSENT = 'quilltip.analytics-consent'
const ID = 'quilltip.analytics-id'
const TEST = 'quilltip.analytics-test-browser'
const TOKEN = '__convexAuthJWT_httpsquilltiptest'
/** The session token of one account, as the auth library stores it. */
const tokenOf = (account: string, session = 'one') =>
  `x.${btoa(JSON.stringify({ sub: `${account}|${session}` }))}.x`

/** What another tab of this browser does: its write, then the event here. */
async function inAnotherTab(key: string, value: string) {
  window.localStorage.setItem(key, value)
  await act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }))
  })
  await settle()
}

test('a refusal in another tab takes the question away here', async () => {
  await renderShellConsent()
  expect(container!.textContent).toContain('Allow analytics?')
  await inAnotherTab(CONSENT, 'denied')
  expect(container!.textContent).toBe('')
  expect(sent).toEqual([])
})

test('a withdrawal in another tab removes the line that says analytics is on', async () => {
  await renderShellConsent()
  await act(async () => button('Allow').click())
  await settle()
  expect(container!.textContent).toContain('Analytics is on for this browser')
  const before = sent.length
  await inAnotherTab(CONSENT, 'denied')
  expect(container!.textContent).toBe('')
  expect(window.localStorage.getItem(ID)).toBeNull()
  expect(sent).toHaveLength(before)
})

test('a page that slept through a withdrawal reads the choice when it wakes, and keeps its line otherwise', async () => {
  await renderShellConsent()
  await act(async () => button('Allow').click())
  await settle()
  const wake = () =>
    act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
  await wake()
  expect(container!.textContent).toContain('Analytics is on for this browser')
  window.localStorage.setItem(CONSENT, 'denied')
  await wake()
  expect(container!.textContent).toBe('')
  expect(window.localStorage.getItem(ID)).toBeNull()
})

test('an automated browser is not asked, and an earlier Allow there counts for nothing', async () => {
  vi.stubGlobal('navigator', { ...navigator, webdriver: true })
  window.localStorage.setItem(CONSENT, 'granted')
  window.localStorage.setItem(ID, '0b7e3a52-8c1f-4d2e-9a6b-3f4c5d6e7f80')
  await renderShellConsent()
  await settle()
  expect(container!.textContent).toBe('')
  expect(window.localStorage.getItem(ID)).toBeNull()
  expect(sent).toEqual([])
})

test('a signed-in reader is counted only after the account has answered, with one read', async () => {
  let answer!: (row: AccountRow) => void
  readAccount.mockImplementation(
    () => new Promise((resolve) => (answer = resolve))
  )
  session = { isLoading: false, isAuthenticated: true }
  window.localStorage.setItem(TOKEN, tokenOf('ada_1'))
  const Shell = await renderShellConsent()
  expect(readAccount).not.toHaveBeenCalled()

  await act(async () => button('Allow').click())
  await settle()
  expect(readAccount).toHaveBeenCalledTimes(1)
  expect(sent).toEqual([])
  expect(reporterMounts).not.toHaveBeenCalled()
  expect(window.localStorage.getItem(ID)).toBeNull()

  await act(async () => answer(ADA))
  await settle()
  expect(sent.map((e) => e.event)).toContain('$pageview')

  currentPathname = '/'
  window.history.pushState(null, '', '/')
  await act(async () => root!.render(createElement(Shell)))
  await settle()
  expect(readAccount).toHaveBeenCalledTimes(1)
})

test('a test account refuses this browser, also after sign-out', async () => {
  readAccount.mockImplementation(async () => ({ ...ADA, isTestAccount: true }))
  session = { isLoading: false, isAuthenticated: true }
  window.localStorage.setItem(TOKEN, tokenOf('ada_1'))
  window.localStorage.setItem(CONSENT, 'granted')
  window.localStorage.setItem(ID, '0b7e3a52-8c1f-4d2e-9a6b-3f4c5d6e7f80')
  await renderShellConsent()
  await settle()
  expect(window.localStorage.getItem(ID)).toBeNull()
  expect(sent).toEqual([])

  await unmountMounted()
  session = { isLoading: false, isAuthenticated: false }
  window.localStorage.removeItem(TOKEN)
  await renderShellConsent()
  await settle()
  expect(container!.textContent).toBe('')
  expect(sent).toEqual([])

  // Even an Allow pressed on the privacy page is a refusal, and says so.
  const { readConsent, writeConsent } =
    await import('../../lib/analytics/consent')
  writeConsent('granted')
  expect(readConsent()).toBe('denied')
})

test('a failed or missing account answer refuses this page load only', async () => {
  for (const failure of [
    async () => {
      throw new Error('offline')
    },
    async () => null,
  ]) {
    readAccount.mockReset().mockImplementation(failure)
    session = { isLoading: false, isAuthenticated: true }
    window.localStorage.setItem(TOKEN, tokenOf('ada_1'))
    window.localStorage.setItem(CONSENT, 'granted')
    await renderShellConsent()
    await settle()
    expect(sent).toEqual([])
    expect(window.localStorage.getItem(ID)).toBeNull()
    expect(window.localStorage.getItem(CONSENT)).toBe('granted')
    await unmountMounted()

    // The next page load asks again.
    readAccount.mockReset().mockImplementation(async () => ADA)
    await renderShellConsent()
    await settle()
    expect(sent.map((e) => e.event)).toContain('$pageview')
    await unmountMounted()
    sent.length = 0
    window.localStorage.clear()
  }
})

test('a slow account answer refuses this page load, and a late test account is still kept out', async () => {
  vi.resetModules()
  vi.useFakeTimers()
  try {
    const { isReaderAccount, VISITOR_LIMIT_MS } =
      await import('../../lib/analytics/visitor')
    const { readConsent } = await import('../../lib/analytics/consent')
    window.localStorage.setItem(CONSENT, 'granted')
    let answer!: (row: AccountRow) => void
    readAccount.mockImplementation(
      () => new Promise((resolve) => (answer = resolve))
    )
    const client = convexClient as unknown as Parameters<
      typeof isReaderAccount
    >[0]
    const reader = isReaderAccount(client, 'ada_1')
    await vi.advanceTimersByTimeAsync(VISITOR_LIMIT_MS)
    expect(await reader).toBe(false)
    expect(readConsent()).toBe('granted')
    answer({ ...ADA, isTestAccount: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(readConsent()).toBe('denied')
  } finally {
    vi.useRealTimers()
  }
})

test('while the session is not settled, nobody is counted and no account is read', async () => {
  session = { isLoading: true, isAuthenticated: false }
  window.localStorage.setItem(TOKEN, tokenOf('ada_1'))
  window.localStorage.setItem(CONSENT, 'granted')
  await renderShellConsent()
  await settle()
  expect(readAccount).not.toHaveBeenCalled()
  expect(sent).toEqual([])
  expect(window.localStorage.getItem(ID)).toBeNull()
})

test('somebody who signs in here is no longer counted as signed out, before any page hears of it', async () => {
  window.localStorage.setItem(CONSENT, 'granted')
  await renderShellConsent()
  await settle()
  const before = sent.length
  expect(before).toBeGreaterThan(0)
  window.localStorage.setItem(TOKEN, tokenOf('ada_1'))
  const { track } = await import('../../lib/analytics/track')
  track('$pageview')
  expect(sent).toHaveLength(before)
})

test('a page view waits for the session to settle and is then counted once', async () => {
  session = { isLoading: true, isAuthenticated: false }
  window.localStorage.setItem(TOKEN, tokenOf('ada_1'))
  window.localStorage.setItem(CONSENT, 'granted')
  const Shell = await renderShellConsent()
  await settle()
  expect(sent).toEqual([])
  session = { isLoading: false, isAuthenticated: true }
  await act(async () => root!.render(createElement(Shell)))
  await settle()
  expect(sent.filter((e) => e.event === '$pageview')).toHaveLength(1)
})

test('a second mount in the same page load does not read the account again', async () => {
  session = { isLoading: false, isAuthenticated: true }
  window.localStorage.setItem(TOKEN, tokenOf('ada_1'))
  window.localStorage.setItem(CONSENT, 'granted')
  const Shell = await renderShellConsent()
  await settle()
  await act(async () => root!.render(null))
  await act(async () => root!.render(createElement(Shell)))
  await settle()
  expect(readAccount).toHaveBeenCalledTimes(1)
})

test('a test account is no reader, also when its mark cannot be kept', async () => {
  vi.resetModules()
  const { isReaderAccount } = await import('../../lib/analytics/visitor')
  vi.stubGlobal('localStorage', {
    getItem: () => null,
    setItem: () => {
      throw new DOMException('Full', 'QuotaExceededError')
    },
    removeItem: () => {},
  })
  readAccount.mockImplementation(async () => ({ ...ADA, isTestAccount: true }))
  const client = convexClient as unknown as Parameters<
    typeof isReaderAccount
  >[0]
  expect(await isReaderAccount(client, 'ada_1')).toBe(false)
})

/** Also with everything of ours gone: another page took the room. */
const NO_ROOM = -10_000

/** Room only once the permission or the identifier is gone. */
const ROOM_AFTER = -50

/** A browser that keeps what it holds and has room for `room` characters
 * more, as they are counted: names and values. */
function fullStorage(room = 0) {
  const held = window.localStorage
  const own = Object.getOwnPropertyDescriptor(window, 'localStorage')
  const used = () =>
    Array.from({ length: held.length }, (_, n) => held.key(n)!).reduce(
      (sum, key) => sum + key.length + held.getItem(key)!.length,
      0
    )
  const limit = used() + room
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      get length() {
        return held.length
      },
      key: (n: number) => held.key(n),
      getItem: (key: string) => held.getItem(key),
      removeItem: (key: string) => held.removeItem(key),
      setItem: (key: string, value: string) => {
        const now = held.getItem(key)
        const more = value.length - (now === null ? -key.length : now.length)
        if (used() + more > limit)
          throw new DOMException('Full', 'QuotaExceededError')
        held.setItem(key, value)
      },
    },
  })
  onTestFinished(() => {
    if (own) Object.defineProperty(window, 'localStorage', own)
    else Reflect.deleteProperty(window, 'localStorage')
  })
}

test('turning analytics off holds also when the refusal itself cannot be saved', async () => {
  window.localStorage.setItem(CONSENT, 'granted')
  await renderShellConsent()
  await settle()
  const before = sent.length
  expect(before).toBeGreaterThan(0)
  fullStorage(NO_ROOM)
  const { readConsent, writeConsent } =
    await import('../../lib/analytics/consent')
  writeConsent('denied')
  expect(readConsent()).not.toBe('granted')
  expect(window.localStorage.getItem(ID)).toBeNull()
  const { track } = await import('../../lib/analytics/track')
  track('$pageview')
  expect(sent).toHaveLength(before)
})

test('a test account takes the permission away when its mark cannot be kept', async () => {
  readAccount.mockImplementation(async () => ({ ...ADA, isTestAccount: true }))
  session = { isLoading: false, isAuthenticated: true }
  window.localStorage.setItem(TOKEN, tokenOf('ada_1'))
  window.localStorage.setItem(CONSENT, 'granted')
  window.localStorage.setItem(ID, '0b7e3a52-8c1f-4d2e-9a6b-3f4c5d6e7f80')
  fullStorage(NO_ROOM)
  await renderShellConsent()
  await settle()
  const { readConsent } = await import('../../lib/analytics/consent')
  expect(readConsent()).not.toBe('granted')
  expect(window.localStorage.getItem(ID)).toBeNull()
  expect(sent).toEqual([])
})

test('turning analytics off is saved when only the identifier leaves room for it', async () => {
  window.localStorage.setItem(CONSENT, 'granted')
  await renderShellConsent()
  await settle()
  const before = sent.length
  expect(before).toBeGreaterThan(0)
  expect(window.localStorage.getItem(ID)).not.toBeNull()
  fullStorage(ROOM_AFTER)
  const { writeConsent } = await import('../../lib/analytics/consent')
  expect(writeConsent('denied')).toBe(true)
  expect(window.localStorage.getItem(CONSENT)).toBe('denied')
  expect(window.localStorage.getItem(ID)).toBeNull()
  const { track } = await import('../../lib/analytics/track')
  track('$pageview')
  expect(sent).toHaveLength(before)
})

test('a test account is marked also in a browser that was full, so nobody can allow analytics after it', async () => {
  readAccount.mockImplementation(async () => ({ ...ADA, isTestAccount: true }))
  session = { isLoading: false, isAuthenticated: true }
  window.localStorage.setItem(TOKEN, tokenOf('ada_1'))
  window.localStorage.setItem(CONSENT, 'granted')
  window.localStorage.setItem(ID, '0b7e3a52-8c1f-4d2e-9a6b-3f4c5d6e7f80')
  fullStorage()
  await renderShellConsent()
  await settle()
  expect(window.localStorage.getItem(TEST)).toBe('1')
  // It signs out, and somebody presses "Allow" in another tab.
  window.localStorage.removeItem(TOKEN)
  const { readConsent, writeConsent } =
    await import('../../lib/analytics/consent')
  writeConsent('granted')
  expect(readConsent()).toBe('denied')
  expect(sent).toEqual([])
})

test.each(['the mark', 'the same refusal'] as const)(
  'a saved refusal stays when there is no room for %s',
  async (what) => {
    window.localStorage.setItem(CONSENT, 'denied')
    fullStorage(NO_ROOM)
    vi.resetModules()
    const { readConsent, refuseTestBrowser, writeConsent } =
      await import('../../lib/analytics/consent')
    if (what === 'the mark') refuseTestBrowser()
    else writeConsent('denied')
    expect(readConsent()).toBe('denied')
  }
)

test('the privacy page follows a choice made in another tab, and says off for a test browser', async () => {
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  window.localStorage.setItem(CONSENT, 'granted')
  vi.resetModules()
  const { AnalyticsChoice } =
    await import('../../components/resources/AnalyticsChoice')
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () =>
    root!.render(createElement(AnalyticsChoice, { enabled: true }))
  )
  const line = () => container!.querySelector('[role="status"]')?.textContent
  expect(line()).toBe('Product analytics is on for this browser.')
  await inAnotherTab(CONSENT, 'denied')
  expect(line()).toBe('Product analytics is off for this browser.')
  await inAnotherTab(CONSENT, 'granted')
  expect(line()).toBe('Product analytics is on for this browser.')
  const { refuseTestBrowser } = await import('../../lib/analytics/consent')
  await act(async () => refuseTestBrowser())
  expect(line()).toBe('Product analytics is off for this browser.')
})

/** Nothing new in `sent`, whatever the page or a late measure does now. */
async function countsNothing(Shell: React.ComponentType, path: string) {
  const before = sent.length
  const { track } = await import('../../lib/analytics/track')
  track('web_vital', { metric: 'LCP' })
  currentPathname = path
  window.history.pushState(null, '', path)
  await act(async () => root!.render(createElement(Shell)))
  await settle()
  track('$pageview')
  expect(sent.slice(before)).toEqual([])
}

async function countedReader() {
  session = { isLoading: false, isAuthenticated: true }
  window.localStorage.setItem(TOKEN, tokenOf('ada_1'))
  window.localStorage.setItem(CONSENT, 'granted')
  const Shell = await renderShellConsent()
  await settle()
  expect(sent.map((e) => e.event)).toContain('$pageview')
  return Shell
}

test('the answer for one account never counts for the next, with the same signed-in state', async () => {
  const Shell = await countedReader()
  let answer!: (row: AccountRow) => void
  readAccount.mockImplementation(
    () => new Promise((resolve) => (answer = resolve))
  )
  // Another tab signs in as our test account; nothing tells this page yet.
  window.localStorage.setItem(TOKEN, tokenOf('staff'))
  await countsNothing(Shell, '/')
  expect(readAccount).toHaveBeenCalledTimes(2)
  await act(async () => answer({ _id: 'staff', isTestAccount: true }))
  await countsNothing(Shell, '/support')
  expect(window.localStorage.getItem(ID)).toBeNull()
})

test('after a sign-out and another sign-in in the same shell, the new account waits for its own answer', async () => {
  const Shell = await countedReader()
  window.localStorage.removeItem(TOKEN)
  session = { isLoading: false, isAuthenticated: false }
  await act(async () => root!.render(createElement(Shell)))
  readAccount.mockImplementation(async () => {
    throw new Error('offline')
  })
  window.localStorage.setItem(TOKEN, tokenOf('grace'))
  session = { isLoading: false, isAuthenticated: true }
  await countsNothing(Shell, '/')
  await countsNothing(Shell, '/support')
  // A refusal for this page load, not a kept one.
  expect(window.localStorage.getItem(CONSENT)).toBe('granted')
})

test('withdrawing and allowing again while the new account is read counts nothing until it answers', async () => {
  const Shell = await countedReader()
  let answer!: (row: AccountRow) => void
  readAccount.mockImplementation(
    () => new Promise((resolve) => (answer = resolve))
  )
  await inAnotherTab(CONSENT, 'denied')
  window.localStorage.setItem(TOKEN, tokenOf('grace'))
  await countsNothing(Shell, '/')
  await inAnotherTab(CONSENT, 'granted')
  await countsNothing(Shell, '/support')
  await inAnotherTab(CONSENT, 'denied')
  await inAnotherTab(CONSENT, 'granted')
  await countsNothing(Shell, '/')
  expect(window.localStorage.getItem(ID)).toBeNull()
  expect(readAccount).toHaveBeenCalledTimes(2)

  await act(async () => answer({ _id: 'grace' }))
  await settle()
  expect(sent.at(-1)?.event).toBe('$pageview')
  // The account itself is in no request.
  expect(sentRequests.map((r) => r.rawBody).join()).not.toMatch(/ada_|grace/)
})

test('an answer that belongs to another account than the one asked for counts for neither', async () => {
  readAccount.mockImplementation(async () => ({ _id: 'grace' }))
  session = { isLoading: false, isAuthenticated: true }
  window.localStorage.setItem(TOKEN, tokenOf('ada_1'))
  window.localStorage.setItem(CONSENT, 'granted')
  const Shell = await renderShellConsent()
  await settle()
  await countsNothing(Shell, '/')
  expect(window.localStorage.getItem(ID)).toBeNull()
})

test('a new session of the same account keeps its answer, with no second read', async () => {
  const Shell = await countedReader()
  const before = sent.length
  window.localStorage.setItem(TOKEN, tokenOf('ada_1', 'two'))
  currentPathname = '/'
  window.history.pushState(null, '', '/')
  await act(async () => root!.render(createElement(Shell)))
  await settle()
  expect(sent.length).toBeGreaterThan(before)
  expect(readAccount).toHaveBeenCalledTimes(1)
})
