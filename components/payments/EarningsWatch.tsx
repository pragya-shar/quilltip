'use client'

import { useVisibleAuth } from '@/lib/auth/privateView'
import { useEffect, useMemo } from 'react'
import { api } from '@/convex/_generated/api'
import { useSteadyQuery } from '@/lib/convex/useSteadyQuery'
import { paymentsStore } from '@/lib/payments/store'
import { earningsViewOf } from '@/lib/payments/views'
import { useAsOf } from './useAsOf'

/** The writer's earnings, while a screen shows them: one read, which the
 * server answers again whenever a tip, a settlement or a withdrawal changes
 * them. It needs no list of tips beside it. */
export function EarningsWatch({
  now,
  online,
  live,
}: {
  now: number
  online: boolean
  /** The engine's binding holds: written only then, and again when it
   * holds again. */
  live: boolean
}) {
  const { isAuthenticated, isLoading } = useVisibleAuth()
  const earnings = useSteadyQuery(
    api.earnings.mine,
    isAuthenticated ? {} : 'skip',
    { lasting: 'throw' }
  )
  const asOf = useAsOf(online && earnings !== undefined, now)
  const view = useMemo(
    () =>
      earningsViewOf({
        signedIn: isLoading || isAuthenticated,
        earnings: isLoading ? undefined : earnings,
        now,
        asOf,
      }),
    [isLoading, isAuthenticated, earnings, now, asOf]
  )
  useEffect(() => {
    if (live) paymentsStore.set({ earnings: view })
  }, [view, live])
  return null
}
