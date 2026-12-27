import { LIBRARY_NAME, LIBRARY_PATH } from '@/lib/library/credit'
import { Avatar } from '@/system/components/Avatar'
import { TextLink } from '@/system/components/TextLink'
import type { ReadArticle } from './readModel'
import { writtenBy } from './writtenBy'

/** The end of the article: who wrote it, and the way to more of theirs. */
export function ArticleEnd({ article }: { article: ReadArticle }) {
  const { credit, writer } = article
  const by = writtenBy(article)
  return (
    <footer className="qt-read__end">
      <Avatar name={by} src={writer.avatar} size={56} decorative />
      <p className="qt-read__end-name">{by}</p>
      {credit ? (
        credit.from.kind === 'library' ? (
          <TextLink href={LIBRARY_PATH} variant="standalone" prefetch={false}>
            {`Read more from the ${LIBRARY_NAME}`}
          </TextLink>
        ) : null
      ) : (
        <TextLink href={writer.href} variant="standalone">
          {`Read more from ${writer.firstName}`}
        </TextLink>
      )}
    </footer>
  )
}
