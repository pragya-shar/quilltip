/**
 * A Convex mutation over plain HTTP with no session, for the first tip's
 * two passkey calls that go to Convex before any session exists: the
 * sign-in challenge (`api.passkeys.beginSignIn`) and a lost passkey's
 * outcome (`api.passkeys.lostPasskeyOutcome`). The registration challenge
 * does not come here: it goes through the site's own route,
 * `/api/passkey/registration` (`lib/passkey/flow.ts`).
 *
 * It sends what `ConvexHttpClient.mutation` sends and reads its answer the
 * same way (`convex/browser`, `http_client.js`), with no import of
 * `convex/browser`: importing that client from this lazily loaded code
 * changes how the Convex code every page loads first is packed, about
 * 0.2 KB on every route.
 *
 * Plain HTTP, not the page's Convex client: that client counts a request in
 * flight as unsaved, so leaving the page would ask "Leave page?"
 * (`lib/passkey/flow.ts`). Arguments and answers go as plain JSON, with no
 * Convex encoding: that holds for strings, booleans, finite numbers,
 * arrays and plain objects (every call here sends only those), never for a
 * bigint or bytes.
 */

/** Where a Convex function reference keeps its name ("module:function"). */
const FUNCTION_NAME = Symbol.for('functionName')

/** The status Convex answers with when the function itself failed. */
const FUNCTION_FAILED = 560

export function passkeyMutation(
  deploymentUrl: string,
  fn: unknown,
  args: Record<string, string>,
  fetchImpl: typeof fetch = fetch
): Promise<unknown> {
  return convexHttp(deploymentUrl, 'mutation', fn, args, null, fetchImpl)
}

/**
 * A Convex function over plain HTTP. `token`: the signed-in session's
 * token as Convex Auth gives it (`useAuthToken`), sent as the bearer, as
 * `ConvexHttpClient.setAuth` sends it; null sends none. The first gift uses
 * the same response format through the site's own route (firstGrant).
 */
export async function convexHttp(
  deploymentUrl: string,
  kind: 'query' | 'mutation' | 'action',
  fn: unknown,
  args: Record<string, unknown>,
  token: string | null,
  fetchImpl: typeof fetch = fetch,
  /** With `timeoutMs`, the request is given up after that long (as no
   * answer: it throws). */
  options: { timeoutMs?: number } = {}
): Promise<unknown> {
  const path = (fn as Record<symbol, unknown> | null)?.[FUNCTION_NAME]
  if (typeof path !== 'string') throw new Error('Not a Convex function.')
  return post(
    `${deploymentUrl}/api/${kind}`,
    { path, format: 'convex_encoded_json', args: [args] },
    token,
    fetchImpl,
    limit(options.timeoutMs)
  )
}

const limit = (ms?: number) =>
  ms !== undefined && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(ms)
    : undefined

/** Send only this run's bearer and the original grant fields, never cookies
 * or a connection identifier. The server supplies the caller proof. */
export function firstGrant(args: Record<string, unknown>, token: string) {
  return post('/api/practice/first', args, token, fetch)
}

/** A first tip to be saved (`savedTips.save`), by the site's own route for
 * the same reason: the server supplies the caller proof. */
export function firstSave(
  args: Record<string, unknown>,
  token: string,
  timeoutMs: number
) {
  return post('/api/practice/save', args, token, fetch, limit(timeoutMs))
}

async function post(
  url: string,
  body: Record<string, unknown>,
  token: string | null,
  fetchImpl: typeof fetch,
  signal?: AbortSignal
) {
  const response = await fetchImpl(url, {
    credentials: 'omit',
    method: 'POST',
    ...(signal ? { signal } : {}),
    // A redirect is never followed: the token goes to this address only.
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  })
  if (!response.ok && response.status !== FUNCTION_FAILED)
    // The status is kept: 401 and 403 are the token refused.
    throw Object.assign(new Error(await response.text()), {
      status: response.status,
    })
  const answer = (await response.json()) as {
    status?: string
    value?: unknown
    errorMessage?: string
    errorData?: unknown
  }
  if (answer.status === 'success') return answer.value
  if (answer.status === 'error') {
    // As the client does: a refusal carries its data (its code) on the
    // error, which the flow and the services read.
    if (answer.errorData !== undefined)
      throw Object.assign(new Error(answer.errorMessage ?? 'Refused.'), {
        name: 'ConvexError',
        data: answer.errorData,
      })
    // The function failed with no refusal of its own (an error, or its
    // arguments refused): marked, so a caller can tell it from no answer.
    throw Object.assign(new Error(answer.errorMessage ?? 'Server error.'), {
      functionFailed: true,
    })
  }
  throw new Error('Invalid response.')
}
