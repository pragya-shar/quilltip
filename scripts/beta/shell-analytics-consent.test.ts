// @vitest-environment happy-dom
/**
 * Main-shell analytics consent block, isolated late loader, AppShell afterMain
 * slot, and You settings row: verifies Row 5B copy, focus preservation,
 * page-kind-only outbound payloads, DNT/GPC/refusal invariants, and exclusions.
 */
import { act, createElement, useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let currentPathname = '/ada_lovelace/notes-on-the-analytical-engine'
const reporterMounts = vi.fn()
const reporterLoads: Promise<unknown>[] = []

vi.mock('../../components/analytics/shellAnalytics.css', () => ({}))
vi.mock('next/navigation', () => ({ usePathname: () => currentPathname }))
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
    report: (metric: { name: string; value: number; rating: string }) => void
  ) => {
    useEffect(() => {
      reporterMounts()
      report({ name: 'LCP', value: 1873.4, rating: 'good' })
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
  currentPathname = '/ada_lovelace/notes-on-the-analytical-engine'
  sent.length = 0
  sentRequests.length = 0
  reporterLoads.length = 0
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
      'With your permission, Quilltip counts visits by kind of public page (such as an article page, a writer page, or Home), records page-speed ratings and ranges for those pages, and counts when you send feedback (and which kind you chose) or join the waitlist. No article link or writer handle is sent. A random ID in this browser links visits; it is not your account.'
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
  const { DeferredAnalyticsShell, analyticsShellImport } =
    await import('../../shell/DeferredAnalyticsShell')
  const originalLoad = analyticsShellImport.load

  // Rejection fails silently with empty output.
  analyticsShellImport.load = () => Promise.reject(new Error('chunk missing'))
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root!.render(createElement(DeferredAnalyticsShell)))
  await flush()
  expect(container.textContent).toBe('')

  // Successful load renders the loaded component.
  await act(async () => root!.unmount())
  analyticsShellImport.load = async () => ({
    ShellAnalyticsConsent: () => createElement('div', null, 'loaded-consent'),
  })
  root = createRoot(container)
  await act(async () => root!.render(createElement(DeferredAnalyticsShell)))
  await flush()
  expect(container.textContent).toBe('loaded-consent')

  analyticsShellImport.load = originalLoad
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
