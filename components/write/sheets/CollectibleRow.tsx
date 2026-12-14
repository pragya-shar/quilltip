'use client'

import { useId } from 'react'
import { api } from '@/lib/convex/api'
import { useQueryState } from '@/lib/convex/useQueryState'
import type { Id } from '@/convex/_generated/dataModel'
import { COLLECTIBLE_ROOM, collectibleWords } from '@/lib/drafts/collectible'

/**
 * The collectible of the writer's own published article, in Article details:
 * how far it is, that it is being created, or who holds it
 * (lib/drafts/collectible.ts). The title and room for the tallest words are
 * there from the first frame, so no answer moves the sheet.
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
  const minted =
    record.status === 'success' && record.data?.state === 'MINTED'
      ? record.data
      : null
  const holder = minted?.ownerAddress ?? null
  const profile = useQueryState(
    api.nfts.getNFTByArticle,
    holder && holder !== ownAddress ? { articleId } : 'skip'
  )
  // The profile names the holder only where it is of this collectible and of
  // this address: a former holder's name never stands by a new one's.
  const named =
    minted &&
    profile.status === 'success' &&
    profile.data?.isMinted &&
    profile.data._id === minted.nftId &&
    profile.data.ownerInfo?.stellarAddress === holder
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
      <div className="qt-write-publish__note qt-write-details__collectible">
        {COLLECTIBLE_ROOM.map((room) => (
          <span
            key={room}
            className="qt-write-details__room"
            data-words={room}
            aria-hidden="true"
          />
        ))}
        <div>
          {words.figure ? (
            <p className="qt-write-details__figure">{words.figure}</p>
          ) : null}
          {/* There before its first words, and the same element for all of
              them, so that each change of state is announced. */}
          <div role="status" aria-labelledby={titleId}>
            {words.holder ? (
              <p
                className="qt-write-details__holder"
                title={words.holder.address}
              >
                {words.holder.label} <bdi>{words.holder.name}</bdi>
              </p>
            ) : null}
            {words.lines.map((line, index) => (
              <p key={index}>{line}</p>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
