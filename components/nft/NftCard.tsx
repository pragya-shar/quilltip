import Link from 'next/link'
import { ARTICLE_LINK_PREFETCH } from '@/lib/articles/linkPrefetch'
import Image from 'next/image'
import { FileText } from 'lucide-react'
import { shownCoverImage } from '@/lib/tiptap/articleImage'
import { NO_LONGER_PUBLISHED } from '@/lib/copy/article-state'
import './nft-card.css'

export interface NftCardProps {
  title: string
  slug?: string
  authorUsername?: string
  coverImage?: string
  excerpt?: string
  tokenId: string
  footerLabel: string
  footerUsername?: string
  href?: string
  /** `'v1 record'` for an NFT from the earlier testnet version. */
  recordLabel?: string | null
  /**
   * The article is not published any more (the read named no article,
   * #972): the card says so, with no link, excerpt or handle. A collectible
   * stores no title of its own.
   */
  noLongerPublished?: boolean
}

function buildArticleHref(
  authorUsername: string | undefined,
  slug: string | undefined
): string | undefined {
  if (!authorUsername || !slug) return undefined
  return `/${authorUsername}/${slug}`
}

export function NftCard({
  title,
  slug,
  authorUsername,
  coverImage: storedCover,
  excerpt,
  tokenId,
  footerLabel,
  footerUsername,
  href,
  recordLabel,
  noLongerPublished = false,
}: NftCardProps) {
  const articleHref = noLongerPublished
    ? undefined
    : (href ?? buildArticleHref(authorUsername, slug))
  // A cover from another host counts as none (#615).
  const coverImage = noLongerPublished
    ? undefined
    : shownCoverImage(storedCover)
  const displayTitle = noLongerPublished
    ? NO_LONGER_PUBLISHED
    : title || 'Untitled'
  const articleContent = (
    <>
      <div className="nft-card-media">
        {coverImage ? (
          <Image
            src={coverImage}
            alt=""
            fill
            sizes="(max-width: 640px) 100vw, (max-width: 1000px) 50vw, 33vw"
            className="object-cover"
          />
        ) : (
          <div className="nft-card-bookplate" aria-hidden="true">
            <FileText strokeWidth={1} />
            <span>Collected words</span>
          </div>
        )}
        <span className="nft-card-edition">
          Article NFT · {recordLabel || 'Stellar testnet'}
        </span>
      </div>
      <div className="nft-card-copy">
        <h3 title={displayTitle}>{displayTitle}</h3>
        {!noLongerPublished && authorUsername && (
          <p className="nft-card-author">@{authorUsername}</p>
        )}
        {!noLongerPublished && excerpt && (
          <p className="nft-card-excerpt">{excerpt}</p>
        )}
        {articleHref && (
          <span className="nft-card-read">
            Read more <span aria-hidden="true">↗︎</span>
          </span>
        )}
      </div>
    </>
  )

  return (
    <article className="nft-card">
      {articleHref ? (
        <Link
          href={articleHref}
          prefetch={ARTICLE_LINK_PREFETCH}
          className="nft-card-article"
          scroll={false}
          aria-label={`Read more: ${displayTitle}`}
        >
          {articleContent}
        </Link>
      ) : (
        <div className="nft-card-article">{articleContent}</div>
      )}
      <div className="nft-card-details">
        <p className="nft-card-token">
          Token ID <span>{tokenId}</span>
        </p>
        <p className="nft-card-owner">
          <span>{footerLabel}</span>{' '}
          {footerUsername ? (
            <Link href={`/${footerUsername}`} prefetch={ARTICLE_LINK_PREFETCH}>
              @{footerUsername}
            </Link>
          ) : (
            <span>Unknown</span>
          )}
        </p>
      </div>
    </article>
  )
}
