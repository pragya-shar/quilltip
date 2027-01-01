'use client'

import { useEffect, useState } from 'react'
import { Skeleton } from '@/system/components/Skeleton'

/** A check that is over by then never flashes words. */
export const CHECKED_WORDS_DELAY_MS = 1_000

/**
 * What an account's sheet shows while its body is away: nothing of the
 * account, and after a second, why. That is the sign-in, for as long as the
 * page asks again whether it still stands (`checking`). After that the body's
 * own reads are still on their way (./useKeptAnswer). What it says changes a
 * second after its reason, so a short wait for them changes no words.
 */
export function CheckedBody({ checking }: { checking: boolean }) {
  const [says, setSays] = useState<string | null>(null)
  useEffect(() => {
    const timer = setTimeout(
      () => setSays(checking ? 'Checking your sign-in.' : 'Loading.'),
      CHECKED_WORDS_DELAY_MS
    )
    return () => clearTimeout(timer)
  }, [checking])
  return (
    <div className="qt-sheet-loading" data-sheet-checked="">
      <p role="status">{says}</p>
      <Skeleton width="70%" />
      <Skeleton width="45%" />
      <Skeleton shape="block" height="3.5rem" />
    </div>
  )
}
