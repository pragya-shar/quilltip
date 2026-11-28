'use client'

import { useCallback, useState } from 'react'
import { useConvex, useMutation } from 'convex/react'
import { api } from '@/convex/_generated/api'
import { saveFailureMessage } from '@/lib/profile/handleEditor'
import { pendingProfile } from '@/lib/profile/pendingProfile'
import { compressImage, uploadAvatarFile } from '@/lib/upload'

export type AvatarResult = { ok: true } | { ok: false; message: string }

/**
 * The profile photo: a chosen image shows at once (from this device) while
 * it uploads to the backend's file storage, never to permanent storage;
 * then it is saved on the account. A failure takes it back and says so.
 * Remove takes the photo off the account.
 */
export function useAvatarEditor() {
  const convex = useConvex()
  const updateProfile = useMutation(api.users.updateProfile)
  const clearAvatar = useMutation(api.users.clearAvatar)
  const [busy, setBusy] = useState(false)

  const choose = useCallback(
    async (file: File): Promise<AvatarResult> => {
      setBusy(true)
      const preview = URL.createObjectURL(file)
      pendingProfile.set({ avatar: preview })
      try {
        const compressed = await compressImage(file).catch(() => file)
        const uploaded = await uploadAvatarFile(compressed, convex)
        if (!uploaded.success || !uploaded.url)
          return {
            ok: false,
            message: uploaded.error
              ? `Your photo was not saved. ${uploaded.error}`
              : 'Your photo was not saved.',
          }
        await updateProfile({ avatar: uploaded.url })
        return { ok: true }
      } catch (error) {
        const reason = saveFailureMessage(error, '')
        return {
          ok: false,
          message: `Your photo was not saved.${reason ? ` ${reason}` : ''}`,
        }
      } finally {
        pendingProfile.drop(['avatar'])
        URL.revokeObjectURL(preview)
        setBusy(false)
      }
    },
    [convex, updateProfile]
  )

  const remove = useCallback(async (): Promise<AvatarResult> => {
    setBusy(true)
    pendingProfile.set({ avatar: null })
    try {
      await clearAvatar({})
      return { ok: true }
    } catch {
      return { ok: false, message: 'Your photo was not removed.' }
    } finally {
      pendingProfile.drop(['avatar'])
      setBusy(false)
    }
  }, [clearAvatar])

  return { choose, remove, busy }
}
