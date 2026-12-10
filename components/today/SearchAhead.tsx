'use client'

import { useRouter } from 'next/navigation'
import { useEffect } from 'react'
import type { PrefetchOptions } from 'next/dist/shared/lib/app-router-context.shared-runtime'

/**
 * Loads Search ahead, whole, once Today is up. Search has no loading
 * state, so without it a press on the magnifier waits for a whole server
 * render. Here, not in AppLink: the article and writer pages carry no
 * byte of it.
 */
export function SearchAhead() {
  const router = useRouter()
  useEffect(() => {
    router.prefetch('/search', { kind: 'full' as PrefetchOptions['kind'] })
  }, [router])
  return null
}
