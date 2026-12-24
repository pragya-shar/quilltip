'use client'

import { useSyncExternalStore } from 'react'
import { firstTipState } from '@/shell/firstTipState'
import { savedWords } from '@/shell/savedTipWords'

/** Before a wallet is linked: the reader's saved first tip, which is
 * dropped by it. Nothing while no tip is saved. */
export function SavedTipWarning() {
  const tip = useSyncExternalStore(
    firstTipState.subscribe,
    firstTipState.get,
    firstTipState.get
  )
  return tip.phase === 'saved' ? (
    <p className="account-muted" data-saved-tip="">
      {savedWords.walletDrops(tip.about)}
    </p>
  ) : null
}
