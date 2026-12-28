import { useContext, useMemo } from 'react'
import { useRouter } from 'next/navigation'
import { useConvex } from 'convex/react'
import { VisiblePair } from '@/lib/auth/privateView'
import { api } from '@/lib/convex/api'
import { useQueryState } from '@/lib/convex/useQueryState'
import { openSignIn } from '@/shell/openSignIn'
import { signInHref } from '@/shell/signInHref'
import { createLivePasskeys } from './live'
import type { PasskeysRead, PasskeysSource } from './source'

/** Read only while the sheet is open. */
function usePasskeys(): PasskeysRead {
  const pair = useContext(VisiblePair)
  const mine = useQueryState(api.passkeyBackupPublic.myPasskeys, {})
  if (mine.status === 'pending') return { status: 'loading' }
  // Null: this session cannot change the account's passkeys.
  return mine.status === 'success' && mine.data
    ? { status: 'ready', reader: pair ?? '', mine: mine.data }
    : { status: 'unread' }
}

export function useLivePasskeys(): PasskeysSource {
  const convex = useConvex()
  const router = useRouter()
  return useMemo(
    () => ({
      ...createLivePasskeys({ convex }),
      usePasskeys,
      signIn() {
        if (!openSignIn(null, { mode: 'sign-in' }))
          router.push(signInHref(window.location.pathname))
      },
    }),
    [convex, router]
  )
}
