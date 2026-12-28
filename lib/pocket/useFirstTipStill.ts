'use client'

import { useSyncExternalStore } from 'react'
import {
  firstTipSaved,
  firstTipState,
  firstTipUnderWay,
} from '@/shell/firstTipState'
import type { BalanceView } from './types'

/** The line for this reader, above `ADD_MONEY_LATER`. */
export const FIRST_TIP_STILL =
  'You can still send your first tip. Open an article and tap a sentence. Quilltip gives you practice money for it.'

/** Names shared with shell/firstTip.ts (GIFT_ON_WAY_*), kept here as text:
 * the balance needs none of that store's code. */
export const ON_WAY_ATTR = 'data-gift-on-way'
export const ON_WAY_EVENT = 'qt:gift-on-way'

const onWay = () => document.documentElement.hasAttribute(ON_WAY_ATTR)
const onWayChanges = (listener: () => void) => {
  window.addEventListener(ON_WAY_EVENT, listener)
  return () => window.removeEventListener(ON_WAY_EVENT, listener)
}
/** A first tip of this browser is being sent, or kept for later. */
const hasFirstTip = () => firstTipUnderWay() || firstTipSaved()

/**
 * Whether this reader can still send their first tip: the server says their
 * account never had its first gift and would get one now (`practice.first`).
 * As the bar of an article has it, never beside a first tip that is on its way
 * or saved, nor over practice money that may still arrive.
 */
export function useFirstTipStill(
  balance: Pick<BalanceView, 'practice'>
): boolean {
  const taken = useSyncExternalStore(
    firstTipState.subscribe,
    hasFirstTip,
    () => false
  )
  const arriving = useSyncExternalStore(onWayChanges, onWay, () => false)
  return (
    firstTipState.enabled() && !!balance.practice?.first && !taken && !arriving
  )
}
