import { ConvexError, v } from 'convex/values'
import {
  LIBRARY_TEXTS,
  SAMPLE_PIECES,
  pathOf,
  sourceNameOf,
} from '../lib/library/texts'
import type { Doc } from './_generated/dataModel'
import { internalMutation, query, type MutationCtx } from './_generated/server'
import {
  libraryIsOpen,
  textsToOpen,
  type ArticleCredit,
} from './lib/articleCredit'

/** Whether the Quilltip Library is open. The site asks `libraryTexts`; this
 * one stays for the release before it. */
export const libraryOpen = query({
  args: {},
  returns: v.boolean(),
  handler: (ctx) => libraryIsOpen(ctx),
})

/**
 * The addresses of the Library's texts that can be opened now, for its own
 * page, Read next and the sitemap. Null while the Library is not open.
 */
export const libraryTexts = query({
  args: {},
  returns: v.union(v.array(v.string()), v.null()),
  handler: async (ctx) =>
    (await libraryIsOpen(ctx))
      ? (await textsToOpen(ctx, LIBRARY_TEXTS)).map(pathOf)
      : null,
})

const CREDITS: { handle: string; slug: string; credit: ArticleCredit }[] = [
  ...LIBRARY_TEXTS.map(
    ({ handle, slug, author, work, book, year, shortened, sourceUrl }) => ({
      handle,
      slug,
      credit: {
        kind: 'library' as const,
        author,
        work,
        book,
        year,
        shortened,
        sourceName: sourceNameOf(sourceUrl),
        sourceUrl,
      },
    })
  ),
  ...SAMPLE_PIECES.map(({ handle, slug }) => ({
    handle,
    slug,
    credit: { kind: 'sample' as const },
  })),
]

/** The one article of the one account with this handle at this address. */
async function articleAt(
  ctx: MutationCtx,
  handle: string,
  slug: string
): Promise<Doc<'articles'> | null> {
  const users = await ctx.db
    .query('users')
    .withIndex('by_username', (q) => q.eq('username', handle))
    .take(2)
  if (users.length !== 1) return null
  const found = (
    await ctx.db
      .query('articles')
      .withIndex('by_slug', (q) => q.eq('slug', slug))
      .collect()
  ).filter(({ authorId }) => authorId === users[0]!._id)
  return found.length === 1 ? found[0]! : null
}

const same = (row: Doc<'articleCredits'>, credit: ArticleCredit) =>
  row.kind === credit.kind &&
  Object.entries(credit).every(
    ([key, value]) => (row as Record<string, unknown>)[key] === value
  )

/**
 * Writes who wrote each text that Quilltip put up itself, from the list in
 * lib/library/texts.ts. A dry run unless `apply` is true, and `applied` in the
 * answer says which it was. Refuses the whole list unless each entry names
 * exactly one article. Writes only the credit table: no article, account,
 * wallet or address changes. `remove: true` takes every credit off, also one of
 * a text that was taken down and is no longer in the list: one row left would
 * keep the Library's links alive with no page behind them.
 *
 * `permanentCopies` is how many of them have a permanent copy on Arweave. Such
 * a copy names the account and cannot change, so a credit beside it would say
 * something else: with one or more, nothing is written. `pendingCopies` is how
 * many have one on its way, which may be sent at any moment: nothing is written
 * until each of those uploads has landed or failed.
 *   bunx convex run articleCredits:setCredits '{}'
 */
export const setCredits = internalMutation({
  args: { apply: v.optional(v.boolean()), remove: v.optional(v.boolean()) },
  returns: v.object({
    matched: v.number(),
    changed: v.number(),
    applied: v.boolean(),
    permanentCopies: v.number(),
    pendingCopies: v.number(),
  }),
  handler: async (ctx, args) => {
    const applied = args.apply === true
    const articles = []
    for (const { handle, slug, credit } of CREDITS)
      articles.push({
        slug,
        credit,
        article: await articleAt(ctx, handle, slug),
      })
    const missing = articles.filter(({ article }) => !article)
    if (missing.length)
      throw new ConvexError(
        `Not one article each for: ${missing.map(({ slug }) => slug).join(', ')}. Nothing changed`
      )
    const permanentCopies = articles.filter(
      ({ article }) => article!.arweaveTxId
    ).length
    if (applied && !args.remove && permanentCopies)
      throw new ConvexError(
        `${permanentCopies} of them have a permanent copy. Nothing changed`
      )
    const pendingCopies = articles.filter(
      ({ article }) => article!.arweaveStatus === 'pending'
    ).length
    if (applied && !args.remove && pendingCopies)
      throw new ConvexError(
        `${pendingCopies} of them have a permanent copy on its way. Nothing changed`
      )
    let changed = 0
    for (const { article, credit } of articles) {
      const articleId = article!._id
      const rows = await ctx.db
        .query('articleCredits')
        .withIndex('by_article', (q) => q.eq('articleId', articleId))
        .collect()
      if (
        args.remove ? !rows.length : rows.length === 1 && same(rows[0]!, credit)
      )
        continue
      changed++
      if (!applied) continue
      for (const row of rows) await ctx.db.delete(row._id)
      if (!args.remove)
        await ctx.db.insert('articleCredits', { ...credit, articleId })
    }
    if (args.remove) {
      const listed = new Set(articles.map(({ article }) => article!._id))
      for (const row of await ctx.db.query('articleCredits').collect()) {
        if (listed.has(row.articleId)) continue
        changed++
        if (applied) await ctx.db.delete(row._id)
      }
    }
    return {
      matched: articles.length,
      changed,
      applied,
      permanentCopies,
      pendingCopies,
    }
  },
})
