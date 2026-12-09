'use client'

import { Icon } from '@/system/components/Icon'
import { ShareIcon } from '@/system/icons'
import { showToast } from '@/system/toast'

/**
 * Share this page: the system's share where the browser has one, else the
 * link copied, with the toast "Link copied". When the browser refuses the
 * copy too, the toast shows the link to copy by hand. Drawn like the
 * header's own Back (a plain icon button), which keeps the page's first
 * load small.
 */
async function shareOnce(url: string, title: string) {
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, url })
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

/** A share under way: a second press does nothing until it ends. */
let pending = false

/** `title`: the writer's name, which the share sheet shows. */
export function WriterShare({ href, title }: { href: string; title: string }) {
  const share = async () => {
    if (pending) return
    pending = true
    try {
      await shareOnce(new URL(href, window.location.origin).href, title)
    } finally {
      pending = false
    }
  }
  return (
    <button
      type="button"
      className="qt-icon-button"
      data-variant="plain"
      aria-label="Share"
      onClick={() => void share()}
    >
      <Icon icon={ShareIcon} size={24} />
    </button>
  )
}
