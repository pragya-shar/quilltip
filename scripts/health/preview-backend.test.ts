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

test('configuration refuses a hosted preview on a released backend', async () => {
  vi.stubEnv('VERCEL_ENV', 'preview')
  vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'fix/fixture')
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', `${LIVE}.`)
  await expect(import('../../next.config')).rejects.toThrow(
    /preview build of fix\/fixture would use the live Convex backend upbeat-mockingbird-579/
  )
})

test.each([
  ['preview', V3],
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
  expect(await response.json()).toMatchObject({
    environment: 'preview',
    backend: 'unreachable',
    backendDeployment: 'tacit-salmon-216',
  })
  expect(fetchStub).toHaveBeenCalledTimes(1)
})
