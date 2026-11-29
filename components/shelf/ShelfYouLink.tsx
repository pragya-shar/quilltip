'use client'

import { AppLink } from '@/system/components/AppLink'
import { Avatar } from '@/system/components/Avatar'
import { avatarSrc } from '@/system/media/avatarSource'
import { useShelfSource } from './source'

/**
 * The way to You, at the right of the Shelf's heading, for someone signed
 * in: their picture, or their initials, or a neutral mark when they gave
 * neither a picture nor a name. The picture
 * is 30 px; the link's target is 44 px. Its name is what it opens, never
 * the person's name. Placed over the heading's line, so it moves nothing
 * when it arrives.
 */
export function ShelfYouLink({ signedIn }: { signedIn: boolean }) {
  const you = useShelfSource().useYou(signedIn)
  if (!signedIn || !you) return null
  return (
    <AppLink
      href="/you"
      className="qt-shelf__you"
      aria-label="You and settings"
    >
      {you.name || avatarSrc(you.avatar) ? (
        <Avatar name={you.name ?? ''} src={you.avatar} size={30} decorative />
      ) : (
        <span className="qt-shelf__you-none" aria-hidden="true" />
      )}
    </AppLink>
  )
}
