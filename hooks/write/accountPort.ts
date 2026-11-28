/**
 * The account as the saving model needs it: `write.saveDraft` (title and
 * document only; an update names the `updatedAt` it started from and is
 * refused when the account's copy has moved on; a create carries this
 * device's id for the draft, so a repeated create returns the draft it
 * made), and `articles.getArticleById` for the account's copy.
 */
import type { ConvexReactClient } from 'convex/react'
import { ConvexError } from 'convex/values'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import type { KeptFields } from '@/lib/drafts/record'
import {
  DraftChangedError,
  DraftGoneError,
  DraftLockedError,
  DraftRefusedError,
  type AccountPort,
  type AccountRow,
} from '@/lib/drafts/session'
import type { JSONContent } from '@tiptap/core'

/** The code of an account refusal (`ConvexError({ code })`), if it is one. */
export function refusalCode(
  error: unknown
): { code: string; updatedAt?: number } | null {
  if (!(error instanceof ConvexError)) return null
  const data = error.data as unknown
  if (data && typeof data === 'object' && 'code' in data) {
    const { code, updatedAt } = data as { code: unknown; updatedAt?: unknown }
    if (typeof code === 'string')
      return {
        code,
        ...(typeof updatedAt === 'number' ? { updatedAt } : {}),
      }
  }
  return null
}

/** Maps the account's refusals to the saving model's. */
export function accountRefusal(error: unknown): unknown {
  const refusal = refusalCode(error)
  switch (refusal?.code) {
    case 'draft-changed':
      return new DraftChangedError(refusal.updatedAt ?? null)
    case 'draft-not-found':
      return new DraftGoneError()
    case 'draft-published':
    case 'already-published':
      return new DraftLockedError()
    case 'draft-too-large':
      return new DraftRefusedError('size')
    case 'title-too-long':
      return new DraftRefusedError('title')
  }
  // The account's own limits on a stored value (nesting, size): the same
  // document is refused every time, so it is a refusal with its reason,
  // never a failure to try again.
  const message = error instanceof Error ? error.message : String(error)
  if (/nest(ed|ing)[^.]*(too )?deep|too deeply|max(imum)? depth/i.test(message))
    return new DraftRefusedError('depth')
  if (
    /too large|too long|exceeds? the maximum|maximum (size|length)/i.test(
      message
    )
  )
    return new DraftRefusedError('size')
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

/** The fields this editor never changes, as the account has them (compared
 * with the earlier editor's backup only). */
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
      // An update without its base would write over whatever the account
      // holds: never sent.
      if (request.id && request.baseUpdatedAt === null)
        throw new Error('An update needs the account revision it started from')
      try {
        return await convex.mutation(
          api.write.saveDraft,
          request.id
            ? {
                id: request.id as Id<'articles'>,
                baseUpdatedAt: request.baseUpdatedAt!,
                title: request.title,
                content: request.content,
              }
            : {
                ...(request.clientId ? { clientId: request.clientId } : {}),
                title: request.title,
                content: request.content,
              }
        )
      } catch (error) {
        throw accountRefusal(error)
      }
    },
  }
}

/** Reads the account's copy once (for drafts sent from the desk, and the
 * base of an update). A failed read throws: it never reads as "the draft
 * is gone". */
export function makeRowReader(convex: ConvexReactClient, userId: string) {
  return async (serverId: string): Promise<AccountRow | null> => {
    const row = (await convex.query(api.articles.getArticleById, {
      id: serverId as Id<'articles'>,
    })) as ArticleRow | null
    return toAccountRow(row, userId)
  }
}
