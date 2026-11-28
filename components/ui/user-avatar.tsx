'use client'

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { cn } from '@/lib/utils'
import { avatarSrc } from '@/system/media/avatarSource'

export function avatarInitials(name: string): string {
  const n = name.trim()
  if (!n) return '?'
  return n.charAt(0).toUpperCase()
}

export interface UserAvatarProps {
  src?: string | null
  alt: string
  name: string
  className?: string
  fallbackClassName?: string
}

export function UserAvatar({
  src,
  alt,
  name,
  className,
  fallbackClassName,
}: UserAvatarProps) {
  // Only an image this deployment stores, or one of this site's own image
  // paths, as the new shell's Avatar draws (system/media/avatarSource);
  // anything else draws initials.
  const trimmedSrc = avatarSrc(src)
  return (
    // An empty alt marks the avatar as decorative (a name sits beside it).
    <Avatar
      className={cn(className)}
      {...(alt ? { role: 'img', 'aria-label': alt } : { 'aria-hidden': true })}
    >
      {trimmedSrc ? <AvatarImage src={trimmedSrc} alt="" /> : null}
      <AvatarFallback
        className={cn(
          'bg-primary text-primary-foreground font-semibold text-sm',
          fallbackClassName
        )}
      >
        <span aria-hidden>{avatarInitials(name)}</span>
      </AvatarFallback>
    </Avatar>
  )
}
