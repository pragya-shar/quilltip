'use client'

import { useSyncExternalStore } from 'react'
import { useConvexAuth } from 'convex/react'
import { figuresShown, paymentsStore } from '@/lib/payments/store'
import type { BalanceReading } from './balance'
import { firstTipState, firstTipUnderWay } from './firstTipState'

const noFirstTip = () => false
const noSubscribe = () => () => {}
// Only a build with the first-tip path on holds figures for it, so a build
// with it off carries none of it.
const FIRST_TIP = process.env.NEXT_PUBLIC_FIRST_TIP === 'passkey'

/** The balance, only while it is held for the user in this session. */
const balanceOf = () => {
  const s = paymentsStore.get()
  return figuresShown(s) ? s.balance : null
}

/**
 * The live balance source. Auth comes from Convex; the amount is the money
 * layer's balance, read from `paymentsStore`: state only, the one payments
 * module a first load may hold, where `useBalance()` would bring the
 * runtime. `ready` and `closing` show the amount; no answer yet, or
 * `loading`, is loading; anything else (including no known price,
 * `available: null`) is unavailable, so the item says "Balance".
 */
export function useLiveBalance(): BalanceReading {
  const { isAuthenticated, isLoading } = useConvexAuth()
  const balance = useSyncExternalStore(
    paymentsStore.subscribe,
    balanceOf,
    () => null
  )
  // A newcomer's first tip is on its way: its account and practice money
  // arrive before the tip is accepted, and no figure moves before that.
  // The store ends the hold on acceptance, a refusal, a drop, sign-out
  // and its own time limits (shell/firstTip.ts). Only the state module is
  // in a first load (shell/firstTipState.ts).
  const holding = useSyncExternalStore(
    FIRST_TIP ? firstTipState.subscribe : noSubscribe,
    FIRST_TIP ? firstTipUnderWay : noFirstTip,
    noFirstTip
  )
  // Payments failed (no code, or no session answer): the item says
  // "Balance", unavailable, not loading for ever.
  const failed = useSyncExternalStore(
    paymentsStore.subscribe,
    () => paymentsStore.get().engine === 'failed',
    () => false
  )
  const auth = isLoading
    ? 'loading'
    : isAuthenticated
      ? 'signed-in'
      : 'signed-out'
  if (auth !== 'signed-in')
    return { auth, available: null, status: 'unavailable' }
  if (holding) return { auth, available: null, status: 'loading' }
  if (!balance && failed)
    return { auth, available: null, status: 'unavailable' }
  if (!balance || balance.status === 'loading')
    return { auth, available: null, status: 'loading' }
  if (
    (balance.status === 'ready' || balance.status === 'closing') &&
    balance.available
  )
    return { auth, available: balance.available, status: 'ready' }
  return { auth, available: null, status: 'unavailable' }
}
