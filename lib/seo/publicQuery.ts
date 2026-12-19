import { ConvexHttpClient } from 'convex/browser'
import { ConvexError } from 'convex/values'
import { isPausedDeploymentMessage } from '@/lib/convex/pausedDeployment'
import type {
  FunctionReference,
  FunctionReturnType,
  OptionalRestArgs,
} from 'convex/server'

/** A public read that ran out of time; its request was aborted (#609). */
export class ReadTimeout extends Error {
  constructor(limitMs: number) {
    super(`Public read took longer than ${limitMs} ms`)
    this.name = 'ReadTimeout'
  }
}

/** The backend could not be reached, or answered with a server error. */
export class BackendUnavailable extends Error {
  constructor(detail: string) {
    super(`Backend unavailable: ${detail}`)
    this.name = 'BackendUnavailable'
  }
}

/** Convex's status for a function that threw (convex/browser http_client). */
const FUNCTION_FAILED_STATUS = 560

/**
 * Whether a failed read says the backend is down (#609): a timeout, a
 * network failure, a 5xx, or a paused deployment (which answers 200 with an
 * error body; lib/convex/pausedDeployment.ts). Anything else (a function that
 * threw, a 4xx such as a function this backend does not have yet) means the
 * backend is reachable but answered wrongly: no outage, the page renders and
 * reads for itself.
 */
export function countsAsOutage(error: unknown): boolean {
  return error instanceof ReadTimeout || error instanceof BackendUnavailable
}

/** The perf checks' run id on a server read (#630); see PERF_RUN_TOKEN. */
export const PERF_RUN_HEADER = 'x-quilltip-perf-run'

/**
 * Runs one anonymous public query that gives up after `limitMs`. The request
 * itself is aborted at the limit, so a read that loses the time limit does
 * not keep a connection open (`fetchQuery` from `convex/nextjs` takes no
 * signal; `ConvexHttpClient` takes a custom `fetch`, convex 1.48).
 *
 * Used by the proxy's checks and by the public pages' server reads. The
 * client sends no auth token, so it sees only what any reader can see.
 */
export function publicQuery<Query extends FunctionReference<'query'>>(
  limitMs: number,
  query: Query,
  ...args: OptionalRestArgs<Query>
): Promise<FunctionReturnType<Query>> {
  return publicQueryUntil(undefined, limitMs, query, ...args)
}

/**
 * publicQuery that a caller can also stop early through `stop` (the proxy's
 * route check aborts the read that lost to its retry). A stopped read
 * rejects; only the time limit makes it a ReadTimeout.
 */
export async function publicQueryUntil<
  Query extends FunctionReference<'query'>,
>(
  stop: AbortSignal | undefined,
  limitMs: number,
  query: Query,
  ...args: OptionalRestArgs<Query>
): Promise<FunctionReturnType<Query>> {
  const url = process.env.NEXT_PUBLIC_CONVEX_URL
  if (!url) throw new Error('NEXT_PUBLIC_CONVEX_URL is not set')
  const limit = AbortSignal.timeout(Math.max(1, Math.round(limitMs)))
  const signal = stop ? AbortSignal.any([limit, stop]) : limit
  let status: number | undefined
  const client = new ConvexHttpClient(url, {
    // Local and fixture backends run on 127.0.0.1.
    skipConvexDeploymentUrlCheck: true,
    logger: false,
    fetch: async (input, init) => {
      const headers = new Headers(init?.headers)
      // Set only by the perf checks: lets their fixture backend count this
      // run's reads and no one else's (#630).
      const perfRun = process.env.PERF_RUN_TOKEN
      if (perfRun) headers.set(PERF_RUN_HEADER, perfRun)
      const response = await fetch(input, { ...init, headers, signal })
      status = response.status
      return response
    },
  })
  try {
    return await client.query(query, ...args)
  } catch (error) {
    if (limit.aborted) throw new ReadTimeout(limitMs)
    if (stop?.aborted) throw error
    if (status === undefined) throw new BackendUnavailable('no response')
    if (status >= 500 && status !== FUNCTION_FAILED_STATUS)
      throw new BackendUnavailable(`status ${status}`)
    // A 200 with `status: "error"` reaches here as a plain Error carrying the
    // body's `errorMessage` (convex/browser http_client). A paused deployment
    // says so in that text; the status code alone cannot tell.
    if (
      status === 200 &&
      error instanceof Error &&
      !(error instanceof ConvexError) &&
      isPausedDeploymentMessage(error.message)
    )
      throw new BackendUnavailable('deployment paused')
    throw error
  }
}
