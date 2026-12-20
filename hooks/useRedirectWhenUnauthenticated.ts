'use client'

import { useEffect } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useSignOutFrom } from '@/components/providers/AuthSessionProvider'
import { withFragment } from '@/lib/auth/returnPath'
import { buildLoginHref, getCurrentReturnPath } from '@/lib/auth/safeReturnPath'

export function useRedirectWhenUnauthenticated(
  isLoading: boolean,
  isAuthenticated: boolean
): void {
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const signOutFrom = useSignOutFrom()

  useEffect(() => {
    if (isLoading || isAuthenticated) return
    // The reader is signing out here: the sign-out moves the page itself,
    // with one full load of /signin (components/providers/AuthContext.tsx).
    // A second move from here raced that load, and the browser could stay
    // on this page. No path to return to either (#608).
    if (signOutFrom === pathname) return
    // The fragment too (#839): the reader comes back to the linked section.
    const returnPath = withFragment(
      getCurrentReturnPath(pathname, searchParams),
      window.location.hash
    )
    router.replace(buildLoginHref(returnPath))
  }, [isAuthenticated, isLoading, pathname, router, searchParams, signOutFrom])
}
