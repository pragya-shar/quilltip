import type { Id } from '@/convex/_generated/dataModel'
import { firstName } from '@/system/money/tip'
import {
  deploymentSources,
  safeImageSrc,
  type ReadingSources,
} from '@/lib/tiptap/sanitizeReadingDoc'
import { shownCoverImage } from '@/lib/tiptap/articleImage'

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
  writer: {
    name: string
    /** The first word of the name, for "Tip Tomás". */
    firstName: string
    username: string
    href: string
    avatar: string | null
  }
  /** "6 min read". */
  readTime: string | null
  /** "Nov 26" this year, "Nov 26, 2025" before. */
  published: string | null
  publishedIso: string | null
  coverImage: string | null
  /**
   * Whether the article can take a tip at all, read on the server
   * (`articleTippable`): false shows no tip control for anyone; null when
   * not known, and the money layer decides in the browser.
   */
  tippable: boolean | null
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
  'id' | 'slug' | 'title' | 'href' | 'tippable' | 'version'
> & { writer: Pick<ReadArticle['writer'], 'name' | 'firstName' | 'username'> }

export function islandArticle(article: ReadArticle): IslandArticle {
  const { id, slug, title, href, tippable, version, writer } = article
  return {
    id,
    slug,
    title,
    href,
    tippable,
    version,
    writer: {
      name: writer.name,
      firstName: writer.firstName,
      username: writer.username,
    },
  }
}

export type ReadNextItem = {
  id: string
  title: string
  href: string
  opening: string
}

type PublishedArticle = {
  _id: string
  slug: string
  title: string
  coverImage?: string | null
  publishedAt?: number | null
  readTime?: number | null
  updatedAt?: number
  contentVersion?: number
  author: { name?: string | null; username: string; avatar?: string | null }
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
  const name = article.author.name?.trim() || username
  return {
    id: article._id as Id<'articles'>,
    slug: article.slug,
    title: article.title,
    href: `/${username}/${article.slug}`,
    writer: {
      name,
      firstName: firstName(name) || name,
      username,
      href: `/${username}`,
      // Under the image rule: this deployment's storage or the site's own
      // image paths; anything else shows initials.
      avatar: safeImageSrc(article.author.avatar, sources),
    },
    readTime:
      article.readTime && article.readTime > 0
        ? `${Math.round(article.readTime)} min read`
        : null,
    published: article.publishedAt
      ? publishedLabel(article.publishedAt, now)
      : null,
    publishedIso: article.publishedAt
      ? new Date(article.publishedAt).toISOString()
      : null,
    // Under the same rule as body images: this deployment's storage only.
    coverImage: readCover(article.coverImage, sources),
    tippable: null,
    version: {
      updatedAt: article.updatedAt,
      contentVersion: article.contentVersion,
    },
  }
}

/** The body's ids in the server HTML, which the islands attach to. */
export const READ_BODY_ID = 'read-body'
/** The article's title, the h1. */
export const READ_TITLE_ID = 'read-title'
export const READ_MARGIN_ID = 'read-margin'

/** The keyboard's instructions for the body: shown once its keys work. */
export const READ_KEYS_ID = 'read-keys'
