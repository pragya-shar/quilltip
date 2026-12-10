'use client'

import { useRouter } from 'next/navigation'
import { useEffect } from 'react'
import type { PrefetchOptions } from 'next/dist/shared/lib/app-router-context.shared-runtime'

/**
 * Loads Search ahead, whole, once Today is up. Search has no loading
 * state, so without it a press on the magnifier waits for a whole server
 * render. Here, not in AppLink: the article and writer pages carry no
 * byte of it. A connection that asked for less data, or a 2g one, loads
 * nothing ahead (as shell/ArticleRouteWarmup.tsx).
 */
export function SearchAhead() {
  const router = useRouter()
  useEffect(() => {
    const connection = (
      navigator as Navigator & {
        connection?: { saveData?: boolean; effectiveType?: string }
      }
    ).connection
    if (
      connection?.saveData === true ||
      connection?.effectiveType === '2g' ||
      connection?.effectiveType === 'slow-2g'
    )
      return
    router.prefetch('/search', { kind: 'full' as PrefetchOptions['kind'] })
  }, [router])
  return null
}
