// @vitest-environment node
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const ID = '0b7e3a52-8c1f-4d2e-9a6b-3f4c5d6e7f80'
const upstream = vi.fn(async () => new Response(null, { status: 200 }))

async function loadRoute() {
  vi.resetModules()
  return import('../../app/api/analytics/route')
}

async function loadConfig() {
  vi.resetModules()
  return import('../../lib/analytics/config')
}

function post(body: unknown, headers: Record<string, string> = {}) {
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
    (await POST(post({ event: '$pageview', distinctId: ID }))).status
  ).toBe(204)
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'false')
  vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_test')
  ;({ POST } = await loadRoute())
  expect(
    (await POST(post({ event: '$pageview', distinctId: ID }))).status
  ).toBe(204)
  expect(upstream).not.toHaveBeenCalled()
})

test('relay forwards only known events and allowed properties to a fixed path', async () => {
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_test')
  const { POST } = await loadRoute()
  const response = await POST(
    post(
      {
        event: 'feedback_sent',
        distinctId: ID,
        path: '/dashboard/feedback?from=/write?id=draft#x',
        properties: {
          category: 'idea',
          email: 'reader@example.test',
          wallet: 'G'.repeat(56),
          $ip: '203.0.113.9',
        },
      },
      { 'sec-fetch-site': 'same-origin', origin: 'https://quilltip.test' }
    )
  )
  expect(response.status).toBe(204)
  const { url, body } = sentBody()
  expect(url).toBe('https://eu.i.posthog.com/i/v0/e/')
  expect(body).toEqual({
    api_key: 'phc_test',
    event: 'feedback_sent',
    distinct_id: ID,
    properties: {
      category: 'idea',
      $current_url: '/dashboard/feedback',
      $pathname: '/dashboard/feedback',
      $process_person_profile: false,
      $ip: null,
    },
  })
})

test('relay rejects unknown events, bad ids, cross-site and oversized requests', async () => {
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_test')
  const { POST } = await loadRoute()
  expect(
    (await POST(post({ event: '$identify', distinctId: ID }))).status
  ).toBe(400)
  expect(
    (
      await POST(
        post({ event: '$pageview', distinctId: 'reader@example.test' })
      )
    ).status
  ).toBe(400)
  expect((await POST(post('not json'))).status).toBe(400)
  expect((await POST(post('null'))).status).toBe(400)
  expect(
    (
      await POST(
        post(
          { event: '$pageview', distinctId: ID },
          { origin: 'https://elsewhere.example' }
        )
      )
    ).status
  ).toBe(403)
  expect(
    (
      await POST(
        post(
          { event: '$pageview', distinctId: ID },
          { 'sec-fetch-site': 'cross-site' }
        )
      )
    ).status
  ).toBe(403)
  expect(
    (
      await POST(
        post({ event: '$pageview', distinctId: ID, pad: 'x'.repeat(100_000) })
      )
    ).status
  ).toBe(413)
  expect(upstream).not.toHaveBeenCalled()
})

test('relay replaces protocol-relative and missing paths with the root', async () => {
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_test')
  const { POST } = await loadRoute()
  await POST(
    post({ event: '$pageview', distinctId: ID, path: '//evil.example/x' })
  )
  expect(sentBody().body.properties.$pathname).toBe('/')
})

test('region table keeps privacy copy and relay host aligned for eu and us', async () => {
  const { ANALYTICS_REGIONS, analyticsPrivacyRegionLabel } = await loadConfig()

  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_test')

  for (const region of ['eu', 'us'] as const) {
    upstream.mockClear()
    vi.stubEnv('ANALYTICS_REGION', region)
    vi.stubEnv('ANALYTICS_POSTHOG_HOST', '')
    const { POST } = await loadRoute()
    const response = await POST(
      post(
        { event: '$pageview', distinctId: ID, path: '/' },
        { 'sec-fetch-site': 'same-origin', origin: 'https://quilltip.test' }
      )
    )
    expect(response.status).toBe(204)
    expect(sentBody().url).toBe(`${ANALYTICS_REGIONS[region].host}/i/v0/e/`)
    expect(analyticsPrivacyRegionLabel(region)).toBe(
      ANALYTICS_REGIONS[region].privacyLabel
    )
  }

  // The privacy page text matches the default EU region label.
  const privacySource = readFileSync(
    path.resolve(__dirname, '../../app/(app)/(public)/privacy/page.tsx'),
    'utf8'
  )
  expect(privacySource).toContain(analyticsPrivacyRegionLabel('eu'))
})

test('relay fails closed with 503 when host disagrees with region or region is invalid', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  try {
    vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
    vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_secret_should_not_log')

    // Default EU region with US host -> refused.
    vi.stubEnv('ANALYTICS_REGION', 'eu')
    vi.stubEnv('ANALYTICS_POSTHOG_HOST', 'https://us.i.posthog.com')
    let { POST } = await loadRoute()
    let { analyticsServerKey } = await loadConfig()
    expect(analyticsServerKey()).toBeNull()
    expect(
      (await POST(post({ event: '$pageview', distinctId: ID, path: '/' })))
        .status
    ).toBe(503)

    // US region with EU host -> refused.
    vi.stubEnv('ANALYTICS_REGION', 'us')
    vi.stubEnv('ANALYTICS_POSTHOG_HOST', 'https://eu.i.posthog.com')
    ;({ POST } = await loadRoute())
    ;({ analyticsServerKey } = await loadConfig())
    expect(analyticsServerKey()).toBeNull()
    expect(
      (await POST(post({ event: '$pageview', distinctId: ID, path: '/' })))
        .status
    ).toBe(503)

    // Arbitrary host -> refused.
    vi.stubEnv('ANALYTICS_REGION', 'eu')
    vi.stubEnv('ANALYTICS_POSTHOG_HOST', 'https://collector.example.test')
    ;({ POST } = await loadRoute())
    expect(
      (await POST(post({ event: '$pageview', distinctId: ID, path: '/' })))
        .status
    ).toBe(503)

    // Invalid region -> refused.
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

    // Without opt-in -> 503.
    vi.stubEnv('ANALYTICS_ALLOW_LOOPBACK_HOST', '')
    vi.stubEnv('VERCEL', '')
    let { POST } = await loadRoute()
    expect(
      (await POST(post({ event: '$pageview', distinctId: ID, path: '/' })))
        .status
    ).toBe(503)
    expect(upstream).not.toHaveBeenCalled()

    // With opt-in on Vercel -> still 503.
    vi.stubEnv('ANALYTICS_ALLOW_LOOPBACK_HOST', 'true')
    vi.stubEnv('VERCEL', '1')
    ;({ POST } = await loadRoute())
    expect(
      (await POST(post({ event: '$pageview', distinctId: ID, path: '/' })))
        .status
    ).toBe(503)
    expect(upstream).not.toHaveBeenCalled()

    // With opt-in locally -> forwards to loopback sink.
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
