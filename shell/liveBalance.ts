'use client'

import { useSyncExternalStore } from 'react'
import { useConvexAuth } from 'convex/react'
import { figuresOf, paymentsStore } from '@/lib/payments/store'
import type { BalanceReading } from './balance'

/** While a first tip is saved, not sent (shell/firstTip.ts, SAVED_ATTR and
 * its event, kept here as text: no page's first load carries that store). */
const savedNow = () => document.documentElement.hasAttribute('data-tip-saved')
const savedChanges = (listener: () => void) => {
  window.addEventListener('qt:gift-on-way', listener)
  return () => window.removeEventListener('qt:gift-on-way', listener)
}

/** The balance, only while it is held for the user in this session. */
const balanceOf = () => figuresOf(paymentsStore.get()).balance

/**
 * The live balance source. Auth comes from Convex; the amount is the money
 * layer's balance, read from `paymentsStore`: state only, the one payments
 * module a first load may hold, where `useBalance()` would bring the
 * runtime. `ready` and `closing` show the amount, and so does `none` (no
 * balance yet: the money layer's exact zero), so a known zero always reads
 * "$0.00"; no answer yet, or `loading`, is loading; anything else
 * (including no known price, `available: null`) is unavailable, so the item
 * says "Balance". So does a zero while the reader's first tip is saved, not
 * sent: their practice money comes with it.
 */
export function useLiveBalance(): BalanceReading {
  const { isAuthenticated, isLoading } = useConvexAuth()
  const balance = useSyncExternalStore(
    paymentsStore.subscribe,
    balanceOf,
    () => null
  )
  // Payments failed (no code, or no session answer): the item says
  // "Balance", unavailable, not loading for ever.
  const failed = useSyncExternalStore(
    paymentsStore.subscribe,
    () => paymentsStore.get().engine === 'failed',
    () => false
  )
  const saved = useSyncExternalStore(savedChanges, savedNow, () => false)
  const auth = isLoading
    ? 'loading'
    : isAuthenticated
      ? 'signed-in'
      : 'signed-out'
  if (auth !== 'signed-in')
    return { auth, available: null, status: 'unavailable' }
  if (!balance && failed)
    return { auth, available: null, status: 'unavailable' }
  if (!balance || balance.status === 'loading')
    return { auth, available: null, status: 'loading' }
  if (
    (balance.status === 'ready' ||
      balance.status === 'closing' ||
      balance.status === 'none') &&
    balance.available &&
    !(saved && !balance.available.cents)
  )
    return { auth, available: balance.available, status: 'ready' }
  return { auth, available: null, status: 'unavailable' }
}
