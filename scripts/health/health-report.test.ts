import { afterEach, describe, expect, it, vi } from 'vitest'

import { LOOK_MARK_MS } from '../../convex/lib/lookMark'
import {
  LOOK_SILENT_MS,
  buildHealthReport,
  checkBackend,
  checkChainHealth,
  resolveBuildCommit,
} from '../../lib/health/buildHealthReport'

describe('resolveBuildCommit', () => {
  it('prefers the Vercel commit, then explicit and CI values', () => {
    expect(
      resolveBuildCommit({
        VERCEL_GIT_COMMIT_SHA: 'vercel',
        NEXT_PUBLIC_BUILD_COMMIT: 'explicit',
        GITHUB_SHA: 'ci',
      })
    ).toBe('vercel')
    expect(
      resolveBuildCommit({
        NEXT_PUBLIC_BUILD_COMMIT: 'explicit',
        GITHUB_SHA: 'ci',
      })
    ).toBe('explicit')
    expect(resolveBuildCommit({ GITHUB_SHA: 'ci' })).toBe('ci')
    expect(resolveBuildCommit({})).toBe('unknown')
  })
})

describe('checkBackend', () => {
  it('reports unconfigured without a Convex URL', async () => {
    expect(await checkBackend(undefined)).toBe('unconfigured')
  })

  it('calls the Convex version endpoint', async () => {
    const fetchImpl = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response('1.0', { status: 200 })
    )
    expect(
      await checkBackend('https://quiet-test-123.convex.cloud', fetchImpl)
    ).toBe('ok')
    expect(String(fetchImpl.mock.calls[0]?.[0])).toBe(
      'https://quiet-test-123.convex.cloud/version'
    )
  })

  it('reports unreachable on errors and non-2xx answers', async () => {
    expect(
      await checkBackend('https://x.convex.cloud', async () => {
        throw new Error('down')
      })
    ).toBe('unreachable')
    expect(
      await checkBackend(
        'https://x.convex.cloud',
        async () => new Response('', { status: 502 })
      )
    ).toBe('unreachable')
  })
})

describe('buildHealthReport', () => {
  it('reports commit, environment, network, and status', () => {
    expect(
      buildHealthReport({
        env: { VERCEL_GIT_COMMIT_SHA: 'abc123', VERCEL_ENV: 'preview' },
        network: 'TESTNET',
        backend: 'ok',
        now: new Date('2026-01-01T00:00:00Z'),
      })
    ).toEqual({
      status: 'ok',
      commit: 'abc123',
      environment: 'preview',
      network: 'TESTNET',
      backend: 'ok',
      backendDeployment: 'unset',
      tabReady: null,
      needsAttention: null,
      jobsLook: null,
      checkedAt: '2026-01-01T00:00:00.000Z',
    })
  })

  it('carries tabReady without changing the status (#692)', () => {
    const report = (tabReady: boolean | null) =>
      buildHealthReport({
        env: {},
        network: 'TESTNET',
        backend: 'ok',
        tabReady,
      })
    expect(report(false)).toMatchObject({ status: 'ok', tabReady: false })
    expect(report(true)).toMatchObject({ status: 'ok', tabReady: true })
  })

  it('is degraded when the backend is not ok', () => {
    expect(
      buildHealthReport({ env: {}, network: 'TESTNET', backend: 'unreachable' })
        .status
    ).toBe('degraded')
  })
})

describe('checkChainHealth', () => {
  const checkTabReady = async (...args: Parameters<typeof checkChainHealth>) =>
    (await checkChainHealth(...args)).tabReady
  const answer = (body: unknown, ok = true) =>
    vi.fn(async () => ({ ok, json: async () => body }) as Response)

  it('exposes just the booleans and leaves availability alone', async () => {
    for (const value of [true, false, null, undefined, 'true']) {
      const fetch = answer({
        status: 'success',
        value: {
          tabReady: true,
          needsAttention: value,
          parked: 2,
          requestId: 'private',
        },
      })
      const signals = await checkChainHealth('https://x.convex.cloud', fetch)
      const expected = typeof value === 'boolean' ? value : null
      expect(signals).toEqual({
        tabReady: true,
        needsAttention: expected,
        jobsLook: null,
      })
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(
        buildHealthReport({
          env: {},
          network: 'TESTNET',
          backend: 'ok',
          ...signals,
        })
      ).toMatchObject({ status: 'ok', needsAttention: expected })
    }
    const unknown = { tabReady: null, needsAttention: null, jobsLook: null }
    expect(await checkChainHealth(undefined)).toEqual(unknown)
    expect(
      await checkChainHealth(
        'https://x.convex.cloud',
        answer({ status: 'error' })
      )
    ).toEqual(unknown)
  })

  describe('jobsLook', () => {
    const now = Date.UTC(2026, 0, 1, 12)
    afterEach(() => vi.useRealTimers())
    const jobsLook = async (value: Record<string, unknown>) => {
      vi.useFakeTimers({ now })
      const signals = await checkChainHealth(
        'https://x.convex.cloud',
        answer({ status: 'success', value })
      )
      const report = buildHealthReport({
        env: {},
        network: 'TESTNET',
        backend: 'ok',
        ...signals,
      })
      expect(report.status).toBe('ok')
      expect(report.jobsLook).toBe(signals.jobsLook)
      return report.jobsLook
    }

    it('is held against the clock here, not by the backend', async () => {
      expect(await jobsLook({ lookedUntil: now })).toBe(true)
      expect(await jobsLook({ lookedUntil: now + 5_000 })).toBe(true)
      expect(await jobsLook({ lookedUntil: now - LOOK_SILENT_MS })).toBe(true)
      expect(await jobsLook({ lookedUntil: now - LOOK_SILENT_MS - 1 })).toBe(
        false
      )
      // Room for two late marks.
      expect(LOOK_SILENT_MS).toBeGreaterThanOrEqual(3 * LOOK_MARK_MS)
    })

    it('is false before the first look, and unknown from an older backend', async () => {
      expect(await jobsLook({ lookedUntil: null })).toBe(false)
      expect(await jobsLook({ tabReady: true })).toBeNull()
      expect(await jobsLook({ lookedUntil: 'soon' })).toBeNull()
    })
  })

  it('reads tabReady from the public chain config query', async () => {
    const fetchImpl = answer({ status: 'success', value: { tabReady: false } })
    expect(await checkTabReady('https://example.convex.cloud', fetchImpl)).toBe(
      false
    )
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit]
    expect(String(url)).toBe('https://example.convex.cloud/api/query')
    expect(JSON.parse(String(init.body))).toEqual({
      path: 'chain/config:getChainConfig',
      args: { health: true },
      format: 'json',
    })
    expect(
      await checkTabReady(
        'https://example.convex.cloud',
        answer({ status: 'success', value: { tabReady: true } })
      )
    ).toBe(true)
  })

  it('is null when unknown: no URL, an error, a failed answer or no field', async () => {
    expect(await checkTabReady(undefined)).toBeNull()
    expect(
      await checkTabReady('https://x.convex.cloud', answer({}, false))
    ).toBeNull()
    expect(
      await checkTabReady(
        'https://x.convex.cloud',
        answer({ status: 'error', errorMessage: 'boom' })
      )
    ).toBeNull()
    expect(
      await checkTabReady(
        'https://x.convex.cloud',
        answer({ status: 'success', value: {} })
      )
    ).toBeNull()
    expect(
      await checkTabReady(
        'https://x.convex.cloud',
        vi.fn(async () => {
          throw new Error('offline')
        })
      )
    ).toBeNull()
  })
})
