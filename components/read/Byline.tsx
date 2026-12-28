import { AppLink } from '@/system/components/AppLink'
import { Avatar } from '@/system/components/Avatar'
import type { ReadArticle } from './readModel'

/** Under the title: who wrote the article, when, and how long it is. */
export function Byline({
  article: { writer, readTime, published, publishedIso },
}: {
  article: ReadArticle
}) {
  return (
    <p className="qt-read__byline">
      <Avatar name={writer.name} src={writer.avatar} size={42} decorative />
      <span className="qt-read__byline-text">
        {/* A plain link while the writer page is a legacy page; an
            in-app link once it is the app's (AppLink decides). */}
        <AppLink
          className="qt-read__writer"
          href={writer.href}
          prefetch={false}
        >
          {writer.name}
        </AppLink>
        {readTime || published ? (
          <span className="qt-read__meta">
            {readTime}
            {readTime && published ? <span aria-hidden="true"> · </span> : null}
            {published ? (
              <time dateTime={publishedIso ?? undefined}>{published}</time>
            ) : null}
          </span>
        ) : null}
      </span>
    </p>
  )
}
