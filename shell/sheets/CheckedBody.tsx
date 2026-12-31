'use client'

import { useEffect, useState } from 'react'
import { Skeleton } from '@/system/components/Skeleton'

/** A check that is over by then never flashes words. */
export const CHECKED_WORDS_DELAY_MS = 1_000

/**
 * What an account's sheet shows while the page asks again whether the sign-in
 * still stands: nothing of the account, and after a second, why.
 */
export function CheckedBody() {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), CHECKED_WORDS_DELAY_MS)
    return () => clearTimeout(timer)
  }, [])
  return (
    <div className="qt-sheet-loading" data-sheet-checked="">
      <p role="status">{slow ? 'Checking your sign-in.' : null}</p>
      <Skeleton width="70%" />
      <Skeleton width="45%" />
      <Skeleton shape="block" height="3.5rem" />
    </div>
  )
}
