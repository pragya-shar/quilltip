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

/** A test's client, with the following a steady read keeps of its own
 * (lib/convex/useSteadyQuery.ts): here it hears nothing, and the test's own
 * `useQuery` answers. */
export const followable = <Client extends object>(client: Client) =>
  Object.assign(client, {
    watchQuery: () => ({
      onUpdate: () => () => {},
      localQueryResult: () => undefined,
    }),
  })
