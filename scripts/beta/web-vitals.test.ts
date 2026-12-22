import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  WEB_VITAL_BANDS,
  webVitalProperties,
  webVitalRoute,
} from '../../lib/analytics/webVitals'

const ID = '0b7e3a52-8c1f-4d2e-9a6b-3f4c5d6e7f80'
const upstream = vi.fn(async () => new Response(null, { status: 200 }))

beforeEach(() => {
  upstream.mockClear()
  vi.stubGlobal('fetch', upstream)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

test('page kinds come from the path without exposing its parts', () => {
  expect(webVitalRoute('/')).toBe('landing')
  expect(webVitalRoute('/login')).toBe('login')
  expect(webVitalRoute('/articles')).toBe('articles')
  expect(webVitalRoute('/[writer]/[article]')).toBe('article')
  expect(webVitalRoute('/[writer]')).toBe('other')
  expect(webVitalRoute('/q3a2080e99bcf4027a2c/the-harbour-before-dawn')).toBe(
    'article'
  )
  expect(webVitalRoute('/dashboard/stats')).toBe('other')
  expect(webVitalRoute('/q3a2080e99bcf4027a2c')).toBe('other')
})

test('app pages with two segments and deeper paths are not articles', () => {
  expect(webVitalRoute('/wallet/practice')).toBe('other')
  expect(webVitalRoute('/demo/write')).toBe('other')
  expect(webVitalRoute('/ops/chain')).toBe('other')
  expect(webVitalRoute('/q3a2080e99bcf4027a2c/the-harbour/notes')).toBe('other')
  expect(webVitalRoute('/a/b/c')).toBe('other')
})

test('measurements become a rating and a band, never the number or device class', () => {
  expect(
    webVitalProperties(
      { name: 'LCP', value: 1873.4, rating: 'good' },
      '/articles'
    )
  ).toEqual({
    metric: 'LCP',
    rating: 'good',
    band: '1500-1999',
    route: 'articles',
  })
  expect(
    webVitalProperties(
      { name: 'CLS', value: 0.12, rating: 'needs-improvement' },
      '/[writer]/[article]'
    )
  ).toEqual({
    metric: 'CLS',
    rating: 'needs-improvement',
    band: '0.1-0.249',
    route: 'article',
  })
  expect(
    webVitalProperties({ name: 'INP', value: 520, rating: 'poor' }, '/')
  ).toMatchObject({ band: '>=500' })
  expect(
    webVitalProperties(
      { name: 'LCP', value: 2000, rating: 'needs-improvement' },
      '/'
    )
  ).toMatchObject({ band: '2000-2499' })
})

test('unknown measures, ratings and values are not reported', () => {
  expect(
    webVitalProperties({ name: 'FID', value: 10, rating: 'good' }, '/')
  ).toBeNull()
  expect(
    webVitalProperties({ name: 'LCP', value: 10, rating: 'great' }, '/')
  ).toBeNull()
  expect(
    webVitalProperties({ name: 'LCP', value: Number.NaN, rating: 'good' }, '/')
  ).toBeNull()
})

test('the relay forwards web_vital with fixed values only and drops device', async () => {
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_test')
  vi.resetModules()
  const { POST } = await import('../../app/api/analytics/route')
  const response = await POST(
    new Request('https://quilltip.test/api/analytics', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'sec-fetch-site': 'same-origin',
      },
      body: JSON.stringify({
        event: 'web_vital',
        distinctId: ID,
        path: '/[writer]/[article]',
        properties: {
          metric: 'LCP',
          rating: 'good',
          band: '1500-1999',
          route: 'article',
          device: 'mobile',
          value: 1873.4,
          element: 'img.cover',
        },
      }),
    })
  )
  expect(response.status).toBe(204)
  const call = upstream.mock.calls[0] as unknown as [string, RequestInit]
  const body = JSON.parse(String(call[1].body))
  expect(body.event).toBe('web_vital')
  expect(body.properties).toEqual({
    metric: 'LCP',
    rating: 'good',
    band: '1500-1999',
    route: 'article',
    $current_url: '/[writer]/[article]',
    $pathname: '/[writer]/[article]',
    $process_person_profile: false,
    $ip: null,
  })
  expect(body.properties.device).toBeUndefined()
  expect(body.properties.value).toBeUndefined()
  expect(body.properties.element).toBeUndefined()
  expect(WEB_VITAL_BANDS).toContain('1500-1999')
})

test('the relay drops values outside each list', async () => {
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_test')
  vi.resetModules()
  const { POST } = await import('../../app/api/analytics/route')
  const response = await POST(
    new Request('https://quilltip.test/api/analytics', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'sec-fetch-site': 'same-origin',
      },
      body: JSON.stringify({
        event: 'web_vital',
        distinctId: ID,
        path: '/articles',
        properties: {
          metric: 'LCP',
          rating: 'very good',
          band: 'someone@example.com',
          route: '/q/slug',
          device: 'tablet',
        },
      }),
    })
  )
  expect(response.status).toBe(204)
  const call = upstream.mock.calls[0] as unknown as [string, RequestInit]
  const body = JSON.parse(String(call[1].body))
  expect(body.properties.metric).toBe('LCP')
  for (const key of ['rating', 'band', 'route', 'device'])
    expect(body.properties).not.toHaveProperty(key)
  expect(JSON.stringify(body)).not.toContain('someone@example.com')
  expect(JSON.stringify(body)).not.toContain('/q/slug')
})

test('the relay refuses web_vital events on private routes', async () => {
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_test')
  vi.resetModules()
  const { POST } = await import('../../app/api/analytics/route')
  for (const privatePath of [
    '/write/l-secret',
    '/dashboard/stats',
    '/pocket',
    '/signin',
    '/contact',
  ]) {
    const response = await POST(
      new Request('https://quilltip.test/api/analytics', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'sec-fetch-site': 'same-origin',
        },
        body: JSON.stringify({
          event: 'web_vital',
          distinctId: ID,
          path: privatePath,
          properties: {
            metric: 'LCP',
            rating: 'good',
            band: '1500-1999',
            route: 'other',
            device: 'mobile',
          },
        }),
      })
    )
    expect(response.status, privatePath).toBe(400)
  }
  expect(upstream).not.toHaveBeenCalled()
})
