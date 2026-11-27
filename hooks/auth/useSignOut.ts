'use client'

import { useCallback } from 'react'
import { useAuthActions } from '@convex-dev/auth/react'
import { clearIntent } from '@/lib/auth/intent'
import { signInSession } from '@/lib/auth/session'
import { beginSigningOut } from '@/lib/auth/signOutGuard'

/**
 * Signs out. The guard starts first, so nothing seen while the session ends
 * writes a return path or keeps an intent for the next person; then the
 * kept intent is cleared and the session ends. The shell's sign-out
 * cleanups run when auth reads signed out.
 */
export function useSignOut() {
  const { signOut } = useAuthActions()
  return useCallback(async () => {
    beginSigningOut()
    signInSession.settle()
    clearIntent()
    await signOut()
  }, [signOut])
}
