/**
 * The desk's summary rows (`deskRows`): one per article, holding only what
 * the desk lists, so a desk page reads small rows and never an article
 * document. `syncDeskRow` is the only writer. Call it in the same mutation
 * as every write that inserts or deletes an article or changes its title,
 * content, published state, publish time, slug, or a draft's `updatedAt`;
 * it is safe to call any number of times and writes only when a field
 * differs.
 *
 * The rule that keeps a row equal to its article: a field belongs in a row
 * only if every writer of that field calls `syncDeskRow`. So a published
 * row holds no `updatedAt` (tip counters, the permanent copy and the NFT
 * writers move it without syncing), and no handle (the desk reads it from
 * the user row).
 *
 * A row stays small whatever its article holds: the title is cut at the
 * editor's limit (an article written before that limit may hold a longer
 * one) and the first line at its own. The article keeps its full title.
 */
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { TITLE_MAX_LENGTH, cutAt, firstLineOf, wordsOf } from './document'

/**
 * The `updatedAt` a write that is not an edit (a tip counted, an NFT minted,
 * the permanent copy's progress) may set: the time on a published article,
 * nothing on a draft. A draft's `updatedAt` is the base of the writer's
 * next save and the desk's order, so only the writer's own saves move it,
 * and they sync the desk row.
 */
export function nonEditUpdatedAt(
  article: Pick<Doc<'articles'>, 'published'> | null,
  now: number
): { updatedAt?: number } {
  return article?.published === true ? { updatedAt: now } : {}
}

export type DeskFields = Pick<
  Doc<'deskRows'>,
  | 'authorId'
  | 'published'
  | 'title'
  | 'firstLine'
  | 'words'
  | 'updatedAt'
  | 'publishedAt'
  | 'slug'
>

/** The desk's fields of an article, as the desk shows them. */
export function deskFieldsOf(article: Doc<'articles'>): DeskFields {
  return {
    authorId: article.authorId,
    published: article.published === true,
    title: cutAt(article.title, TITLE_MAX_LENGTH),
    firstLine: firstLineOf(article.content),
    words: wordsOf(article.content),
    updatedAt: article.published === true ? undefined : article.updatedAt,
    publishedAt: article.publishedAt ?? null,
    slug: article.slug,
  }
}

/** Whether a desk row holds what its article gives it now. */
export function deskRowMatches(
  row: Doc<'deskRows'>,
  article: Doc<'articles'>
): boolean {
  return same(row, deskFieldsOf(article))
}

function same(row: Doc<'deskRows'>, fields: DeskFields): boolean {
  return (Object.keys(fields) as (keyof DeskFields)[]).every(
    (key) => row[key] === fields[key]
  )
}

/**
 * Brings an article's desk row in step with the article: inserts it, patches
 * the fields that differ, or deletes it when the article is gone. Returns
 * whether it wrote. Reads the article (unless the caller passes the document
 * it already read in this mutation) and one indexed row.
 */
export async function syncDeskRow(
  ctx: MutationCtx,
  articleId: Id<'articles'>,
  current?: Doc<'articles'>
): Promise<boolean> {
  const [article, row] = await Promise.all([
    current ?? ctx.db.get(articleId),
    ctx.db
      .query('deskRows')
      .withIndex('by_article', (q) => q.eq('articleId', articleId))
      .unique(),
  ])
  if (!article) {
    if (!row) return false
    await ctx.db.delete(row._id)
    return true
  }
  const fields = deskFieldsOf(article)
  if (row) {
    if (same(row, fields)) return false
    // An undefined field is removed by a patch: a published row loses its
    // `updatedAt`.
    await ctx.db.patch(row._id, fields)
    return true
  }
  const { updatedAt, ...rest } = fields
  await ctx.db.insert('deskRows', {
    articleId,
    ...rest,
    ...(updatedAt === undefined ? {} : { updatedAt }),
  })
  return true
}
