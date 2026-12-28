import type { Infer } from 'convex/values'
import { creditBy } from '../../lib/library/credit'
import type { LibraryText } from '../../lib/library/texts'
import type { Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import type { libraryCredit, sampleCredit } from '../schema/articleCredits'
import { articleIndexRow } from './readingRoomIndex'

export type ArticleCredit =
  | Infer<typeof libraryCredit>
  | Infer<typeof sampleCredit>

/**
 * Who wrote this article, when that is not the account it stands under; null
 * for every article its own account wrote. The account is still who is paid:
 * never put `author` where a screen names the one who receives a tip.
 */
export async function creditOf(
  ctx: Pick<QueryCtx, 'db'>,
  articleId: Id<'articles'>
): Promise<ArticleCredit | null> {
  const row = await ctx.db
    .query('articleCredits')
    .withIndex('by_article', (q) => q.eq('articleId', articleId))
    .first()
  if (!row) return null
  if (row.kind === 'sample') return { kind: 'sample' }
  const { author, work, book, year, shortened, sourceName, sourceUrl } = row
  return {
    kind: 'library',
    author,
    work,
    book,
    year,
    shortened,
    sourceName,
    sourceUrl,
  }
}

/**
 * Whether the Quilltip Library is open. Its credits are written and taken off
 * all at once (`articleCredits.setCredits`), so one row tells that all of them
 * are there. Without them each text names its account as the writer and as who
 * is paid: nothing may then speak of a Library, or lead to one.
 */
export async function libraryIsOpen(
  ctx: Pick<QueryCtx, 'db'>
): Promise<boolean> {
  return (await ctx.db.query('articleCredits').first()) !== null
}

type Named = Pick<LibraryText, 'author' | 'work'>
const nameOf = ({ author, work }: Named) => JSON.stringify([author, work])

/**
 * Those of these Library texts that can be opened now, in the same order. A
 * text that was taken down keeps its credit, because the receipts of its tips
 * still name its author, so no list may name a text by its credit alone. One
 * with no credit is left out too.
 *
 * Reads the credits and one small row for each text; the article itself only
 * for a text without that row.
 */
export async function textsToOpen<Text extends Named>(
  ctx: Pick<QueryCtx, 'db'>,
  texts: readonly Text[]
): Promise<Text[]> {
  if (texts.length === 0) return []
  const credited = new Map<string, Id<'articles'>>()
  for (const row of await ctx.db.query('articleCredits').collect())
    if (row.kind === 'library') credited.set(nameOf(row), row.articleId)
  const open = await Promise.all(
    texts.map(async (text) => {
      const articleId = credited.get(nameOf(text))
      if (!articleId) return false
      if (await articleIndexRow(ctx, articleId)) return true
      return (await ctx.db.get(articleId))?.published === true
    })
  )
  return texts.filter((_, at) => open[at])
}

/**
 * Whether an article is a text of the Quilltip Library, by its credit. The
 * accounts the Library stands under have the test accounts' mark, and its texts
 * are there to be read all the same. A sample was written to test Quilltip.
 */
export async function isLibraryText(
  ctx: Pick<QueryCtx, 'db'>,
  articleId: Id<'articles'>
): Promise<boolean> {
  return (await creditOf(ctx, articleId))?.kind === 'library'
}

/**
 * The name a list gives as the writer of an article: `account`, the name of
 * the account it stands under, or who wrote a text Quilltip put up itself.
 */
export async function writtenBy(
  ctx: Pick<QueryCtx, 'db'>,
  articleId: Id<'articles'>,
  account: string
): Promise<string> {
  const credit = await creditOf(ctx, articleId)
  return credit ? creditBy(credit) : account
}
