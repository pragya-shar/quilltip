/**
 * The read that never throws (convex's `useQuery_experimental`), answered
 * from a test's own `useQuery`: what that gives is the read's success, and
 * nothing is `otherwise` (still pending, unless the test says an error).
 */
type Read = { query: never; args: unknown }

export const answeredBy =
  (
    useQuery: (query: never, args: unknown) => unknown,
    otherwise: { status: string; error?: Error } = { status: 'pending' }
  ) =>
  ({ query, args }: Read) => {
    const data = args === 'skip' ? undefined : useQuery(query, args)
    return data === undefined ? otherwise : { status: 'success', data }
  }
