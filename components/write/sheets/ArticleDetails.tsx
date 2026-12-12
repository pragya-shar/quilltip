'use client'

import { api } from '@/lib/convex/api'
import { useQueryState } from '@/lib/convex/useQueryState'
import type { Id } from '@/convex/_generated/dataModel'
import { buildArticlePublicPath } from '@/lib/articles/public-url'
import { permanentCopyWords } from '@/lib/drafts/permanentCopy'
import { useSessionQuery } from '@/hooks/write/useSessionQuery'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { Button } from '@/system/components/Button'
import { Heading } from '@/system/components/Heading'
import { Skeleton } from '@/system/components/Skeleton'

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
  const collectible = useQueryState(
    api.nftsV2.getMintProgress,
    owned ? { articleId: props.id } : 'skip'
  )
  // The indexed total covers Core tips. Only the holder is shown here.
  const holder =
    collectible.status === 'success' && collectible.data.state === 'MINTED'
      ? collectible.data.ownerAddress
      : null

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
        </p>
      </div>
      {holder ? (
        <div className="qt-write-publish__row">
          <span className="qt-write-publish__row-title">Collectible</span>
          <div className="qt-write-publish__note" role="status">
            <p>Last recorded holder on Stellar testnet</p>
            <bdi className="qt-write-details__address" dir="ltr">
              {holder}
            </bdi>
          </div>
        </div>
      ) : null}
      {row.authorUsername && row.slug ? (
        <Button href={buildArticlePublicPath(row.authorUsername, row.slug)}>
          Read more
        </Button>
      ) : null}
    </div>
  )
}
