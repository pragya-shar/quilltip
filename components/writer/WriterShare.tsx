'use client'

import { IconButton } from '@/system/components/IconButton'
import { ShareIcon } from '@/system/icons'
import { showToast } from '@/system/toast'

/**
 * Share this page: the system's share where the browser has one, else the
 * link copied, with the toast "Link copied". When the browser refuses the
 * copy too, the toast shows the link to copy by hand.
 */
export function WriterShare({ href }: { href: string }) {
  const share = async () => {
    const url = new URL(href, window.location.origin).href
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ url })
        return
      } catch (error) {
        // Closed by the reader: their choice, nothing to say.
        if ((error as Error | null)?.name === 'AbortError') return
      }
    }
    // The clipboard alone: when the browser refuses it, the toast shows the
    // link itself, so nothing fails silently.
    const copied = await navigator.clipboard?.writeText(url).then(
      () => true,
      () => false
    )
    if (copied) showToast({ title: 'Link copied', tone: 'done' })
    // Refused too: the link itself, to copy by hand.
    else showToast({ title: url })
  }
  return (
    <IconButton icon={ShareIcon} label="Share" onClick={() => void share()} />
  )
}
