import { Avatar } from '@/system/components/Avatar'
import { writerLink } from '@/lib/drafts/writerLink'

/**
 * The line card: what a shared article shows. The wordmark and the
 * writer's link on top, the line in the reading face with a soft marker,
 * the writer and the title below.
 */
export function LineCard({
  line,
  handle,
  name,
  title,
}: {
  line: string | null
  handle: string | null
  name: string | null
  title: string
}) {
  const who = name?.trim() || 'You'
  return (
    <figure className="qt-write-card" aria-label="The line card">
      <div className="qt-write-card__top">
        <span className="qt-write-card__mark">Quilltip</span>
        {handle ? (
          <span className="qt-write-card__link">{writerLink(handle)}</span>
        ) : null}
      </div>
      <blockquote className="qt-write-card__line">
        {line ? (
          <mark className="qt-write-card__marked">{line}</mark>
        ) : (
          <span className="qt-write-card__none">
            No sentence yet. Write one, or choose one in Read it.
          </span>
        )}
      </blockquote>
      <figcaption className="qt-write-card__foot">
        <Avatar name={who} size={30} decorative />
        <span>
          {who} · {title.trim() || 'Untitled'}
        </span>
      </figcaption>
    </figure>
  )
}
