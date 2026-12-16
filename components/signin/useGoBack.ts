import { useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { useConvex } from 'convex/react'
import type { GatedConvexClient } from '@/components/providers/AuthSessionProvider'
import { leaveWhenQuiet } from '@/lib/auth/leaveWhenQuiet'
import type { GoBackPlan } from './goBack'

/**
 * Goes back to `destination` once signed in. A page the build names as
 * the shell's is reached inside the app, when this page load holds no
 * account yet or still holds the stored one: the same client holds the
 * session, and no unload happens, so nothing can ask "Leave page?". A page
 * load retired or bound to another account takes a full load
 * (lib/auth/accountMove.ts). Anything else (a legacy page, with its own layout and client, or a path
 * the build does not name) takes a full page load. That load waits until
 * the auth library's refresh of the new token has begun and ended
 * (`leaveWhenQuiet`, which asks the page with a marked `beforeunload`),
 * since the library asks "Leave page?" while it runs. If the refresh has
 * not begun within 600 ms, or not ended within 2 s, the page leaves anyway
 * and the browser may still ask.
 */
export function useGoBack(plan: GoBackPlan) {
  const router = useRouter()
  const convex = useConvex() as GatedConvexClient
  return useCallback(
    (how: 'push' | 'replace') => {
      const leave = () =>
        how === 'replace'
          ? window.location.replace(plan.target)
          : window.location.assign(plan.target)
      if (plan.kind !== 'in-app')
        return void leaveWhenQuiet(
          leave,
          plan.limitMs,
          window,
          plan.awaitGuardMs
        )
      if (!convex.bound) return router[how](plan.target)
      // This page load already holds an account: it goes on inside the app
      // only as that account. A sign-in as another one retires the page
      // (lib/auth/accountMove.ts), and a full load starts afresh as it.
      void import('@/lib/auth/accountMove').then(({ storedAccount }) =>
        !convex.retired && storedAccount(convex) === convex.bound
          ? router[how](plan.target)
          : leave()
      )
    },
    [router, plan, convex]
  )
}
