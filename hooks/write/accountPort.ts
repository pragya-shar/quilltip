/**
 * The account as the saving model needs it, over today's functions:
 * `articles.saveDraft` (every field sent; the ones this editor does not
 * change are sent back exactly as the account had them, because the
 * mutation clears a field it is not given), `articles.getUserDrafts` to
 * find a create whose answer never arrived, and `articles.getArticleById`
 * for the account's copy. When the account gains a save that takes the
 * base it started from and refuses a stale one, only this file changes.
 */
import type { ConvexReactClient } from 'convex/react'
import { ConvexError } from 'convex/values'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { PUBLISHED_ARTICLE_LOCKED_MESSAGE } from '@/lib/articles/publishedLock'
import { fingerprint, type KeptFields } from '@/lib/drafts/record'
import {
  DraftChangedError,
  DraftGoneError,
  DraftLockedError,
  type AccountPort,
  type AccountRow,
} from '@/lib/drafts/session'
import type { JSONContent } from '@tiptap/core'

function messageOf(error: unknown): string {
  if (error instanceof ConvexError) {
    const data = error.data as unknown
    if (typeof data === 'string') return data
    if (data && typeof data === 'object' && 'code' in data)
      return String((data as { code: unknown }).code)
  }
  return error instanceof Error ? error.message : String(error)
}

/** Maps the account's refusals to the saving model's. */
export function accountRefusal(error: unknown): unknown {
  const message = messageOf(error)
  if (message.includes('draft-changed')) return new DraftChangedError()
  if (message.includes(PUBLISHED_ARTICLE_LOCKED_MESSAGE))
    return new DraftLockedError()
  if (/Draft not found|Not authorized|Article not found/.test(message))
    return new DraftGoneError()
  return error
}

type ArticleRow = {
  _id: string
  authorId: string
  title: string
  content?: unknown
  updatedAt: number
  published: boolean
  excerpt?: string
  tags?: string[]
  coverImage?: string
  writerNotes?: string
}

/** The fields this editor never changes, exactly as the account has them. */
export function keptOf(row: {
  excerpt?: string
  tags?: string[]
  coverImage?: string
  writerNotes?: string
}): KeptFields {
  const kept: KeptFields = {}
  if (row.excerpt !== undefined) kept.excerpt = row.excerpt
  if (row.tags !== undefined) kept.tags = row.tags
  if (row.coverImage !== undefined) kept.coverImage = row.coverImage
  if (row.writerNotes !== undefined) kept.writerNotes = row.writerNotes
  return kept
}

/** The account's copy of a draft, or null when it is not this writer's. */
export function toAccountRow(
  row: ArticleRow | null | undefined,
  userId: string | null
): AccountRow | null {
  if (!row || !userId || row.authorId !== userId) return null
  return {
    id: row._id,
    authorId: row.authorId,
    title: row.title,
    content: (row.content as JSONContent | undefined) ?? null,
    updatedAt: row.updatedAt,
    published: row.published,
    kept: keptOf(row),
  }
}

export function makeAccountPort(
  convex: ConvexReactClient,
  userId: string
): AccountPort {
  return {
    readRow: makeRowReader(convex, userId),
    async save(request) {
      try {
        const id = await convex.mutation(api.articles.saveDraft, {
          id: (request.id ?? undefined) as Id<'articles'> | undefined,
          title: request.title,
          content: request.content,
          excerpt: request.kept?.excerpt,
          tags: request.kept?.tags,
          coverImage: request.kept?.coverImage,
          writerNotes: request.kept?.writerNotes,
        })
        return { id, updatedAt: null }
      } catch (error) {
        throw accountRefusal(error)
      }
    },
    async findCreated(fp) {
      const drafts = (await convex.query(
        api.articles.getUserDrafts,
        {}
      )) as ArticleRow[]
      const found = drafts.find(
        (d) =>
          fingerprint(
            d.title,
            (d.content as JSONContent | undefined) ?? null
          ) === fp
      )
      return found?._id ?? null
    },
  }
}

/** Reads the account's copy once (for drafts sent from the desk). A
 * failed read throws: it never reads as "the draft is gone". */
export function makeRowReader(convex: ConvexReactClient, userId: string) {
  return async (serverId: string): Promise<AccountRow | null> => {
    const row = (await convex.query(api.articles.getArticleById, {
      id: serverId as Id<'articles'>,
    })) as ArticleRow | null
    return toAccountRow(row, userId)
  }
}
