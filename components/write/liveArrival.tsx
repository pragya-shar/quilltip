'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/system/components/Button'
import { Icon } from '@/system/components/Icon'
import { DoneIcon, LinkIcon } from '@/system/icons'
import type { LiveArrivalProps } from '@/components/read/liveArrivalLoader'
import {
  JUST_PUBLISHED_LINE_KEY,
  type JustPublishedLine,
} from '@/lib/drafts/justPublished'
import { LineCard } from './LineCard'
import './write.css'

function takeLine(articleId: string): JustPublishedLine | null {
  try {
    const raw = sessionStorage.getItem(JUST_PUBLISHED_LINE_KEY)
    sessionStorage.removeItem(JUST_PUBLISHED_LINE_KEY)
    const value = raw ? (JSON.parse(raw) as JustPublishedLine) : null
    return value?.articleId === articleId ? value : null
  } catch {
    return null
  }
}

const reduced = () =>
  typeof matchMedia === 'function' &&
  matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * The moment after a first publish, on the article itself: the title lifts
 * into place (not with reduced motion), and a card says it is live with the
 * line people see when it is shared, and Copy link. It shows nothing else:
 * no counts, tips or balances. Shared lines that open on the line itself
 * come later; until then the link is to the article.
 */
export default function LiveArrival({
  articleId,
  title,
  href,
  done,
}: LiveArrivalProps) {
  const [line] = useState(() => takeLine(articleId))
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null)

  useEffect(() => {
    if (reduced()) return
    const lift = title.animate(
      [
        { transform: 'translateY(16px)', opacity: 0.35 },
        { transform: 'none', opacity: 1 },
      ],
      { duration: 700, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' }
    )
    return () => lift.cancel()
  }, [title])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(new URL(href, location.origin).href)
      setCopied('yes')
    } catch {
      setCopied('no')
    }
  }

  return (
    <section
      className="qt-write-live"
      aria-labelledby="write-live-title"
      data-reduced={reduced() || undefined}
    >
      <p className="qt-write-live__title" id="write-live-title">
        <Icon icon={DoneIcon} size={20} />
        It’s live
      </p>
      <LineCard
        line={line?.line ?? null}
        handle={line?.handle ?? null}
        name={line?.name ?? null}
        title={line?.title ?? title.textContent ?? ''}
      />
      <div className="qt-write-live__actions">
        <Button variant="primary" icon={LinkIcon} onClick={() => void copy()}>
          Copy link
        </Button>
        <Button variant="quiet" onClick={done}>
          Done
        </Button>
      </div>
      <p className="qt-write-live__status" role="status">
        {copied === 'yes'
          ? 'Link copied.'
          : copied === 'no'
            ? `Copy did not work. The link is ${new URL(href, 'https://quilltip.me').pathname}`
            : ''}
      </p>
    </section>
  )
}
