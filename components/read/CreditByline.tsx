import { LIBRARY_NAME, LIBRARY_PATH } from '@/lib/library/credit'
import { AppLink } from '@/system/components/AppLink'
import { Avatar } from '@/system/components/Avatar'
import { MetaDot } from '@/system/components/MetaDot'
import { TextLink } from '@/system/components/TextLink'
import type { ReadArticle } from './readModel'

/**
 * Under the title of a text Quilltip put up itself: who wrote it, that no
 * writer on Quilltip did, and who takes the tips. The author has no page
 * here, so the name is no link.
 */
export function CreditByline({
  credit: { by, from },
  readTime,
}: {
  credit: NonNullable<ReadArticle['credit']>
  readTime: string | null
}) {
  const length = readTime ? (
    <>
      <MetaDot />
      {readTime}
    </>
  ) : null
  return (
    <>
      <p className="qt-read__byline">
        <Avatar name={by} size={42} decorative />
        <span className="qt-read__byline-text">
          <span className="qt-read__writer">{by}</span>
          <span className="qt-read__meta">
            {from.kind === 'library' ? (
              <>
                {from.year}
                <MetaDot />
                <AppLink href={LIBRARY_PATH} prefetch={false}>
                  {LIBRARY_NAME}
                </AppLink>
              </>
            ) : (
              'Written to test Quilltip'
            )}
            {length}
          </span>
        </span>
      </p>
      <p className="qt-read__credit">
        {from.kind === 'library' ? (
          <>
            This text is in the public domain. Tips go to Quilltip, not to the
            author. {from.shortened ? 'Shortened by Quilltip. ' : null}
            <TextLink href={from.sourceUrl} external>
              Source: {from.sourceName}
            </TextLink>
          </>
        ) : (
          'Tips go to Quilltip.'
        )}
      </p>
    </>
  )
}
