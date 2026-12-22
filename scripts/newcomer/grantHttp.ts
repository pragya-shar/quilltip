/**
 * The first tip's grant goes over plain HTTP with the reader's session
 * token (components/newcomer/live/services.ts). For tests of the live
 * services: a token that names a reader, and a `fetch` that answers the
 * grant's request with a stand-in Convex action, as the deployment would.
 */

/** A session token as Convex Auth makes it: `sub` is "user|session". */
export function readerToken(user: string, session = 's1'): string {
  const payload = Buffer.from(
    JSON.stringify({ sub: `${user}|${session}` })
  ).toString('base64url')
  return `x.${payload}.y`
}

/** A `fetch` that hands the grant's request to `action` (the stand-in's
 * Convex action), and answers as the deployment does: success, a coded
 * refusal (560 with its data), or no answer (the request fails). */
export function grantOverHttp(
  action: () => ((path: string, args: unknown) => Promise<unknown>) | null,
  /** The stand-in's queries over HTTP (`/api/query`). With none, a query
   * over HTTP gets no answer, and the page's client reads it instead. */
  query?: () => ((path: string, args: unknown) => Promise<unknown>) | null
) {
  return async (url: string, init: RequestInit): Promise<Response> => {
    const body = JSON.parse(init.body as string) as {
      path: string
      args: unknown[]
    }
    const run = String(url).endsWith('/api/query')
      ? (query?.() ?? null)
      : action()
    if (!run) throw new Error('No deployment here.')
    try {
      const value =
        url === '/api/practice/first'
          ? await run('practice:grantFirst', body)
          : await run(body.path, body.args[0])
      return new Response(
        JSON.stringify({ status: 'success', value: value ?? null }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    } catch (error) {
      const data = (error as { data?: unknown }).data
      // A failure with no code of its own (`functionFailed`): the
      // deployment's answer, with no data. Any other error is no answer.
      const failed =
        (error as { functionFailed?: unknown }).functionFailed === true
      if (data === undefined && !failed) throw error
      return new Response(
        JSON.stringify({
          status: 'error',
          errorMessage: (error as Error).message,
          ...(data === undefined ? {} : { errorData: data }),
        }),
        { status: 560, headers: { 'Content-Type': 'application/json' } }
      )
    }
  }
}
