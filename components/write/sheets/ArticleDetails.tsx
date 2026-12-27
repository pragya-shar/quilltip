'use client'

import { api } from '@/lib/convex/api'
import { useQueryState } from '@/lib/convex/useQueryState'
import type { Id } from '@/convex/_generated/dataModel'
import { buildArticlePublicPath } from '@/lib/articles/public-url'
import {
  permanentCopyLink,
  permanentCopyWords,
} from '@/lib/drafts/permanentCopy'
import { useSessionQuery } from '@/hooks/write/useSessionQuery'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { Button } from '@/system/components/Button'
import { Heading } from '@/system/components/Heading'
import { Skeleton } from '@/system/components/Skeleton'
import { TextLink } from '@/system/components/TextLink'
import { CollectibleRow } from './CollectibleRow'

export default function ArticleDetails({
  props,
}: SheetBodyProps<{ id: Id<'articles'> }>) {
  const user = useSessionQuery(api.users.getCurrentUser)
  const article = useQueryState(
    api.articles.getArticleById,
    user ? props : 'skip'
  )
  const row = article.status === 'success' ? article.data : null
  const owned = user && row?.published && row.authorId === user._id

  if (user === undefined || (user && article.status === 'pending')) {
    return (
      <div
        className="qt-write-publish"
        aria-busy="true"
        aria-label="Loading article details"
      >
        <Skeleton width="70%" />
        <Skeleton width="50%" />
      </div>
    )
  }

  if (!owned || !row) {
    return <p role="status">Article details are unavailable.</p>
  }

  const copy = permanentCopyLink(row)

  return (
    <div className="qt-write-publish">
      <Heading level={3} className="qt-write-details__title">
        {row.title}
      </Heading>
      <div className="qt-write-publish__row">
        <span className="qt-write-publish__row-title">Permanent copy</span>
        <p className="qt-write-publish__note" role="status">
          {permanentCopyWords(row.arweaveStatus) ??
            'No permanent copy status is available.'}
          {copy && !copy.current
            ? ' It may differ from your article as it is now.'
            : null}
        </p>
        {copy ? (
          <TextLink
            href={copy.href}
            external
            className="qt-write-details__copy"
          >
            Open the copy on Arweave
          </TextLink>
        ) : null}
      </div>
      <CollectibleRow
        articleId={props.id}
        ownAddress={row.author?.stellarAddress ?? null}
      />
      {row.authorUsername && row.slug ? (
        <Button href={buildArticlePublicPath(row.authorUsername, row.slug)}>
          Read more
        </Button>
      ) : null}
    </div>
  )
}
