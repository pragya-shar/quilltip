'use client'

import { useQuery } from 'convex/react'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { useBalanceReading } from '@/shell/balance'

/**
 * Whether the signed-in reader is this writer: true, false, or undefined
 * while it is read. Signed out it is false at once, with no read.
 */
export function useOwnPage(userId: Id<'users'>): boolean | undefined {
  const signedIn = useBalanceReading().auth === 'signed-in'
  const own = useQuery(api.writerPage.isOwn, signedIn ? { userId } : 'skip')
  return signedIn ? own : false
}
