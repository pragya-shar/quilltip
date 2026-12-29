'use client'

import { useContext } from 'react'
import { useConvex } from 'convex/react'
import type { GatedConvexClient } from '@/components/providers/AuthSessionProvider'
import { VisiblePair } from '@/lib/auth/privateView'

/**
 * The account id (`<userId>`) this page load is bound to, or null while
 * unbound, retired, or when client and visible session disagree. Never reads
 * `localStorage`.
 */
export function useBoundAccount(): string | null {
  const convex = useConvex() as Partial<GatedConvexClient> | null
  const pair = useContext(VisiblePair)
  const fromPair =
    typeof pair === 'string' && pair.includes('|')
      ? pair.split('|')[0] || null
      : null
  if (convex?.retired) return null
  if (convex && 'keepsToken' in convex) {
    const bound = convex.bound ?? null
    if (!bound) return null
    if (fromPair && fromPair !== bound) return null
    return bound
  }
  // Stand-ins without GatedConvexClient: explicit bound id on client or
  // VisiblePair context (still never localStorage).
  if (typeof convex?.bound === 'string' && convex.bound.length > 0) {
    if (fromPair && fromPair !== convex.bound) return null
    return convex.bound
  }
  return fromPair
}
