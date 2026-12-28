import { useContext, useMemo } from 'react'
import { useAuthActions } from '@convex-dev/auth/react'
import { useConvex } from 'convex/react'
import { clearIntent } from '@/lib/auth/intent'
import { VisiblePair } from '@/lib/auth/privateView'
import { api } from '@/lib/convex/api'
import { useQueryState } from '@/lib/convex/useQueryState'
import { passkeySummary } from '@/lib/profile/passkeySummary'
import { createLivePasskeys } from './live'
import type { PasskeysRead, PasskeysSource } from './source'

/** Read only while the sheet is open. */
function usePasskeys(): PasskeysRead {
  const pair = useContext(VisiblePair)
  const mine = useQueryState(api.passkeyBackupPublic.myPasskeys, {})
  // You's own read, shared. A failure of it says so, and never takes the
  // sheet away from someone in the middle of a change.
  const user = useQueryState(api.users.getCurrentUser, {})
  if (mine.status === 'pending') return { status: 'loading' }
  if (mine.status === 'error') return { status: 'unread' }
  if (mine.data) return { status: 'ready', reader: pair ?? '', mine: mine.data }
  // Null has two reasons: this session is not of a passkey, or there is
  // nothing to do with the passkeys now. The profile knows the second.
  if (user.status === 'pending') return { status: 'loading' }
  const summary =
    user.status === 'success' && user.data && 'passkeyBackup' in user.data
      ? user.data.passkeyBackup
      : null
  return { status: passkeySummary(summary) ? 'no-passkey-used' : 'unread' }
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
