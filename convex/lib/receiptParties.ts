/**
 * Who stands on each side of a balance tip's receipt, and whether the tip
 * counts now. Read only: shared by the supporter number, thanks and the
 * writer's notice. Nothing here returns a reader's identity to anyone.
 */
import type { Doc, Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'

/** The user who owns the receipt's tab account: the reader who tipped. */
export async function receiptReader(
  ctx: QueryCtx,
  receipt: Doc<'tabReceipts'>
): Promise<Id<'users'> | null> {
  const account = await ctx.db.get(receipt.tabAccountId)
  return account?.userId ?? null
}

/**
 * Whether the receipt's tip counts now, as the tip counts keep it: its
 * idempotency entry is live (`convex/lib/counts/sync.ts`). One indexed read.
 */
export async function receiptCounted(
  ctx: QueryCtx,
  receipt: Doc<'tabReceipts'>
): Promise<boolean> {
  const source = ctx.db.normalizeId('highlightTips', receipt.tipRowId)
    ? ('highlightTips' as const)
    : ('tips' as const)
  const entry = await ctx.db
    .query('tipCountEntries')
    .withIndex('by_source_row', (q) =>
      q.eq('source', source).eq('rowId', receipt.tipRowId)
    )
    .first()
  return entry?.live === true
}

/** The name a writer shows publicly: their name, else their username. */
export function writerDisplayName(writer: Doc<'users'>): string {
  return writer.name?.trim() || writer.username.trim()
}

/**
 * The public link of a published article, as Today builds it from the
 * writer's current username; null while the article is not published or
 * the writer has no username.
 */
export function publishedArticleHref(
  article: Doc<'articles'> | null,
  writer: Doc<'users'> | null
): string | null {
  if (!article || !article.published || article.publishedAt === undefined)
    return null
  const username = writer?.username.trim()
  const slug = article.slug.trim()
  if (!username || !slug) return null
  return `/${encodeURIComponent(username)}/${encodeURIComponent(slug)}`
}
