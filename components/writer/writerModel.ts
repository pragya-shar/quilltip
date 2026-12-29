import type { Id } from '@/convex/_generated/dataModel'
import {
  deploymentSources,
  safeImageSrc,
  type ReadingSources,
} from '@/lib/tiptap/sanitizeReadingDoc'
import { shownLink, writerLinks } from '@/lib/profile/writerLinks'
import { firstName } from '@/system/money/tip'
import { publishedLabel, type IslandArticle } from '@/components/read/readModel'
import { plainText } from './lines'

export {
  ARTICLES_MAX,
  ARTICLES_STEP,
  plainText,
  shownFrom,
  toWriterLine,
  type LineRead,
  type WriterLine,
} from './lines'

/**
 * What the writer's page shows, from its public reads only. Everything the
 * writer typed is kept as plain text (React escapes it), cut to a length a
 * page can hold; a picture is kept only under the article view's image
 * rule. No author HTML reaches the page, and no address, count or NFT.
 */
export type WriterPage = {
  userId: Id<'users'>
  username: string
  name: string
  /** The first word of the name: "Tip Noor $1". */
  firstName: string
  bio: string | null
  /** The photo as stored: the page's preview on other sites. */
  avatar: string | null
  /** What the page draws: the photo's small copy, else the photo. */
  avatarShown: string | null
  /** The writer's own links: the address, and what the page shows of it. */
  links: { href: string; host: string; rest: string }[]
  /** `/{username}`: the canonical page. */
  href: string
  /** The verified payout address the dock's tip is signed to; null when
   * none. Page data for the tip only, never shown. */
  payTo: string | null
  /** Quilltip made this account to test the site: it is no person, so
   * nobody can follow it, and the page offers no tip. */
  sample?: true
}

export type WriterArticle = {
  id: Id<'articles'>
  slug: string
  title: string
  href: string
  /** The first sentence, as Today shows it; null when there is none. */
  first: string | null
  /** "9 min". */
  minutes: string
  /** "Nov 19" this year, "Nov 19, 2025" before. */
  published: string
  publishedIso: string
  /** Who wrote it, where Quilltip put the text up itself. */
  by?: string
  version: { updatedAt?: number; contentVersion?: number }
}

export type PageRead = {
  writer: {
    userId: Id<'users'>
    username: string
    name: string
    bio: string | null
    avatar: string | null
    /** The small copy of the photo, where there is one. */
    avatarSmall?: string | null
    payTo: string | null
    /** Absent from an older backend, and for an account with no article. */
    links?: string[]
    /** Quilltip made this account: no person writes here. */
    sample?: boolean
  }
  articles: {
    articleId: Id<'articles'>
    slug: string
    title: string
    href: string
    first: string
    readMinutes: number
    publishedAt: number
    /** Who wrote it, where Quilltip put the text up itself. */
    by?: string
    updatedAt: number
    contentVersion?: number
  }[]
  more: boolean
}

const MAX_NAME = 80
const MAX_BIO = 280
const MAX_TITLE = 200
const MAX_FIRST = 240

export function toWriterPage(
  read: PageRead['writer'],
  sources: ReadingSources = deploymentSources()
): WriterPage {
  const name = plainText(read.name, MAX_NAME) || read.username
  return {
    userId: read.userId,
    username: read.username,
    name,
    firstName: firstName(name) || name,
    bio: plainText(read.bio, MAX_BIO) || null,
    avatar: safeImageSrc(read.avatar, sources),
    avatarShown:
      safeImageSrc(read.avatarSmall, sources) ??
      safeImageSrc(read.avatar, sources),
    // Checked once more: only an address the rule allows becomes a link.
    links: writerLinks(read.links).map((href) => ({
      href,
      ...shownLink(href),
    })),
    href: `/${encodeURIComponent(read.username)}`,
    payTo: read.payTo,
    ...(read.sample && { sample: true as const }),
  }
}

export function toWriterArticle(
  row: PageRead['articles'][number],
  now: number = Date.now()
): WriterArticle {
  return {
    id: row.articleId,
    slug: row.slug,
    title: plainText(row.title, MAX_TITLE) || 'Untitled',
    href: row.href,
    first: plainText(row.first, MAX_FIRST) || null,
    minutes: `${Math.max(1, Math.round(row.readMinutes))} min`,
    published: publishedLabel(row.publishedAt, now),
    ...(row.by && { by: row.by }),
    publishedIso: new Date(row.publishedAt).toISOString(),
    version: {
      updatedAt: row.updatedAt,
      ...(row.contentVersion !== undefined
        ? { contentVersion: row.contentVersion }
        : {}),
    },
  }
}

/** The tip bar's article: the writer's newest one whose tips are on. */
export function dockArticle(
  writer: WriterPage,
  article: WriterArticle
): IslandArticle {
  return {
    id: article.id,
    slug: article.slug,
    title: article.title,
    href: article.href,
    // No verified payout address: nothing could be signed, so no tip.
    tippable: writer.payTo !== null,
    version: article.version,
    writer: {
      id: writer.userId,
      name: writer.name,
      firstName: writer.firstName,
      username: writer.username,
      payTo: writer.payTo,
    },
  }
}
