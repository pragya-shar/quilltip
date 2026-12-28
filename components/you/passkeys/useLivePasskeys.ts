import { useContext, useMemo } from 'react'
import { useAuthActions } from '@convex-dev/auth/react'
import { useConvex } from 'convex/react'
import { useProfile } from '@/hooks/profile/useProfile'
import { clearIntent } from '@/lib/auth/intent'
import { VisiblePair } from '@/lib/auth/privateView'
import { api } from '@/lib/convex/api'
import { useQueryState } from '@/lib/convex/useQueryState'
import { createLivePasskeys } from './live'
import type { PasskeysRead, PasskeysSource } from './source'

/** Read only while the sheet is open. */
function usePasskeys(): PasskeysRead {
  const pair = useContext(VisiblePair)
  const mine = useQueryState(api.passkeyBackupPublic.myPasskeys, {})
  const profile = useProfile()
  if (mine.status === 'pending') return { status: 'loading' }
  if (mine.status === 'error') return { status: 'unread' }
  if (mine.data) return { status: 'ready', reader: pair ?? '', mine: mine.data }
  // Null has two reasons: this session is not of a passkey, or there is
  // nothing to do with the passkeys now. The profile knows the second.
  if (profile.status === 'loading') return { status: 'loading' }
  return profile.status === 'ready' && profile.passkeys
    ? { status: 'no-passkey-used' }
    : { status: 'unread' }
}

function useSignOut() {
  const { signOut } = useAuthActions()
  return async () => {
    // As on You: nothing the person was about to do waits for the next one.
    clearIntent()
    await signOut()
  }
}

export function useLivePasskeys(): PasskeysSource {
  const convex = useConvex()
  return useMemo(
    () => ({ ...createLivePasskeys({ convex }), usePasskeys, useSignOut }),
    [convex]
  )
}
