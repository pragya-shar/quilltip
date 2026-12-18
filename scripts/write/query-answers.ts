import { expect } from 'vitest'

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

/** One client per test, as each page has its own: a read one test left
 * kept is not another test's. */
const clients = new Map<string | undefined, object>()
const clientOfThisTest = () => {
  const test = expect.getState().currentTestName
  let client = clients.get(test)
  if (!client) clients.set(test, (client = followable({})))
  return client
}

/**
 * A stand-in for convex/react with the two hooks useSteadyQuery reads
 * through (lib/convex/useSteadyQuery.ts), over the stand-in's own `useQuery`:
 * what that throws is the read's error.
 */
export function withSteadyReads<
  Hooks extends { useQuery: (query: never, args: never) => unknown },
>(hooks: Hooks) {
  return {
    useConvex: clientOfThisTest,
    useQuery_experimental: (read: Read) => {
      try {
        return answeredBy(hooks.useQuery as never)(read)
      } catch (error) {
        return { status: 'error', error }
      }
    },
    ...hooks,
  }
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
