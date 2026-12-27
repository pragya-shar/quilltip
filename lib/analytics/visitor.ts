import type { ConvexReactClient } from 'convex/react'
import { api } from '@/lib/convex/api'
import { refuseTestBrowser } from './consent'

/** Longest wait for the account's answer; later is a refusal for this load. */
export const VISITOR_LIMIT_MS = 5_000

// One page load holds one account (lib/auth/accountMove.ts), so one read.
let answer: Promise<boolean> | null = null

/**
 * Whether the signed-in account is a reader, not one of our test accounts:
 * one read of the account's own row per page load, no subscription, and
 * nothing of it goes to analytics. No answer in time, a failed read or no row
 * is "no" for this page load only. A test account refuses this browser for
 * good, however late the answer comes.
 */
export function isReaderAccount(
  convex: Pick<ConvexReactClient, 'query'>
): Promise<boolean> {
  answer ??= Promise.race([
    convex.query(api.users.getCurrentUser, {}).then(
      (user) => {
        if (user?.isTestAccount) refuseTestBrowser()
        return !!user && !user.isTestAccount
      },
      () => false
    ),
    new Promise<boolean>((done) =>
      setTimeout(() => done(false), VISITOR_LIMIT_MS)
    ),
  ])
  return answer
}
