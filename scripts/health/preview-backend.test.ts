import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  assertPreviewBackend,
  convexDeploymentName,
  previewBackendProblem,
} from '../../lib/deploy/previewBackend'
import { buildHealthReport } from '../../lib/health/buildHealthReport'

// A preview build must not use the backend of the released site (#959).
// Deployment names are public: they are in convex/lib/networkGuard.ts.
const LIVE = 'https://upbeat-mockingbird-579.convex.cloud'
const INTEGRATION = 'https://efficient-tern-39.convex.cloud'
const V3 = 'https://tacit-salmon-216.convex.cloud'

describe('convexDeploymentName', () => {
  it('reads the deployment name of a Convex URL', () => {
    expect(convexDeploymentName(LIVE)).toBe('upbeat-mockingbird-579')
    expect(convexDeploymentName(`${INTEGRATION}/`)).toBe('efficient-tern-39')
    expect(
      convexDeploymentName(' HTTPS://Upbeat-Mockingbird-579.CONVEX.cloud ')
    ).toBe('upbeat-mockingbird-579')
    expect(
      convexDeploymentName('https://upbeat-mockingbird-579.convex.site')
    ).toBe('upbeat-mockingbird-579')
    expect(
      convexDeploymentName(
        'https://upbeat-mockingbird-579.eu-west-1.convex.cloud'
      )
    ).toBe('upbeat-mockingbird-579')
  })

  it('reads the name of a host with a trailing dot, the same host', () => {
    expect(convexDeploymentName(`${LIVE}.`)).toBe('upbeat-mockingbird-579')
    expect(
      convexDeploymentName('https://Upbeat-Mockingbird-579.Convex.Cloud./')
    ).toBe('upbeat-mockingbird-579')
    expect(convexDeploymentName('http://localhost.:3210')).toBe('local')
  })

  it('names a backend on this machine `local`, and nothing else', () => {
    expect(convexDeploymentName('http://127.0.0.1:3299')).toBe('local')
    expect(convexDeploymentName('http://localhost:3210')).toBe('local')
    expect(convexDeploymentName('http://[::1]:3210')).toBe('local')
    expect(convexDeploymentName('https://placeholder.example.com')).toBeNull()
    expect(convexDeploymentName('not a url')).toBeNull()
    expect(convexDeploymentName('')).toBeNull()
    expect(convexDeploymentName(undefined)).toBeNull()
  })
})

describe('previewBackendProblem', () => {
  it('stops a preview build that names the live backend', () => {
    const problem = previewBackendProblem({
      VERCEL_ENV: 'preview',
      VERCEL_GIT_COMMIT_REF: 'fix/some-branch',
      NEXT_PUBLIC_CONVEX_URL: LIVE,
    })
    expect(problem).toContain('preview build of fix/some-branch')
    expect(problem).toContain('upbeat-mockingbird-579')
    expect(problem).toContain('docs/DEPLOYMENT.md')
  })

  it('stops a preview on the live backend written with a trailing dot', () => {
    expect(
      previewBackendProblem({
        VERCEL_ENV: 'preview',
        NEXT_PUBLIC_CONVEX_URL: `${LIVE}.`,
      })
    ).toContain('upbeat-mockingbird-579')
  })

  it('stops a preview on an extra live deployment named in the environment', () => {
    expect(
      previewBackendProblem({
        VERCEL_ENV: 'preview',
        NEXT_PUBLIC_CONVEX_URL: 'https://happy-otter-123.convex.cloud',
        QUILLTIP_PRODUCTION_CONVEX_DEPLOYMENTS: 'happy-otter-123',
      })
    ).toContain('happy-otter-123')
  })

  it('lets every other build through', () => {
    const cases: [string, Record<string, string | undefined>][] = [
      [
        'production on the live backend',
        { VERCEL_ENV: 'production', NEXT_PUBLIC_CONVEX_URL: LIVE },
      ],
      [
        'a preview on the integration backend',
        { VERCEL_ENV: 'preview', NEXT_PUBLIC_CONVEX_URL: INTEGRATION },
      ],
      [
        'an overhaul/v3 preview on its own backend',
        {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'overhaul/v3',
          NEXT_PUBLIC_CONVEX_URL: V3,
        },
      ],
      [
        'a preview on a local backend',
        {
          VERCEL_ENV: 'preview',
          NEXT_PUBLIC_CONVEX_URL: 'http://127.0.0.1:3299',
        },
      ],
      ['a preview with no backend set', { VERCEL_ENV: 'preview' }],
      [
        'the hosting development environment',
        { VERCEL_ENV: 'development', NEXT_PUBLIC_CONVEX_URL: LIVE },
      ],
      [
        'a local build (no hosting environment)',
        { NEXT_PUBLIC_CONVEX_URL: LIVE },
      ],
      [
        'the CI build',
        { NEXT_PUBLIC_CONVEX_URL: 'https://placeholder.convex.cloud' },
      ],
      [
        'the CI stand-in backend',
        { NEXT_PUBLIC_CONVEX_URL: 'http://127.0.0.1:3299' },
      ],
    ]
    for (const [label, env] of cases)
      expect(previewBackendProblem(env), label).toBeNull()
  })

  it('assertPreviewBackend throws only with a problem', () => {
    expect(() =>
      assertPreviewBackend({
        VERCEL_ENV: 'preview',
        NEXT_PUBLIC_CONVEX_URL: LIVE,
      })
    ).toThrow(/backend of the released site/)
    expect(() =>
      assertPreviewBackend({
        VERCEL_ENV: 'preview',
        NEXT_PUBLIC_CONVEX_URL: INTEGRATION,
      })
    ).not.toThrow()
  })
})

describe('next.config.ts runs the check', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('refuses to load for a preview on the live backend', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', LIVE)
    await expect(import('../../next.config')).rejects.toThrow(
      /backend of the released site/
    )
  })

  it('loads for production on the live backend and a preview on integration', async () => {
    vi.stubEnv('VERCEL_ENV', 'production')
    vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', LIVE)
    await expect(import('../../next.config')).resolves.toBeDefined()
    vi.resetModules()
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', INTEGRATION)
    await expect(import('../../next.config')).resolves.toBeDefined()
  })
})

describe('the health report names the backend (#959)', () => {
  const report = (convexUrl?: string) =>
    buildHealthReport({ env: {}, network: 'TESTNET', backend: 'ok', convexUrl })
      .backendDeployment

  it('by its deployment name, `local`, `other` or `unset`', () => {
    expect(report(INTEGRATION)).toBe('efficient-tern-39')
    expect(report(LIVE)).toBe('upbeat-mockingbird-579')
    expect(report('http://127.0.0.1:3299')).toBe('local')
    expect(report('https://placeholder.example.com')).toBe('other')
    expect(report(undefined)).toBe('unset')
  })
})
