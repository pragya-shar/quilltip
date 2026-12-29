'use client'

import { useVisibleAuth } from '@/lib/auth/privateView'
import { useSyncExternalStore } from 'react'
import { useVisibleQuery as useQuery } from '@/lib/convex/useQueryState'
import { api } from '@/lib/convex/api'
import type { PasskeyBackupSummary } from '@/lib/passkey/backupAnswers'
import { passkeySummary } from '@/lib/profile/passkeySummary'
import {
  pendingProfile,
  withPending,
  type ProfileFields,
} from '@/lib/profile/pendingProfile'

export type ProfileView =
  | { status: 'loading' }
  | { status: 'signed-out' }
  | {
      status: 'ready'
      /** What shows: the saved fields with any edit not yet confirmed. */
      profile: ProfileFields
      /** What the server has. */
      saved: ProfileFields
      /** The account's address is, or is becoming, its passkey account;
       * null when the backend does not say (one older than the field). */
      passkeyAccount: boolean | null
      /** The account's passkeys in short; null: nothing to show. */
      passkeys: PasskeyBackupSummary | null
    }

/** The signed-in person's own profile (`users.getCurrentUser`). */
export function useProfile(): ProfileView {
  const { isLoading, isAuthenticated } = useVisibleAuth()
  const user = useQuery(api.users.getCurrentUser, isAuthenticated ? {} : 'skip')
  const edits = useSyncExternalStore(
    pendingProfile.subscribe,
    pendingProfile.get,
    pendingProfile.get
  )
  if (isLoading) return { status: 'loading' }
  if (!isAuthenticated) return { status: 'signed-out' }
  if (user === undefined) return { status: 'loading' }
  if (user === null) return { status: 'signed-out' }
  const saved: ProfileFields = {
    name: user.name?.trim() || user.username,
    bio: user.bio ?? '',
    username: user.username,
    avatar: user.avatar ?? null,
    links: user.links ?? [],
  }
  return {
    status: 'ready',
    saved,
    profile: withPending(saved, edits),
    passkeyAccount:
      typeof user.passkeyAccount === 'boolean' ? user.passkeyAccount : null,
    passkeys: passkeySummary('passkeyBackup' in user && user.passkeyBackup),
  }
}
