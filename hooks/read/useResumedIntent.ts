'use client'

import { useVisibleAuth } from '@/lib/auth/privateView'
import { useEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import {
  clearIntent,
  takeIntentWithOrigin,
  type SignInIntent,
} from '@/components/read/signInIntent'
import { clearReturnTop } from '@/components/read/returnLine'
import { useBoundAccount } from '@/hooks/auth/useBoundAccount'

/**
 * `useResumedIntent`, returning the verified `account` the intent was marked
 * for (to pass as `forAccount` to automatic writes). Waits until the page is
 * bound to an account; never reads `localStorage`.
 */
export function useResumedIntentWithAccount<K extends SignInIntent['kind']>(
  kind: K,
  at?: string
): { intent: Extract<SignInIntent, { kind: K }>; account: string } | null {
  const { isAuthenticated, isLoading } = useVisibleAuth()
  const bound = useBoundAccount()
  const pathname = usePathname()
  const [taken, setTaken] = useState<{
    intent: Extract<SignInIntent, { kind: K }>
    account: string
  } | null>(null)
  useEffect(() => {
    if (isLoading || !isAuthenticated || !bound) return
    // The address the person is on, which the intent was saved with: a
    // rename in place (shell/address.ts) keeps Next's internal history
    // state, so the router's path does not follow it. The router's path
    // only says when to look again.
    const found = takeIntentWithOrigin(
      kind,
      at ?? window.location.pathname,
      bound
    )
    if (found) setTaken({ intent: found.intent, account: found.account })
  }, [isAuthenticated, isLoading, bound, kind, pathname, at])
  // Signed out in another tab: this tab learns it here. What it kept for a
  // return (a line, an amount, the line's place) is not for the next
  // person, so it goes. An intent kept while signed out from the start is
  // the sign-in it waits for, and stays.
  const wasSignedIn = useRef(false)
  useEffect(() => {
    if (isLoading) return
    if (isAuthenticated) {
      wasSignedIn.current = true
      return
    }
    if (!wasSignedIn.current) return
    wasSignedIn.current = false
    clearIntent()
    clearReturnTop()
  }, [isAuthenticated, isLoading])
  if (!taken || taken.account !== bound) return null
  return taken
}

/**
 * MIRROR of the sign-in package's `useResumedIntent` (hooks/auth on
 * `feat/sign-in-sheet` at 4d7c97ed) until that branch is in this base: the
 * intent of this kind, once, after sign-in, on its own page (matched without
 * the query). The surface restores its own state from it and sends nothing.
 * The package's hook reads its auth phase; this base has Convex auth only.
 */
export function useResumedIntent<K extends SignInIntent['kind']>(
  kind: K,
  /** The page the surface saves its intents for, when the address may be
   * another one: an article opened at a shared line's address (/p/<code>)
   * saves them for the article's own. Default: the address. */
  at?: string
): Extract<SignInIntent, { kind: K }> | null {
  return useResumedIntentWithAccount(kind, at)?.intent ?? null
}
