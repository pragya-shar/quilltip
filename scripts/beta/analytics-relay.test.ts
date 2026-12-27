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

test('relay forwards only known events, allowed properties, and page-kind paths (never writer handles or article slugs)', async () => {
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_test')
  const { POST } = await loadRoute()

  // Even if a raw public article path arrives, the relay reduces it to '/[writer]/[article]'.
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
        $current_url: '/[writer]/[article]',
        $pathname: '/[writer]/[article]',
        $process_person_profile: false,
        $ip: null,
      },
    },
  })
  expect(JSON.stringify(sentBody())).not.toContain('writer_one')
  expect(JSON.stringify(sentBody())).not.toContain('my-article')

  // Raw writer path reduces to '/[writer]', and page-kind tokens pass through directly.
  upstream.mockClear()
  expect(
    (
      await POST(
        post({ event: '$pageview', distinctId: ID, path: '/writer_one' })
      )
    ).status
  ).toBe(204)
  expect(sentBody().body.properties).toMatchObject({
    $current_url: '/[writer]',
    $pathname: '/[writer]',
  })
  expect(JSON.stringify(sentBody())).not.toContain('writer_one')

  upstream.mockClear()
  expect(
    (
      await POST(
        post({
          event: '$pageview',
          distinctId: ID,
          path: '/[writer]/[article]',
        })
      )
    ).status
  ).toBe(204)
  expect(sentBody().body.properties).toMatchObject({
    $current_url: '/[writer]/[article]',
    $pathname: '/[writer]/[article]',
  })

  upstream.mockClear()
  expect(
    (
      await POST(
        post({
          event: '$pageview',
          distinctId: ID,
          path: '/[writer]',
        })
      )
    ).status
  ).toBe(204)
  expect(sentBody().body.properties).toMatchObject({
    $current_url: '/[writer]',
    $pathname: '/[writer]',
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

test('the Library is recorded as one page, without what was asked of it', async () => {
  const { safeAnalyticsPath } = await import('../../lib/analytics/paths')
  expect(safeAnalyticsPath('/library')).toBe('/library')
  expect(safeAnalyticsPath('/library/')).toBe('/library')
  expect(safeAnalyticsPath('/library?q=private-words#s-1')).toBe('/library')
  expect(safeAnalyticsPath('/library/private-words')).toBeNull()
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
    '/signin',
    '/signin/',
    '/Signin',
    '/SIGNIN',
    '/%73ignin',
    '/signin/reset',
    '/p/sharecode123',
    '/dashboard/wallet',
    '/dashboard/stats',
    '/ops/chain',
    '/wallet/practice',
    '/contact',
    '/contact#volunteer',
    '/contact/',
    '/Contact',
    '/CONTACT',
    '/%63ontact',
    '/YOU',
    '/Write/new',
    '/Pocket/',
    '/Dashboard/wallet',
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

test('relay forwards no visitor headers (IP, user agent, cookie, referer) upstream', async () => {
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_test')
  const { POST } = await loadRoute()

  const response = await POST(
    post(
      { event: '$pageview', distinctId: ID, path: '/' },
      {
        ...SAME_ORIGIN_HEADERS,
        'x-forwarded-for': '203.0.113.9',
        'x-real-ip': '203.0.113.9',
        'user-agent': 'Mozilla/5.0 VisitorAgent',
        cookie: 'session=visitor_cookie_secret',
        referer: 'https://quilltip.test/write/l-private-draft',
      }
    )
  )
  expect(response.status).toBe(204)
  expect(upstream).toHaveBeenCalledTimes(1)
  const call = upstream.mock.calls[0] as unknown as [string, RequestInit]
  const headers = call[1].headers as Record<string, string>
  expect(headers).toEqual({ 'content-type': 'application/json' })
  const serializedCall = JSON.stringify(call)
  expect(serializedCall).not.toContain('203.0.113.9')
  expect(serializedCall).not.toContain('VisitorAgent')
  expect(serializedCall).not.toContain('visitor_cookie_secret')
  expect(serializedCall).not.toContain('l-private-draft')
})

test('region table keeps privacy copy and relay host aligned on EU only', async () => {
  const { ANALYTICS_REGIONS, analyticsPrivacyRegionLabel } = await loadConfig()
  const { analyticsPrivacyParagraph, privacySections } =
    await import('../../lib/copy/legal-privacy')

  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_test')
  vi.stubEnv('ANALYTICS_REGION', 'eu')
  vi.stubEnv('ANALYTICS_POSTHOG_HOST', '')

  const { POST } = await loadRoute()
  const response = await POST(
    post({ event: '$pageview', distinctId: ID, path: '/' })
  )
  expect(response.status).toBe(204)
  expect(sentBody().url).toBe(`${ANALYTICS_REGIONS.eu.host}/i/v0/e/`)
  const label = analyticsPrivacyRegionLabel('eu')
  expect(label).toBe('the EU')

  const offCopy = analyticsPrivacyParagraph({
    enabled: false,
    regionLabel: label,
  })
  const onCopy = analyticsPrivacyParagraph({
    enabled: true,
    regionLabel: label,
  })
  expect(offCopy).toContain('currently turned off on Quilltip')
  expect(offCopy).toContain('page-speed ratings and ranges')
  expect(offCopy).toContain('when you send feedback (and which kind you chose)')
  expect(offCopy).toContain('without individual article links, writer handles')
  expect(offCopy).toContain('sign-in, and contact routes')
  expect(offCopy).toContain('hosted in the EU')
  expect(onCopy).toContain('turned on for this site')
  expect(onCopy).toContain('page-speed ratings and ranges')
  expect(onCopy).toContain('when you send feedback (and which kind you chose)')
  expect(onCopy).toContain('without individual article links, writer handles')
  expect(onCopy).toContain('sign-in, and contact routes')
  expect(onCopy).toContain('hosted in the EU')
  // How long events are kept, word for word. It stands before the choice.
  expect(offCopy).toContain(
    'PostHog would keep these events for 1 year and then delete them in monthly cleanups, so an event could stay up to about two months longer. Deleted events would stay in backups for about two weeks more. If you allow it,'
  )
  expect(onCopy).toContain(
    'PostHog keeps these events for 1 year and then deletes them in monthly cleanups, so an event can stay up to about two months longer. Deleted events stay in backups for about two weeks more. If you allow it,'
  )
  expect(offCopy).not.toContain('PostHog keeps these events')
  expect(onCopy).not.toContain('PostHog would keep')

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

test('relay refuses US region and any non-EU host or invalid region with 503', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  try {
    vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
    vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_secret_should_not_log')

    // US region with default host -> refused.
    vi.stubEnv('ANALYTICS_REGION', 'us')
    vi.stubEnv('ANALYTICS_POSTHOG_HOST', '')
    let { POST } = await loadRoute()
    let { analyticsServerKey } = await loadConfig()
    expect(analyticsServerKey()).toBeNull()
    expect(
      (await POST(post({ event: '$pageview', distinctId: ID, path: '/' })))
        .status
    ).toBe(503)

    // US region with US host -> still refused.
    vi.stubEnv('ANALYTICS_REGION', 'us')
    vi.stubEnv('ANALYTICS_POSTHOG_HOST', 'https://us.i.posthog.com')
    ;({ POST } = await loadRoute())
    ;({ analyticsServerKey } = await loadConfig())
    expect(analyticsServerKey()).toBeNull()
    expect(
      (await POST(post({ event: '$pageview', distinctId: ID, path: '/' })))
        .status
    ).toBe(503)

    // EU region with US host -> refused.
    vi.stubEnv('ANALYTICS_REGION', 'eu')
    vi.stubEnv('ANALYTICS_POSTHOG_HOST', 'https://us.i.posthog.com')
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

    // Invalid region value -> refused without echoing the raw value into logs.
    vi.stubEnv('ANALYTICS_REGION', 'phc_pasted_by_mistake')
    vi.stubEnv('ANALYTICS_POSTHOG_HOST', '')
    ;({ POST } = await loadRoute())
    expect(
      (await POST(post({ event: '$pageview', distinctId: ID, path: '/' })))
        .status
    ).toBe(503)

    expect(upstream).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalled()
    const logged = JSON.stringify(warn.mock.calls)
    expect(logged).not.toContain('phc_secret_should_not_log')
    expect(logged).not.toContain('phc_pasted_by_mistake')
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
      post(
        {
          event: '$pageview',
          distinctId: ID,
          path: '/ada_lovelace/notes-on-the-analytical-engine',
        },
        {
          ...SAME_ORIGIN_HEADERS,
          referer:
            'https://quilltip.test/ada_lovelace/notes-on-the-analytical-engine',
        }
      )
    )
    expect(failed.status).toBe(502)

    expect(warn).toHaveBeenCalledTimes(2)
    const logged = JSON.stringify(warn.mock.calls)
    expect(logged).toContain('401')
    expect(logged).toContain('"region":"eu"')
    expect(logged).not.toContain('phc_secret_key')
    expect(logged).not.toContain(ID)
    expect(logged).not.toContain('invalid api key')
    expect(logged).not.toContain('ada_lovelace')
    expect(logged).not.toContain('notes-on-the-analytical-engine')
  } finally {
    warn.mockRestore()
  }
})

test('relay compares the page with the address the browser asked for, not with the server’s own name', async () => {
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_test')
  const { POST } = await loadRoute()
  // `next start` puts its own name in the URL, whatever address was used.
  const from = (origin: string) =>
    POST(
      new Request('http://localhost:3000/api/analytics', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'sec-fetch-site': 'same-origin',
          host: 'quilltip.test',
          origin,
        },
        body: JSON.stringify({ event: '$pageview', distinctId: ID, path: '/' }),
      })
    )
  expect((await from('https://quilltip.test')).status).toBe(204)
  expect(upstream).toHaveBeenCalledTimes(1)
  expect((await from('http://localhost:3000')).status).toBe(403)
  expect((await from('https://elsewhere.example')).status).toBe(403)
  expect(upstream).toHaveBeenCalledTimes(1)
})
