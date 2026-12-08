/**
 * The article a passkey writer's approval registers, from the account's
 * answer (`articles.getArticleById`), checked against what the page itself
 * holds before anything is built for signing:
 * - the answer is the article this block is for (its id);
 * - its author is the signed-in writer;
 * - its title is the title the approval names.
 * Any other answer fails closed: nothing is prepared and nothing is signed.
 *
 * The version and the Arweave id follow the server's own anchor
 * (`convex/chain/articles.ts` `currentAnchor`, and `sponsorStore`'s
 * prepare): a row without a version is version 1, and the Arweave id is sent
 * only when the upload finished and its body reproduces the stored hash.
 * Pure, no imports with code: this module is in the page's first load.
 */
import type { TipsArticle } from './turnOnTips'

/** The canonical article schema (`ARTICLE_SCHEMA` in convex/lib/chain/ids). */
export const CANONICAL_ARTICLE_SCHEMA = 'quilltip-article-v1'

/** The fields of the owner's `getArticleById` answer this check reads. */
export type TipsArticleRow = {
  _id: string
  authorId: string
  title: string
  content: unknown
  contentVersion?: number
  published?: boolean
  contentHashSchema?: string
  contentHash?: string
  arweaveStatus?: string
  arweaveTxId?: string
  arweaveContentHash?: string
}

export type TipsArticleCheck =
  /** The answer, or who is signed in, has not arrived. */
  | { kind: 'loading' }
  | { kind: 'ok'; article: TipsArticle }
  /** Another article, another author or another title: fails closed. */
  | { kind: 'mismatch' }
  /** No such article, or it is not published. */
  | { kind: 'unavailable' }

export function checkTipsArticle(
  row: TipsArticleRow | null | undefined,
  expected: {
    /** The article this block is for. */
    articleId: string
    /** The signed-in writer; undefined while loading, null signed out. */
    userId: string | null | undefined
    /** The title the approval names. */
    title: string
  }
): TipsArticleCheck {
  if (row === undefined || expected.userId === undefined)
    return { kind: 'loading' }
  if (row === null) return { kind: 'unavailable' }
  if (
    row._id !== expected.articleId ||
    !expected.userId ||
    row.authorId !== expected.userId ||
    row.title !== expected.title
  )
    return { kind: 'mismatch' }
  if (!row.published) return { kind: 'unavailable' }
  return {
    kind: 'ok',
    article: {
      id: row._id,
      authorId: row.authorId,
      title: row.title,
      content: row.content,
      contentVersion: row.contentVersion ?? 1,
      arweaveTxId: anchoredArweaveTxId(row),
    },
  }
}

/** The Arweave id the server's anchor carries for this row, or null. */
export function anchoredArweaveTxId(row: TipsArticleRow): string | null {
  if (row.contentHashSchema !== CANONICAL_ARTICLE_SCHEMA || !row.contentHash)
    return null
  const uploaded =
    row.arweaveStatus === 'uploaded' || row.arweaveStatus === 'verified'
  return uploaded &&
    row.arweaveContentHash === row.contentHash &&
    typeof row.arweaveTxId === 'string'
    ? row.arweaveTxId
    : null
}
