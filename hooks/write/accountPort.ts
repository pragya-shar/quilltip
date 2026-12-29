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
  SaveFaultError,
  SignedOutError,
  WrongAccountError,
  type AccountPort,
  type AccountRow,
} from '@/lib/drafts/accountErrors'
import type { JSONContent } from '@tiptap/core'

/** An account refusal (`ConvexError({ code, ... })`): its code and the
 * figures it gives, if it is one. */
export type Refusal = {
  code: string
  message?: string
  updatedAt?: number
  minLength?: number
  maxValueDepth?: number
  maxItems?: number
  reason?: string
  /** `document-not-readable`: the part readers would not see, in words. */
  part?: string
  /** `document-not-readable`: what the reader would change, in a sentence. */
  problem?: string
}

export function refusalCode(error: unknown): Refusal | null {
  if (!(error instanceof ConvexError)) return null
  const data = error.data as unknown
  if (!data || typeof data !== 'object' || !('code' in data)) return null
  const d = data as Record<string, unknown>
  if (typeof d.code !== 'string') return null
  const number = (key: string) =>
    typeof d[key] === 'number' ? { [key]: d[key] as number } : {}
  return {
    code: d.code,
    ...(d.code === 'image-host' && typeof d.message === 'string'
      ? { message: d.message }
      : {}),
    ...number('updatedAt'),
    ...number('minLength'),
    ...number('maxValueDepth'),
    ...number('maxItems'),
    ...(typeof d.reason === 'string' ? { reason: d.reason } : {}),
    ...(typeof d.part === 'string' ? { part: d.part } : {}),
    ...(typeof d.problem === 'string' ? { problem: d.problem } : {}),
  }
}

/**
 * Maps `write.saveDraft`'s refusals to the saving model's. A document the
 * account will not store (too large, too nested, a list too long, a value
 * or key it cannot hold, a title too long) is refused the same way every
 * time: a refusal with its reason, never a failure to try again.
 */
export function accountRefusal(error: unknown): unknown {
  const refusal = refusalCode(error)
  switch (refusal?.code) {
    case 'draft-changed':
      return new DraftChangedError(refusal.updatedAt ?? null)
    case 'draft-not-found':
      return new DraftGoneError()
    case 'draft-published':
      return new DraftLockedError()
    case 'draft-too-large':
      return new DraftRefusedError('size')
    case 'title-too-long':
      return new DraftRefusedError('title')
    case 'legacy-handle-too-long':
      return new DraftRefusedError('handle')
    case 'document-too-nested':
      return new DraftRefusedError('depth')
    case 'document-invalid':
      return new DraftRefusedError(
        refusal.reason === 'array-too-long' ? 'list' : 'shape'
      )
    case 'not-signed-in':
      return new SignedOutError()
    case 'WRONG_ACCOUNT':
      return new WrongAccountError()
    case 'base-required':
    case 'invalid-client-id':
      return new SaveFaultError(refusal.code)
    default:
      // Not a refusal (offline, a timeout, a server error): tried again a
      // few times, then the writer is told.
      return error
  }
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
        const guard =
          request.forAccount !== undefined
            ? { forAccount: request.forAccount }
            : {}
        return await convex.mutation(
          api.write.saveDraft,
          request.id
            ? {
                id: request.id as Id<'articles'>,
                baseUpdatedAt: request.baseUpdatedAt!,
                title: request.title,
                content: request.content,
                ...guard,
              }
            : {
                ...(request.clientId ? { clientId: request.clientId } : {}),
                title: request.title,
                content: request.content,
                ...guard,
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
