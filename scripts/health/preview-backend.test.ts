import { afterEach, expect, test, vi } from 'vitest'
import {
  assertPreviewBackend,
  backendDeployment,
} from '../../lib/deploy/previewBackend'

const LIVE = 'https://upbeat-mockingbird-579.convex.cloud'
const V3 = 'https://tacit-salmon-216.convex.cloud'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetModules()
})

test.each([
  [LIVE, 'upbeat-mockingbird-579'],
  [
    ' HTTPS://Upbeat-Mockingbird-579.region.Convex.Site./ ',
    'upbeat-mockingbird-579',
  ],
  ['https://upbeat-mockingbird-579.convex.cloud.example.test', 'other'],
  ['http://localhost.:3210', 'local'],
  ['http://[::1]:3210', 'local'],
  ['malformed', 'other'],
  [' ', 'unset'],
  [undefined, 'unset'],
])('classifies the configured URL %s', (url, expected) => {
  expect(backendDeployment(url)).toBe(expected)
})

test('configuration refuses a hosted preview on a released backend with an upper-case flag', async () => {
  vi.stubEnv('VERCEL_ENV', ' PREVIEW ')
  vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'fix/fixture')
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', `${LIVE}.`)
  await expect(import('../../next.config')).rejects.toThrow(
    /preview build of fix\/fixture would use the live Convex backend upbeat-mockingbird-579/
  )
})

test.each([
  ['preview', V3],
  [' PREVIEW ', V3.replace('.cloud', '.site')],
  ['production', LIVE],
  ['development', LIVE],
  [undefined, LIVE],
])(
  'loads configuration for %s with an allowed backend and disables managed agent rules',
  async (environment, url) => {
    vi.stubEnv('VERCEL_ENV', environment)
    vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', url)
    await expect(import('../../next.config')).resolves.toMatchObject({
      default: { agentRules: false },
    })
  }
)

test('configuration refuses a preview backend alias', async () => {
  vi.stubEnv('VERCEL_ENV', 'preview')
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', 'https://backend.example.test')
  await expect(import('../../next.config')).rejects.toThrow(
    /requires NEXT_PUBLIC_CONVEX_URL/
  )
})

test.each([
  LIVE,
  ' HTTPS://Upbeat-Mockingbird-579.Convex.Site./ ',
  'https://upbeat-mockingbird-579.region.convex.site',
  'https://upbeat-mockingbird-579.u_s.convex.cloud',
  'https://upbeat-mockingbird-579.convex.cloud.example.test',
  V3.replace('https:', 'http:'),
  V3.replace('https://', 'https://reader:fixture@'),
  V3.replace('https://', 'https://@'),
  V3 + ':8080',
  undefined,
])('refuses a live or unclassifiable preview URL %s', (url) => {
  expect(() =>
    assertPreviewBackend({ VERCEL_ENV: 'preview', NEXT_PUBLIC_CONVEX_URL: url })
  ).toThrow(/live Convex backend|requires NEXT_PUBLIC_CONVEX_URL/)
})

test.each([
  'https://sample-otter-123.convex.cloud',
  'prod:sample-otter-123',
  'sample-otter-123,',
  'sample-otter-123,,sample-rabbit-456',
  '',
])(
  'refuses a malformed extra denylist entry %s without printing it',
  (extra) => {
    const build = () =>
      assertPreviewBackend({
        VERCEL_ENV: 'preview',
        NEXT_PUBLIC_CONVEX_URL: V3,
        QUILLTIP_PRODUCTION_CONVEX_DEPLOYMENTS: extra,
      })
    expect(build).toThrow(
      'QUILLTIP_PRODUCTION_CONVEX_DEPLOYMENTS must contain a comma-separated list of bare Convex deployment names. Omit the variable if there are no extra names.'
    )
    if (extra) expect(build).not.toThrow(extra)
  }
)

test('the guard includes extra released deployments', () => {
  expect(() =>
    assertPreviewBackend({
      VERCEL_ENV: 'preview',
      NEXT_PUBLIC_CONVEX_URL: 'https://sample-otter-123.convex.cloud',
      QUILLTIP_PRODUCTION_CONVEX_DEPLOYMENTS: ' Sample-Otter-123 ',
    })
  ).toThrow(/sample-otter-123/)
})

test('the health route reports the configured deployment even when the backend is unreachable', async () => {
  vi.stubEnv('VERCEL_ENV', 'preview')
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', V3)
  const fetchStub = vi.fn().mockRejectedValue(new Error('fixture unreachable'))
  vi.stubGlobal('fetch', fetchStub)
  const { GET } = await import('../../app/api/health/route')
  const response = await GET()
  expect(response.status).toBe(503)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(await response.json()).toMatchObject({
    environment: 'preview',
    backend: 'unreachable',
    backendDeployment: 'tacit-salmon-216',
  })
  expect(fetchStub).toHaveBeenCalledTimes(1)
})
