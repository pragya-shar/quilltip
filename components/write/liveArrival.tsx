'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/system/components/Button'
import { Icon } from '@/system/components/Icon'
import { DoneIcon } from '@/system/icons'
import type { LiveArrivalProps } from '@/components/read/liveArrivalLoader'
import type { JustPublishedLine } from '@/lib/drafts/justPublished'
import { PublishedLinks } from './PublishedLinks'
import { LineCard } from './LineCard'
import './write.css'

function readLine(
  articleId: string,
  raw?: string | null
): JustPublishedLine | null {
  try {
    const value = raw ? (JSON.parse(raw) as JustPublishedLine) : null
    if (
      value?.articleId !== articleId ||
      !Number.isSafeInteger(value.contentVersion) ||
      value.contentVersion < 0 ||
      !value.passage ||
      !value.line ||
      typeof value.line !== 'string' ||
      value.passage.text !== value.line ||
      typeof value.handle !== 'string' ||
      typeof value.name !== 'string' ||
      typeof value.title !== 'string'
    )
      return null
    const { startOffset, endOffset } = value.passage
    if (
      !Number.isSafeInteger(startOffset) ||
      !Number.isSafeInteger(endOffset) ||
      startOffset < 0 ||
      endOffset <= startOffset
    )
      return null
    return value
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
 * exact sentence selected by the author. No share row before a press.
 */
export default function LiveArrival({
  articleId,
  selectedLine,
  contentVersion,
  title,
  href,
  done,
}: LiveArrivalProps) {
  const [saved] = useState(() => readLine(articleId, selectedLine))
  // An article may have been revised between publication and arrival.
  const line = saved?.contentVersion === contentVersion ? saved : null

  useEffect(() => {
    if (reduced() || typeof title.animate !== 'function') return
    const lift = title.animate(
      [
        { transform: 'translateY(16px)', opacity: 0.35 },
        { transform: 'none', opacity: 1 },
      ],
      { duration: 700, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' }
    )
    return () => lift.cancel()
  }, [title])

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
      {line ? (
        <LineCard
          line={line.line}
          handle={line.handle}
          name={line.name}
          title={line.title}
        />
      ) : null}
      <div className="qt-write-live__actions">
        {line?.passage ? (
          <PublishedLinks
            key={articleId}
            contentVersion={line.contentVersion}
            articleId={articleId}
            title={line.title}
            url={href}
            passage={line.passage}
            compact
          />
        ) : null}
        <Button variant="quiet" onClick={done}>
          Done
        </Button>
      </div>
    </section>
  )
}
