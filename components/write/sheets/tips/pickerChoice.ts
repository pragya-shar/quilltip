/**
 * A wallet chosen in the picker, once it has answered: it is handed to the
 * waiting request, or, when that request is already settled (the picker
 * was closed, or the step left, while the wallet was still answering),
 * the connection it made goes at once (`disconnect`, the wallet kit's), with
 * its keys. This file never loads the wallet kit itself.
 */
import type { WalletConnection } from '@/lib/stellar/v2/wallet'
import { walletPicker } from '@/lib/stellar/v2/wallet-picker'
import { forgetRememberedWallet } from '@/lib/wallet/remembered-wallet'

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** True when the request took the wallet; false when nothing waited. */
export async function settleChosen(
  connection: WalletConnection,
  disconnect: () => Promise<void>
): Promise<boolean> {
  if (walletPicker.isOpen()) {
    walletPicker.resolve(connection)
    return true
  }
  await disconnect().catch(() => {})
  forgetRememberedWallet(storage())
  return false
}

/**
 * Whether the open picker found no wallet that works in this browser: set
 * by the picker once its list is known. However it then closes (Not now,
 * Close, Escape), the step is told "no wallet", not "closed".
 */
let noneUsable = false
export function setNoUsableWallet(value: boolean) {
  noneUsable = value
}
export function noUsableWallet(): boolean {
  return noneUsable
}
