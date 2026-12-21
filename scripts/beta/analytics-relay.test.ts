// @vitest-environment node
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const ID = '0b7e3a52-8c1f-4d2e-9a6b-3f4c5d6e7f80'
const SAME_ORIGIN_HEADERS = {
  'sec-fetch-site': 'same-origin',
  origin: 'https://quilltip.test',
}
const upstream = vi.fn(async () => new Response(null, { status: 200 }))

async function loadRoute() {
  vi.resetModules()
  return import('../../app/api/analytics/route')
}

async function loadConfig() {
  vi.resetModules()
  return import('../../lib/analytics/config')
}

function post(
  body: unknown,
  headers: Record<string, string> = SAME_ORIGIN_HEADERS
) {
  return new Request('https://quilltip.test/api/analytics', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

function sentBody() {
  const call = upstream.mock.calls[0] as unknown as [string, RequestInit]
  return { url: call[0], body: JSON.parse(String(call[1].body)) }
}

beforeEach(() => {
  upstream.mockClear()
  vi.stubGlobal('fetch', upstream)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

test('relay is off without the public flag or the server key', async () => {
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.stubEnv('ANALYTICS_POSTHOG_KEY', '')
  let { POST } = await loadRoute()
  expect(
    (await POST(post({ event: '$pageview', distinctId: ID, path: '/' }))).status
  ).toBe(204)

  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'false')
  vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_test')
  ;({ POST } = await loadRoute())
  expect(
    (await POST(post({ event: '$pageview', distinctId: ID, path: '/' }))).status
  ).toBe(204)
  expect(upstream).not.toHaveBeenCalled()
})

test('relay forwards only known events, allowed properties, and safe public paths', async () => {
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_test')
  const { POST } = await loadRoute()

  const pageview = await POST(
    post({
      event: '$pageview',
      distinctId: ID,
      path: '/writer_one/my-article?email=reader@example.test#frag',
      properties: {
        email: 'reader@example.test',
        wallet: 'G'.repeat(56),
        $ip: '203.0.113.9',
        freeText: 'draft body',
      },
    })
  )
  expect(pageview.status).toBe(204)
  expect(sentBody()).toEqual({
    url: 'https://eu.i.posthog.com/i/v0/e/',
    body: {
      api_key: 'phc_test',
      event: '$pageview',
      distinct_id: ID,
      properties: {
        $current_url: '/writer_one/my-article',
        $pathname: '/writer_one/my-article',
        $process_person_profile: false,
        $ip: null,
      },
    },
  })

  // feedback_sent never includes any page path (it originates from private /you).
  upstream.mockClear()
  const feedback = await POST(
    post({
      event: 'feedback_sent',
      distinctId: ID,
      path: '/you?from=/write/l-secret-draft#x',
      properties: {
        category: 'idea',
        email: 'reader@example.test',
        wallet: 'G'.repeat(56),
        $ip: '203.0.113.9',
      },
    })
  )
  expect(feedback.status).toBe(204)
  expect(sentBody().body).toEqual({
    api_key: 'phc_test',
    event: 'feedback_sent',
    distinct_id: ID,
    properties: {
      category: 'idea',
      $process_person_profile: false,
      $ip: null,
    },
  })
})

test('relay honours DNT and GPC headers on the server without calling upstream', async () => {
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_test')
  const { POST } = await loadRoute()

  expect(
    (
      await POST(
        post(
          { event: '$pageview', distinctId: ID, path: '/' },
          { ...SAME_ORIGIN_HEADERS, 'sec-gpc': '1' }
        )
      )
    ).status
  ).toBe(204)

  expect(
    (
      await POST(
        post(
          { event: '$pageview', distinctId: ID, path: '/' },
          { ...SAME_ORIGIN_HEADERS, dnt: '1' }
        )
      )
    ).status
  ).toBe(204)

  expect(upstream).not.toHaveBeenCalled()
})

test('relay accepts browser fetch and sendBeacon same-origin shapes and refuses missing or cross-site headers', async () => {
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_test')
  const { POST } = await loadRoute()

  // Accepted: fetch with Origin + Sec-Fetch-Site: same-origin.
  expect(
    (
      await POST(
        post(
          { event: '$pageview', distinctId: ID, path: '/' },
          { origin: 'https://quilltip.test', 'sec-fetch-site': 'same-origin' }
        )
      )
    ).status
  ).toBe(204)

  // Accepted: navigator.sendBeacon (Origin only, text/plain;charset=UTF-8).
  expect(
    (
      await POST(
        new Request('https://quilltip.test/api/analytics', {
          method: 'POST',
          headers: {
            'content-type': 'text/plain;charset=UTF-8',
            origin: 'https://quilltip.test',
          },
          body: JSON.stringify({
            event: '$pageview',
            distinctId: ID,
            path: '/',
          }),
        })
      )
    ).status
  ).toBe(204)

  // Accepted: navigator.sendBeacon with Sec-Fetch-Site: same-origin.
  expect(
    (
      await POST(
        new Request('https://quilltip.test/api/analytics', {
          method: 'POST',
          headers: {
            'content-type': 'text/plain;charset=UTF-8',
            origin: 'https://quilltip.test',
            'sec-fetch-site': 'same-origin',
          },
          body: JSON.stringify({
            event: '$pageview',
            distinctId: ID,
            path: '/',
          }),
        })
      )
    ).status
  ).toBe(204)

  // Accepted: Sec-Fetch-Site: same-origin when Origin is absent.
  expect(
    (
      await POST(
        post(
          { event: '$pageview', distinctId: ID, path: '/' },
          { 'sec-fetch-site': 'same-origin' }
        )
      )
    ).status
  ).toBe(204)
  expect(upstream).toHaveBeenCalledTimes(4)

  // Refused (403): missing both Origin and Sec-Fetch-Site (e.g. curl), cross-site, same-site, none, null/invalid origin.
  upstream.mockClear()
  const refusedHeaders: Record<string, string>[] = [
    {},
    { origin: 'https://elsewhere.example' },
    {
      origin: 'https://elsewhere.example',
      'sec-fetch-site': 'same-origin',
    },
    { origin: 'null' },
    { origin: 'file:///tmp/page.html' },
    { origin: 'https://quilltip.test', 'sec-fetch-site': 'cross-site' },
    { origin: 'https://quilltip.test', 'sec-fetch-site': 'same-site' },
    { 'sec-fetch-site': 'none' },
  ]
  for (const headers of refusedHeaders) {
    expect(
      (
        await POST(
          post({ event: '$pageview', distinctId: ID, path: '/' }, headers)
        )
      ).status,
      JSON.stringify(headers)
    ).toBe(403)
  }
  expect(upstream).not.toHaveBeenCalled()
})

test('relay rejects unknown events, bad ids, malformed JSON, and oversized bodies', async () => {
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_test')
  const { POST } = await loadRoute()

  expect(
    (await POST(post({ event: '$identify', distinctId: ID, path: '/' }))).status
  ).toBe(400)
  expect(
    (
      await POST(
        post({
          event: '$pageview',
          distinctId: 'reader@example.test',
          path: '/',
        })
      )
    ).status
  ).toBe(400)
  expect((await POST(post('not json'))).status).toBe(400)
  expect((await POST(post('null'))).status).toBe(400)
  expect(
    (
      await POST(
        post({
          event: '$pageview',
          distinctId: ID,
          path: '/',
          pad: 'x'.repeat(100_000),
        })
      )
    ).status
  ).toBe(413)
  expect(upstream).not.toHaveBeenCalled()
})

test('relay refuses private routes, share codes, wallet keys, secrets, and malformed paths', async () => {
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_test')
  const { POST } = await loadRoute()

  const disallowedPaths = [
    undefined,
    '',
    '//evil.example/x',
    '/../secret',
    '/write',
    '/write/l-9f8e7d6c-5b4a-4321-8765-abcdef123456',
    '/pocket',
    '/you',
    '/shelf',
    '/signin/reset',
    '/p/sharecode123',
    '/dashboard/wallet',
    '/dashboard/stats',
    '/ops/chain',
    '/wallet/practice',
    '/contact',
    '/contact#volunteer',
    '/system',
    '/api/analytics',
    `/G${'A'.repeat(55)}`,
    `/S${'B'.repeat(55)}`,
    `/${ID}`,
    '/phc_secret_token',
    '/reader@example.test',
    '/writer/article/extra',
    '/writer/%2e%2e',
  ]

  for (const disallowedPath of disallowedPaths) {
    expect(
      (
        await POST(
          post({ event: '$pageview', distinctId: ID, path: disallowedPath })
        )
      ).status,
      String(disallowedPath)
    ).toBe(400)
  }

  // waitlist_joined is accepted only on /waitlist.
  expect(
    (
      await POST(
        post({ event: 'waitlist_joined', distinctId: ID, path: '/you' })
      )
    ).status
  ).toBe(400)
  expect(upstream).not.toHaveBeenCalled()

  expect(
    (
      await POST(
        post({ event: 'waitlist_joined', distinctId: ID, path: '/waitlist' })
      )
    ).status
  ).toBe(204)
  expect(upstream).toHaveBeenCalledTimes(1)
})

test('region table keeps privacy copy and relay host aligned for eu and us', async () => {
  const { ANALYTICS_REGIONS, analyticsPrivacyRegionLabel } = await loadConfig()
  const { analyticsPrivacyParagraph, privacySections } =
    await import('../../lib/copy/legal-privacy')

  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_test')

  for (const region of ['eu', 'us'] as const) {
    upstream.mockClear()
    vi.stubEnv('ANALYTICS_REGION', region)
    vi.stubEnv('ANALYTICS_POSTHOG_HOST', '')
    const { POST } = await loadRoute()
    const response = await POST(
      post({ event: '$pageview', distinctId: ID, path: '/' })
    )
    expect(response.status).toBe(204)
    expect(sentBody().url).toBe(`${ANALYTICS_REGIONS[region].host}/i/v0/e/`)
    const label = analyticsPrivacyRegionLabel(region)
    expect(label).toBe(ANALYTICS_REGIONS[region].privacyLabel)

    const offCopy = analyticsPrivacyParagraph({
      enabled: false,
      regionLabel: label,
    })
    const onCopy = analyticsPrivacyParagraph({
      enabled: true,
      regionLabel: label,
    })
    expect(offCopy).toContain('currently turned off on Quilltip')
    expect(offCopy).toContain(`hosted in ${label}`)
    expect(onCopy).toContain('turned on for this site')
    expect(onCopy).toContain(`hosted in ${label}`)
  }

  // The privacy page renders through the shared region and dynamic copy helpers,
  // and the policy sections no longer claim Vercel Analytics.
  const privacySource = readFileSync(
    path.resolve(__dirname, '../../app/(app)/(public)/privacy/page.tsx'),
    'utf8'
  )
  expect(privacySource).toContain('analyticsPrivacyRegionLabel')
  expect(privacySource).toContain('analyticsPrivacyParagraph')
  expect(
    privacySections.flatMap((section) => section.paragraphs).join(' ')
  ).not.toContain('Vercel Analytics')
})

test('relay fails closed with 503 when host disagrees with region or region is invalid', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  try {
    vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
    vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_secret_should_not_log')

    vi.stubEnv('ANALYTICS_REGION', 'eu')
    vi.stubEnv('ANALYTICS_POSTHOG_HOST', 'https://us.i.posthog.com')
    let { POST } = await loadRoute()
    let { analyticsServerKey } = await loadConfig()
    expect(analyticsServerKey()).toBeNull()
    expect(
      (await POST(post({ event: '$pageview', distinctId: ID, path: '/' })))
        .status
    ).toBe(503)

    vi.stubEnv('ANALYTICS_REGION', 'us')
    vi.stubEnv('ANALYTICS_POSTHOG_HOST', 'https://eu.i.posthog.com')
    ;({ POST } = await loadRoute())
    ;({ analyticsServerKey } = await loadConfig())
    expect(analyticsServerKey()).toBeNull()
    expect(
      (await POST(post({ event: '$pageview', distinctId: ID, path: '/' })))
        .status
    ).toBe(503)

    vi.stubEnv('ANALYTICS_REGION', 'eu')
    vi.stubEnv('ANALYTICS_POSTHOG_HOST', 'https://collector.example.test')
    ;({ POST } = await loadRoute())
    expect(
      (await POST(post({ event: '$pageview', distinctId: ID, path: '/' })))
        .status
    ).toBe(503)

    vi.stubEnv('ANALYTICS_REGION', 'ap')
    vi.stubEnv('ANALYTICS_POSTHOG_HOST', '')
    ;({ POST } = await loadRoute())
    expect(
      (await POST(post({ event: '$pageview', distinctId: ID, path: '/' })))
        .status
    ).toBe(503)

    expect(upstream).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalled()
    expect(JSON.stringify(warn.mock.calls)).not.toContain(
      'phc_secret_should_not_log'
    )
  } finally {
    warn.mockRestore()
  }
})

test('loopback sink host works only outside Vercel with explicit opt-in', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  try {
    vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
    vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_fixture')
    vi.stubEnv('ANALYTICS_REGION', 'eu')
    vi.stubEnv('ANALYTICS_POSTHOG_HOST', 'http://127.0.0.1:4699')

    vi.stubEnv('ANALYTICS_ALLOW_LOOPBACK_HOST', '')
    vi.stubEnv('VERCEL', '')
    let { POST } = await loadRoute()
    expect(
      (await POST(post({ event: '$pageview', distinctId: ID, path: '/' })))
        .status
    ).toBe(503)
    expect(upstream).not.toHaveBeenCalled()

    vi.stubEnv('ANALYTICS_ALLOW_LOOPBACK_HOST', 'true')
    vi.stubEnv('VERCEL', '1')
    ;({ POST } = await loadRoute())
    expect(
      (await POST(post({ event: '$pageview', distinctId: ID, path: '/' })))
        .status
    ).toBe(503)
    expect(upstream).not.toHaveBeenCalled()

    vi.stubEnv('VERCEL', '')
    ;({ POST } = await loadRoute())
    expect(
      (await POST(post({ event: '$pageview', distinctId: ID, path: '/' })))
        .status
    ).toBe(204)
    expect(sentBody().url).toBe('http://127.0.0.1:4699/i/v0/e/')
  } finally {
    warn.mockRestore()
  }
})

test('relay returns 502 and logs status only when upstream rejects or fails', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  try {
    vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
    vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_secret_key')
    vi.stubEnv('ANALYTICS_REGION', 'eu')

    upstream.mockResolvedValueOnce(
      new Response('invalid api key phc_secret_key', { status: 401 })
    )
    const { POST } = await loadRoute()
    const rejected = await POST(
      post({ event: '$pageview', distinctId: ID, path: '/' })
    )
    expect(rejected.status).toBe(502)

    upstream.mockRejectedValueOnce(new Error('connect ECONNREFUSED'))
    const failed = await POST(
      post({ event: '$pageview', distinctId: ID, path: '/' })
    )
    expect(failed.status).toBe(502)

    expect(warn).toHaveBeenCalledTimes(2)
    const logged = JSON.stringify(warn.mock.calls)
    expect(logged).toContain('401')
    expect(logged).toContain('"region":"eu"')
    expect(logged).not.toContain('phc_secret_key')
    expect(logged).not.toContain(ID)
    expect(logged).not.toContain('invalid api key')
  } finally {
    warn.mockRestore()
  }
})
