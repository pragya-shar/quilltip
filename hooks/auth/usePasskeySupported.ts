'use client'

import { useSyncExternalStore } from 'react'
import { passkeysSupported } from '@/lib/passkey/ceremony'

const never = () => () => {}

/**
 * True when this browser has WebAuthn. The server draws the page as if it
 * has (nearly every browser does), so the passkey button is there before the
 * page script runs; a browser without passkeys (some in-app browsers) drops
 * it when the script arrives.
 */
export function usePasskeySupported(): boolean {
  return useSyncExternalStore(never, passkeysSupported, () => true)
}
