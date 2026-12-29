import type { convexTest } from 'convex-test'
import { getFunctionName } from 'convex/server'

/**
 * The calls that start something for the reader who pressed. Each names the
 * account it is for (`forAccount`), and the server refuses one with no name
 * or another reader's (`convex/lib/forAccount.ts`).
 */
export const NAMED_CALLS: ReadonlySet<string> = new Set([
  'practice:grantFirst',
  'practice:grantDaily',
  'practice:grantKey',
  'practiceStore:markFirstAsk',
  'practiceStore:renewalChallenge',
  'firstTips:hold',
  'savedTips:save',
])

type Backend = ReturnType<typeof convexTest>

/**
 * A signed-in page: its calls name its own account, as the site's do. A test
 * that gives `forAccount` itself (also `undefined`) sends exactly that.
 */
export function pageOf<T extends Backend>(
  t: T,
  subject: string
): ReturnType<T['withIdentity']> {
  const as = t.withIdentity({ subject })
  const forAccount = subject.split('|')[0]
  const named =
    (send: (fn: never, args: never) => Promise<unknown>) =>
    (fn: never, args: Record<string, unknown> = {}) =>
      send(
        fn,
        (NAMED_CALLS.has(getFunctionName(fn)) && !('forAccount' in args)
          ? { ...args, forAccount }
          : args) as never
      )
  return {
    ...as,
    action: named(as.action as never),
    mutation: named(as.mutation as never),
  } as ReturnType<T['withIdentity']>
}
