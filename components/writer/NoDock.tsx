'use client'

import { useEffect, useState } from 'react'
import type { Id } from '@/convex/_generated/dataModel'
import type { KeptOffer, Offer } from './KeptOffer'
import { anyPressed } from './pressedTip'

/**
 * In the dock's place on a page with no article to tip: an offer that a
 * sign-in left for one is let go, and that is said.
 */
export function NoDock({ userId }: { userId: Id<'users'> }) {
  const [Kept, setKept] = useState<typeof KeptOffer>()
  const [offer, setOffer] = useState<Offer | null>(null)
  useEffect(() => {
    if (!anyPressed()) return
    import('./dockCode').then(
      (code) => setKept(() => code.KeptOffer),
      () => {}
    )
  }, [])
  return (
    <>
      {Kept ? (
        <Kept userId={userId} articleId={null} onOffer={setOffer} />
      ) : null}
      {offer?.gone}
    </>
  )
}
