/**
 * Signing out ends quick tips in this browser. Loaded only at sign-out
 * (shell/signOut/pocket.ts), so nothing here reaches a first load.
 */
import { tabConfig } from '@/lib/stellar/v2/tab/config'
import { signOutStop } from '@/lib/payments/signOutStop'
import { forgetDeviceKeys } from './forgetKeys'

/** Before the session ends: Quilltip stops accepting tips under this
 * browser's keys for the reader signing out (never a guess when none). */
export function stopBeforeSignOut(userId: string | null): Promise<void> {
  return signOutStop.run(userId)
}

/** After: this browser's keys for this site's contract are deleted. */
export async function forgetOnSignOut(): Promise<void> {
  let contract: string
  try {
    contract = tabConfig().tabContractId
  } catch {
    return
  }
  await forgetDeviceKeys(contract)
}
