'use client'

import { useCallback, useState } from 'react'
import { useConvex, useMutation } from 'convex/react'
import { api } from '@/convex/_generated/api'
import { saveFailureMessage } from '@/lib/profile/handleEditor'
import { pendingProfile } from '@/lib/profile/pendingProfile'
import { profilePhotoFile, UnreadableImageError } from '@/lib/imageShrink'
import { PICTURE_REFUSED_COPY } from '@/lib/security/pictureRefusal'
import { uploadAvatarFile } from '@/lib/upload'

export type AvatarResult = { ok: true } | { ok: false; message: string }

/**
 * The profile photo: a chosen image uploads to the backend's file storage
 * (never to permanent storage); the upload sets it on the account, as an
 * image the person owns (`uploads.updateUserAvatar`), and it shows from
 * there. While it uploads the current photo stays and the button is
 * busy: an avatar draws only an image this deployment stores, never one
 * from this device. A failure says so. Remove takes the photo off the
 * account.
 */
export function useAvatarEditor() {
  const convex = useConvex()
  const clearAvatar = useMutation(api.users.clearAvatar)
  const [busy, setBusy] = useState(false)

  const choose = useCallback(
    async (file: File): Promise<AvatarResult> => {
      setBusy(true)
      try {
        // A file the browser cannot make into the JPEG rejects: not saved.
        const compressed = await profilePhotoFile(file)
        const uploaded = await uploadAvatarFile(compressed, convex)
        if (!uploaded.success || !uploaded.url)
          return {
            ok: false,
            message: uploaded.error
              ? `Your photo was not saved. ${uploaded.error}`
              : 'Your photo was not saved.',
          }
        return { ok: true }
      } catch (error) {
        const reason =
          error instanceof UnreadableImageError
            ? PICTURE_REFUSED_COPY
            : saveFailureMessage(error, '')
        return {
          ok: false,
          message: `Your photo was not saved.${reason ? ` ${reason}` : ''}`,
        }
      } finally {
        setBusy(false)
      }
    },
    [convex]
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
