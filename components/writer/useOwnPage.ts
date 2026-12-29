'use client'

import { useContext } from 'react'
import type { Id } from '@/convex/_generated/dataModel'
import { VisiblePair } from '@/lib/auth/privateView'
import { useBalanceReading } from '@/shell/balance'

/**
 * Whether the reader is this writer: true, false, or undefined while it is
 * not known. The page's own session token says who reads (lib/auth), so
 * nothing is asked and no answer can be late or refused: another account is
 * false also while the connection is slow. The writer's own page is true only
 * once the sign-in stands; before that there is neither a tip nor an edit.
 */
export function useOwnPage(userId: Id<'users'>): boolean | undefined {
  const { auth } = useBalanceReading()
  const reader = useContext(VisiblePair)?.split('|')[0]
  if (auth === 'signed-out') return false
  if (reader)
    return reader !== userId ? false : auth === 'signed-in' || undefined
  // No token: a first look at the page. Signed in with one that names
  // nobody: not known.
  return auth === 'loading' ? false : undefined
}
