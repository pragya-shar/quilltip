'use client'

import { useProfile } from './useProfile'

/** Whether the signed-in account is a passkey account, which no wallet can
 * fund: null until the profile answers (or a backend that does not say). */
export function usePasskeyAccount(): boolean | null {
  const profile = useProfile()
  return profile.status === 'ready' ? profile.passkeyAccount : null
}
