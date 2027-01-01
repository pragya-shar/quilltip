import type { Id } from '@/convex/_generated/dataModel'
import type { ArticleCredit } from '@/convex/lib/articleCredit'
import { creditBy, LIBRARY_PAYEE } from '@/lib/library/credit'
import { firstName } from '@/system/money/tip'
import {
  deploymentSources,
  safeImageSrc,
  type ReadingSources,
} from '@/lib/tiptap/sanitizeReadingDoc'
import { shownCoverImage } from '@/lib/tiptap/articleImage'
import { estimateArticleReadingMinutes } from '@/lib/reading-time'

/**
 * What the reading view shows of a published article: plain data the server
 * page passes to the view, and the islands need no backend to read it.
 */
export type ReadArticle = {
  /** The article's Convex id (the server read's `_id`). */
  id: Id<'articles'>
  slug: string
  title: string
  /** `/{username}/{slug}`: the canonical article URL. */
  href: string
  /**
   * Who wrote it, where Quilltip put the text up itself; null for every
   * article its own account wrote. `writer` is then Quilltip: who takes the
   * tips, and never who to name as the author (writtenBy.ts gives the name).
   */
  credit: { by: string; from: ArticleCredit } | null
  writer: {
    /** The writer's account id, as the public article read gives it: what
     * Follow names them by. Null when the read gave none. */
    id: Id<'users'> | null
    name: string
    /** The first word of the name, for "Tip Tomás". */
    firstName: string
    username: string
    href: string
    avatar: string | null
    /** The writer's verified payout address, as the server read gives it:
     * the browser signs a tip to this address only. Public. */
    payTo: string | null
  }
  /** "6 min read", counted from the text; null where the read gave none. */
  readTime: string | null
  /** "Nov 26" this year, "Nov 26, 2025" before. */
  published: string | null
  publishedIso: string | null
  coverImage: string | null
  /** The smaller copy of the cover, for phones, where there is one. */
  coverSmall: string | null
  /**
   * Whether the article can take a tip at all, read on the server
   * (`articleTippable`): false shows no tip control for anyone; null when
   * not known, and the money layer decides in the browser.
   */
  tippable: boolean | null
  /**
   * Whether the article takes a tip from a wallet (`walletTips.terms`),
   * read on the server only in a build with Tip from wallet on: a
   * registered article whose payee is the writer's verified payout address,
   * whether or not the balance is ready. Unset or null when not read.
   */
  walletTippable?: boolean | null
  /** The fields that change on an edit, for the live check. */
  version: { updatedAt?: number; contentVersion?: number }
}

/**
 * What the browser's islands read of the article: the server page passes
 * only these, so the rest (dates, cover, avatar) is not sent twice in the
 * page's server payload.
 */
export type IslandArticle = Pick<
  ReadArticle,
  'id' | 'slug' | 'title' | 'href' | 'tippable' | 'walletTippable' | 'version'
> & {
  writer: Pick<
    ReadArticle['writer'],
    'id' | 'name' | 'firstName' | 'username' | 'payTo'
  >
  /** Who wrote it, where that is not `writer`; `library` for a text of the
   * Quilltip Library. Unset for every other article. */
  credit?: { by: string; library: boolean }
}

export function islandArticle(article: ReadArticle): IslandArticle {
  const { id, slug, title, href, tippable, walletTippable, version } = article
  const { writer, credit } = article
  return {
    id,
    slug,
    title,
    href,
    tippable,
    ...(walletTippable === undefined ? {} : { walletTippable }),
    version,
    writer: {
      id: writer.id,
      name: writer.name,
      firstName: writer.firstName,
      username: writer.username,
      payTo: writer.payTo,
    },
    ...(credit
      ? { credit: { by: credit.by, library: credit.from.kind === 'library' } }
      : {}),
  }
}

export type ReadNextItem = {
  id: string
  title: string
  href: string
  opening: string
}

export type PublishedArticle = {
  _id: string
  slug: string
  title: string
  coverImage?: string | null
  /** The smaller copy of the cover, for phones, where there is one. */
  coverSmall?: string | null
  publishedAt?: number | null
  /** The text, as the editor saved it. */
  content?: unknown
  updatedAt?: number
  contentVersion?: number
  author: {
    id?: string | null
    name?: string | null
    username: string
    avatar?: string | null
    /** The small copy of the photo, where there is one. */
    avatarSmall?: string | null
    stellarAddress?: string | null
  }
  /** Set where Quilltip put the text up itself. */
  credit?: ArticleCredit
}

/** "Nov 26", with the year when it is not `now`'s year. UTC, so the server
 * and every reader see the same day. */
export function publishedLabel(at: number, now: number = Date.now()): string {
  const date = new Date(at)
  const sameYear = date.getUTCFullYear() === new Date(now).getUTCFullYear()
  return new Intl.DateTimeFormat('en', {
    month: 'short',
    day: 'numeric',
    year: sameYear ? undefined : 'numeric',
    timeZone: 'UTC',
  }).format(date)
}

/**
 * The cover readers see, or null: the site's cover rule first
 * (`shownCoverImage`: a cover from another host counts as none, on the
 * page and in its cards alike), then the reading view's image rule.
 */
export function readCover(
  cover: string | null | undefined,
  sources: ReadingSources = deploymentSources()
): string | null {
  return safeImageSrc(shownCoverImage(cover), sources)
}

export function toReadArticle(
  article: PublishedArticle,
  now: number = Date.now(),
  sources: ReadingSources = deploymentSources()
): ReadArticle {
  const username = article.author.username
  const { credit } = article
  const name = credit ? LIBRARY_PAYEE : article.author.name?.trim() || username
  return {
    id: article._id as Id<'articles'>,
    slug: article.slug,
    title: article.title,
    href: `/${username}/${article.slug}`,
    credit: credit ? { by: creditBy(credit), from: credit } : null,
    writer: {
      // Nobody to follow: Quilltip holds the account of a credited text.
      id: credit
        ? null
        : ((article.author.id as Id<'users'> | null | undefined) ?? null),
      name,
      firstName: firstName(name) || name,
      username,
      href: `/${username}`,
      // Under the image rule: this deployment's storage or the site's own
      // image paths; anything else shows initials.
      avatar: credit
        ? null
        : (safeImageSrc(article.author.avatarSmall, sources) ??
          safeImageSrc(article.author.avatar, sources)),
      payTo: article.author.stellarAddress ?? null,
    },
    readTime: article.content
      ? `${estimateArticleReadingMinutes(article.content)} min read`
      : null,
    published: article.publishedAt
      ? publishedLabel(article.publishedAt, now)
      : null,
    publishedIso: article.publishedAt
      ? new Date(article.publishedAt).toISOString()
      : null,
    // Under the same rule as body images: this deployment's storage only.
    coverImage: readCover(article.coverImage, sources),
    coverSmall: safeImageSrc(article.coverSmall, sources),
    tippable: null,
    version: {
      updatedAt: article.updatedAt,
      contentVersion: article.contentVersion,
    },
  }
}

export {
  READ_BODY_ID,
  READ_TITLE_ID,
  READ_MARGIN_ID,
  READ_KEYS_ID,
} from './readIds'
