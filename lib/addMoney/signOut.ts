/**
 * Signing out ends quick tips in this browser. Loaded only at sign-out
 * (shell/signOut/pocket.ts), so nothing here reaches a first load.
 */
import { tabConfig } from '@/lib/stellar/v2/tab/config'
import { signOutStop } from '@/lib/payments/signOutStop'
import { forgetDeviceKeys } from './forgetKeys'
import { settleKeySetups } from './keyReservation'

/** How long sign-out waits for a key setup whose request may still land. */
export const SIGN_OUT_SETUP_WAIT_MS = 20_000

/** Before the session ends: Quilltip stops accepting tips under this
 * browser's keys for the reader signing out (never a guess when none). */
export function stopBeforeSignOut(userId: string | null): Promise<void> {
  return signOutStop.run(userId)
}

/**
 * After: this browser's keys for this site's contract are deleted. A key
 * setup of this page ends first; one whose request may still land is
 * waited for, a short while. A key deleted after that cannot be used by
 * anyone, even if its approval lands.
 */
export async function forgetOnSignOut(): Promise<void> {
  await settleKeySetups(SIGN_OUT_SETUP_WAIT_MS)
  let contract: string
  try {
    contract = tabConfig().tabContractId
  } catch {
    return
  }
  await forgetDeviceKeys(contract)
}
