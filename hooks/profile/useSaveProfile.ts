'use client'

import { useCallback } from 'react'
import { useMutation } from 'convex/react'
import { api } from '@/convex/_generated/api'
import {
  saveFailureMessage,
  type HandleEditor,
} from '@/lib/profile/handleEditor'
import {
  pendingProfile,
  type ProfileFields,
} from '@/lib/profile/pendingProfile'

export type ProfileSaveOutcome = {
  /** Each part that did not save, in words, with what shows instead. */
  failures: string[]
}

/**
 * Saves name, line, links and handle. The edit shows at once (`pendingProfile`);
 * each part that fails is taken back, so the saved value returns, and the
 * outcome says which part did not save and what shows now. Every write is
 * the caller's own and checked again on the server.
 */
export function useSaveProfile() {
  const updateProfile = useMutation(api.users.updateProfile)
  return useCallback(
    async (
      saved: ProfileFields,
      next: { name: string; bio: string; links: string[] },
      handle: HandleEditor | null
    ): Promise<ProfileSaveOutcome> => {
      const nameChanged = next.name !== saved.name
      const bioChanged = next.bio !== saved.bio
      const linksChanged = next.links.join('\n') !== saved.links.join('\n')
      const handleChanged = Boolean(handle?.canSave)
      pendingProfile.set({
        ...(nameChanged ? { name: next.name } : {}),
        ...(bioChanged ? { bio: next.bio } : {}),
        ...(linksChanged ? { links: next.links } : {}),
        ...(handleChanged && handle ? { username: handle.value.trim() } : {}),
      })
      const failures: string[] = []
      const details =
        nameChanged || bioChanged || linksChanged
          ? updateProfile({
              ...(nameChanged ? { name: next.name } : {}),
              ...(bioChanged ? { bio: next.bio } : {}),
              ...(linksChanged ? { links: next.links } : {}),
            }).then(
              () => null,
              // The server's reason when it gave one ("" otherwise).
              (error: unknown) => saveFailureMessage(error, '')
            )
          : Promise.resolve(null)
      const handleResult =
        handleChanged && handle ? handle.save() : Promise.resolve(null)
      const [detailsError, handleOutcome] = await Promise.all([
        details,
        handleResult,
      ])
      const fields: (keyof ProfileFields)[] = []
      if (nameChanged) fields.push('name')
      if (bioChanged) fields.push('bio')
      if (linksChanged) fields.push('links')
      if (handleChanged) fields.push('username')
      pendingProfile.drop(fields)
      const reason = (text: string) => (text ? ` ${text}` : '')
      if (detailsError !== null) {
        if (nameChanged)
          failures.push(
            `Your name was not saved.${reason(detailsError)} It is still ${saved.name}.`
          )
        if (bioChanged)
          failures.push(
            `Your line was not saved.${reason(detailsError)} It is back to what it was.`
          )
        if (linksChanged)
          failures.push(
            `Your links were not saved.${reason(detailsError)} They are back to what they were.`
          )
      }
      if (handleOutcome && !handleOutcome.ok)
        failures.push(
          `Your handle was not changed.${reason(handleOutcome.message)} It is still @${saved.username}.`
        )
      return { failures }
    },
    [updateProfile]
  )
}
