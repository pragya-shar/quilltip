'use client'

import { useEffect, useState } from 'react'
import { useConvex } from 'convex/react'
import type { ClaimServices } from '@/lib/pocket/claim'
import { usePocketSource } from '@/lib/pocket/source'

type Loaded =
  | { status: 'loading' }
  | { status: 'ready'; services: ClaimServices }
  | { status: 'failed' }

/**
 * The services of the writer's wallet withdrawal: a fixture's own (an
 * emulated wallet and chain, from its Pocket source), or the live ones,
 * loaded with the sheet so the Stellar client and the wallet kit never
 * reach a first load.
 */
export function useClaimServices(): Loaded {
  const provided = usePocketSource().claimServices ?? null
  const convex = useConvex()
  const [live, setLive] = useState<Loaded>({ status: 'loading' })
  useEffect(() => {
    if (provided) return
    // No backend client (a page rendered without one): nothing to load.
    if (!convex) {
      setLive({ status: 'failed' })
      return
    }
    let alive = true
    import('@/lib/pocket/live/claim')
      .then((m) => {
        if (alive)
          setLive({
            status: 'ready',
            services: m.createLiveClaimServices(convex),
          })
      })
      .catch(() => alive && setLive({ status: 'failed' }))
    return () => {
      alive = false
    }
  }, [provided, convex])
  return provided ? { status: 'ready', services: provided } : live
}
