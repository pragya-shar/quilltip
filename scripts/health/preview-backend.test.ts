import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  assertPreviewBackend,
  backendDeployment,
} from '../../lib/deploy/previewBackend'
import vercelConfig from '../../vercel.json'

const LIVE = 'https://upbeat-mockingbird-579.convex.cloud'
const TEST_BACKEND = 'https://efficient-tern-39.convex.cloud'

beforeEach(() => {
  for (const name of Object.keys(process.env)) {
    if (
      name === 'QUILLTIP_VERCEL_BUILD' ||
      name === 'VERCEL' ||
      name.startsWith('VERCEL_') ||
      name.startsWith('NEXT_PUBLIC_VERCEL_')
    ) {
      vi.stubEnv(name, undefined)
    }
  }
})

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

test('refuses a hosted preview on the site backend', () => {
  expect(() =>
    assertPreviewBackend({
      VERCEL_ENV: 'preview',
      NEXT_PUBLIC_CONVEX_URL: 'https://tacit-salmon-216.convex.cloud',
    })
  ).toThrow(/would use the live Convex backend tacit-salmon-216/)
})

test('the Vercel build command requires an environment even without platform metadata', async () => {
  const marker = /\bQUILLTIP_VERCEL_BUILD=(\w+)/.exec(vercelConfig.buildCommand)
  vi.stubEnv('QUILLTIP_VERCEL_BUILD', marker?.[1])
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', LIVE)
  await expect(import('../../next.config')).rejects.toThrow(
    /^Vercel builds require a recognized VERCEL_ENV\./
  )
})

test.each([
  ['VERCEL', '1'],
  ['VERCEL_URL', 'example.vercel.app'],
  ['VERCEL_GIT_COMMIT_REF', 'fix/fixture'],
  ['NEXT_PUBLIC_VERCEL_URL', 'example.vercel.app'],
])(
  'configuration refuses missing environment metadata with %s alone',
  async (name, value) => {
    vi.stubEnv(name, value)
    vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', LIVE)
    await expect(import('../../next.config')).rejects.toThrow(
      /^Vercel builds require a recognized VERCEL_ENV\./
    )
  }
)

test.each(['unrecognized-fixture', '   '])(
  'configuration refuses invalid hosted environment metadata with a fixed error',
  async (environment) => {
    vi.stubEnv('VERCEL_URL', 'example.vercel.app')
    vi.stubEnv('VERCEL_ENV', environment)
    vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', LIVE)
    await expect(import('../../next.config')).rejects.toThrow(
      /^Vercel builds require a recognized VERCEL_ENV\. Enable access to System Environment Variables in the Vercel project settings\.$/
    )
  }
)

test.each([
  ['preview', TEST_BACKEND],
  [' PRODUCTION ', LIVE],
  ['development', LIVE],
])(
  'configuration loads for hosted %s with its backend',
  async (environment, url) => {
    vi.stubEnv('VERCEL', '1')
    vi.stubEnv('VERCEL_ENV', environment)
    vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', url)
    await expect(import('../../next.config')).resolves.toMatchObject({
      default: { agentRules: false },
    })
  }
)

test('ordinary CI can load configuration without Vercel metadata', async () => {
  vi.stubEnv('CI', 'true')
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', LIVE)
  await expect(import('../../next.config')).resolves.toMatchObject({
    default: { agentRules: false },
  })
})

test.each([
  ['preview', TEST_BACKEND],
  [' PREVIEW ', TEST_BACKEND.replace('.cloud', '.site')],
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
  TEST_BACKEND.replace('https:', 'http:'),
  TEST_BACKEND.replace('https://', 'https://reader:fixture@'),
  TEST_BACKEND.replace('https://', 'https://@'),
  TEST_BACKEND + ':8080',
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
        NEXT_PUBLIC_CONVEX_URL: TEST_BACKEND,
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
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', TEST_BACKEND)
  const fetchStub = vi.fn().mockRejectedValue(new Error('fixture unreachable'))
  vi.stubGlobal('fetch', fetchStub)
  const { GET } = await import('../../app/api/health/route')
  const response = await GET()
  expect(response.status).toBe(503)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(await response.json()).toMatchObject({
    environment: 'preview',
    backend: 'unreachable',
    backendDeployment: 'efficient-tern-39',
  })
  expect(fetchStub).toHaveBeenCalledTimes(1)
})
