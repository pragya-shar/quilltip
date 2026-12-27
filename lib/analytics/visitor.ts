import type { ConvexReactClient } from 'convex/react'
import { api } from '@/lib/convex/api'
import { tokenAccount } from '@/lib/auth/tokenSubject'
import { AUTH_TOKEN_PREFIX } from '@/shell/prePaint'
import { refuseTestBrowser } from './consent'

/** Longest wait for the account's answer; later is a refusal for this load. */
export const VISITOR_LIMIT_MS = 5_000

/**
 * The account whose session this browser stores right now, or null. Used only
 * here in the browser, to tell one account from the next: it is never kept
 * with the choice and never sent.
 */
export function storedAccount(
  convex: Pick<ConvexReactClient, 'url'>
): string | null {
  try {
    const space = convex.url.replace(/[^a-zA-Z0-9]/g, '')
    return tokenAccount(
      window.localStorage.getItem(`${AUTH_TOKEN_PREFIX}_${space}`)
    )
  } catch {
    return null
  }
}

/** One answer per account and page load. */
const answers = new Map<string, Promise<boolean>>()

/**
 * Whether `account` is a reader, not one of our test accounts: one read of
 * the account's own row per page load, no subscription, and nothing of it
 * goes to analytics. No answer in time, a failed read, no row or the row of
 * another account is "no" for this page load only. A test account refuses
 * this browser for good, however late the answer comes.
 */
export function isReaderAccount(
  convex: Pick<ConvexReactClient, 'query'>,
  account: string
): Promise<boolean> {
  const known = answers.get(account)
  if (known) return known
  const answer = Promise.race([
    convex.query(api.users.getCurrentUser, {}).then(
      (user) => {
        if (user?.isTestAccount) refuseTestBrowser()
        return user?._id === account && !user.isTestAccount
      },
      () => false
    ),
    new Promise<boolean>((done) =>
      setTimeout(() => done(false), VISITOR_LIMIT_MS)
    ),
  ])
  answers.set(account, answer)
  return answer
}
