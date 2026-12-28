import { backendDeployment } from '../deploy/previewBackend'

/**
 * How long the backend may go without a look at all of its timed jobs. The
 * look runs each minute and is marked about every five
 * (convex/lib/lookMark.ts), so this is three marks late.
 */
export const LOOK_SILENT_MS = 20 * 60_000

export type BackendStatus = 'ok' | 'unreachable' | 'unconfigured'

export type HealthReport = {
  status: 'ok' | 'degraded'
  commit: string
  environment: string
  network: string
  backend: BackendStatus
  backendDeployment: string
  /**
   * Tab tips can be offered (Stellar testnet). False while payments v2 keys
   * or settlement are not ready, including when tab tips are not set up at
   * all; null when unknown. It does not change `status`.
   */
  tabReady: boolean | null
  needsAttention: boolean | null
  /**
   * The backend looks each minute which timed jobs have work. False when the
   * look stopped, or cannot ask one of the jobs, for `LOOK_SILENT_MS`, and
   * before the first look; null when unknown, also from a backend that does
   * not say. It does not change `status`.
   */
  jobsLook: boolean | null
  checkedAt: string
}

type EnvLike = Record<string, string | undefined>

/** Build commit from Vercel or CI metadata; `unknown` for local builds. */
export function resolveBuildCommit(env: EnvLike): string {
  const commit =
    env.VERCEL_GIT_COMMIT_SHA ||
    env.NEXT_PUBLIC_BUILD_COMMIT ||
    env.GITHUB_SHA ||
    ''
  return commit.trim() || 'unknown'
}

export function resolveDeploymentEnvironment(env: EnvLike): string {
  return env.VERCEL_ENV || env.NODE_ENV || 'unknown'
}

/**
 * Check that the Convex backend answers. Convex serves `/version` without
 * auth; any non-2xx answer, network error, or timeout counts as unreachable.
 */
export async function checkBackend(
  convexUrl: string | undefined,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 2_000
): Promise<BackendStatus> {
  if (!convexUrl) return 'unconfigured'
  try {
    const response = await fetchImpl(new URL('/version', convexUrl), {
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    })
    return response.ok ? 'ok' : 'unreachable'
  } catch {
    return 'unreachable'
  }
}

/**
 * The backend answers with a time and no more: its answer is kept until the
 * mark changes, so only a clock outside it sees that the marks stopped.
 */
function looksNow(lookedUntil: unknown, now: number): boolean | null {
  if (lookedUntil === null) return false
  return typeof lookedUntil === 'number'
    ? now - lookedUntil <= LOOK_SILENT_MS
    : null
}

// Fetch all signals once. Missing or unreadable fields stay unknown.
export async function checkChainHealth(
  convexUrl: string | undefined,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 2_000
) {
  const unknown = { tabReady: null, needsAttention: null, jobsLook: null }
  if (!convexUrl) return unknown
  try {
    const response = await fetchImpl(new URL('/api/query', convexUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path: 'chain/config:getChainConfig',
        args: { health: true },
        format: 'json',
      }),
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) return unknown
    const body = (await response.json()) as {
      status?: string
      value?: {
        tabReady?: unknown
        needsAttention?: unknown
        lookedUntil?: unknown
      }
    }
    if (body.status !== 'success') return unknown
    const signal = (value: unknown) =>
      typeof value === 'boolean' ? value : null
    return {
      tabReady: signal(body.value?.tabReady),
      needsAttention: signal(body.value?.needsAttention),
      jobsLook: looksNow(body.value?.lookedUntil, Date.now()),
    }
  } catch {
    return unknown
  }
}

export function buildHealthReport(input: {
  env: EnvLike
  network: string
  backend: BackendStatus
  convexUrl?: string
  needsAttention?: boolean | null
  tabReady?: boolean | null
  jobsLook?: boolean | null
  now?: Date
}): HealthReport {
  return {
    status: input.backend === 'ok' ? 'ok' : 'degraded',
    commit: resolveBuildCommit(input.env),
    environment: resolveDeploymentEnvironment(input.env),
    network: input.network,
    backend: input.backend,
    backendDeployment: backendDeployment(input.convexUrl),
    tabReady: input.tabReady ?? null,
    needsAttention: input.needsAttention ?? null,
    jobsLook: input.jobsLook ?? null,
    checkedAt: (input.now ?? new Date()).toISOString(),
  }
}
