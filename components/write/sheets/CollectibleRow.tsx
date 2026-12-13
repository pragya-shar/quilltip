'use client'

import { useId } from 'react'
import { api } from '@/lib/convex/api'
import { useQueryState } from '@/lib/convex/useQueryState'
import type { Id } from '@/convex/_generated/dataModel'
import { collectibleWords } from '@/lib/drafts/collectible'

/**
 * The collectible of the writer's own published article, in Article details:
 * how far it is, that it is being created, or who holds it
 * (lib/drafts/collectible.ts). The title and two lines of room are there
 * from the first frame, so no answer moves the sheet.
 */
export function CollectibleRow({
  articleId,
  ownAddress,
}: {
  articleId: Id<'articles'>
  ownAddress: string | null
}) {
  const titleId = useId()
  const progress = useQueryState(api.nftAutoMintStore.deskStatus, { articleId })
  const record = useQueryState(api.nftsV2.getMintProgress, { articleId })
  // Read from the start, so the holder's name comes with the holder.
  const profile = useQueryState(api.nfts.getNFTByArticle, { articleId })
  const named =
    record.status === 'success' &&
    profile.status === 'success' &&
    profile.data?.isMinted &&
    profile.data._id === record.data.nftId &&
    profile.data.ownerInfo?.stellarAddress === record.data.ownerAddress
      ? profile.data.ownerInfo
      : null

  const words = collectibleWords({
    progress,
    record,
    ownAddress,
    holderName: named?.name ?? null,
  })
  if (!words) return null

  return (
    <div className="qt-write-publish__row">
      <span className="qt-write-publish__row-title" id={titleId}>
        Collectible
      </span>
      <div
        className="qt-write-publish__note qt-write-details__collectible"
        aria-busy={words === 'pending' || undefined}
      >
        {words === 'pending' ? null : (
          <>
            {words.figure ? (
              <p className="qt-write-details__figure">{words.figure}</p>
            ) : null}
            <div role="status" aria-labelledby={titleId}>
              {words.lines.map((line, index) =>
                index === 0 && words.holder ? (
                  <p
                    key={index}
                    className="qt-write-details__holder"
                    title={words.holder}
                    dir="auto"
                  >
                    {line}
                  </p>
                ) : (
                  <p key={index}>{line}</p>
                )
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
