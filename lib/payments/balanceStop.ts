/**
 * Why no tip can go out from this balance now, whatever it is for; null when
 * one can. For the tip buttons, which look at their article first
 * (`unavailableOf` in components/payments/PaymentsEngine.tsx), and for Send on
 * a tip that waits in Balance.
 */
import type { BalanceView, UnavailableReason } from './types'

export function balanceStop(balance: BalanceView): UnavailableReason | null {
  if (balance.status === 'signed-out') return 'signed-out'
  // Before what the reader could add or set up here: the server refuses new
  // practice money too while the account's tips are stopped, and a removal
  // stops this phone's own key.
  if (balance.backupClosed) return 'passkey-change'
  if (balance.status === 'none') return 'no-balance'
  if (balance.status === 'closing') return 'closing'
  // Off, not ready, or the Tab state too old to accept a tip: paused, said
  // before a press (the server would refuse with TAB_NOT_READY).
  if (!balance.settlement.enabled || balance.settlement.accepting === false)
    return 'settlement-off'
  if (balance.pricePausedUntil) return 'price-paused'
  if (balance.device === 'checking') return 'device-checking'
  if (!balance.deviceReady) return 'device'
  return null
}
