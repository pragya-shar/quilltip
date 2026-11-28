'use client'

import { useEffect, useState } from 'react'
import { useQuery } from 'convex/react'
import { api } from '@/convex/_generated/api'

/**
 * The amount a reader's tip button opens at, in cents, from the same
 * source and rule as the button itself (`balance.publicTipTerms`, then
 * `publicChoices` and `defaultChoice` in lib/payments/views), so the desk's
 * words and the button cannot drift. Null where tips are not offered;
 * undefined until known. The rule loads after first paint.
 */
export function useOpeningTip(): number | null | undefined {
  const terms = useQuery(api.balance.publicTipTerms)
  const [cents, setCents] = useState<number | null | undefined>(undefined)
  useEffect(() => {
    if (terms === undefined) return
    let live = true
    void import('@/lib/payments/views').then(
      ({ defaultChoice, publicChoices }) => {
        if (live) setCents(defaultChoice(publicChoices(terms ?? undefined)))
      }
    )
    return () => {
      live = false
    }
  }, [terms])
  return cents
}
