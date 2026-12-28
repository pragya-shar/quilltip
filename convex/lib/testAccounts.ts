import type { NamedTableInfo, OrderedQuery } from 'convex/server'
import type { DataModel, Doc, Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'

/** Ids of accounts flagged as test accounts, read through the flag index. */
export async function loadTestAccountIds(
  ctx: QueryCtx
): Promise<Set<Id<'users'>>> {
  const rows = await ctx.db
    .query('users')
    .withIndex('by_test_account', (q) => q.eq('isTestAccount', true))
    .collect()
  return new Set(rows.map((row) => row._id))
}

type Rows<T extends 'articles' | 'readingRoomWriters'> = OrderedQuery<
  NamedTableInfo<DataModel, T>
>

/**
 * The same rows without those of `hidden` writers. The read itself passes
 * over them, so `take` still fills its page and a page that comes back short
 * still means there are no more rows.
 */
export function withoutWriters<
  Q extends Rows<'articles'> | Rows<'readingRoomWriters'>,
>(rows: Q, hidden: ReadonlySet<Id<'users'>>): Q {
  if (hidden.size === 0) return rows
  // Both tables name the writer in `authorId`, the one field read here.
  return (rows as Rows<'readingRoomWriters'>).filter((q) =>
    q.and(...[...hidden].map((id) => q.neq(q.field('authorId'), id)))
  ) as Q
}

/** Where one published article stands in the order of publication. */
export type Place = {
  articleId: Id<'articles'>
  publishedAt: number
  createdAt: number
}

// At most this many places in all, and of one writer. An article past them is
// loaded and passed over, as every one was before there were places. So a call
// opens at most 201 stretches; Convex allows 4,096 reads in one call.
const PLACES = 200
const WRITER_PLACES = 20
// The most stretches begun at once.
const BEGUN = 8

/**
 * The places of `writers`' published articles, newest first, from their small
 * rows (`readingRoomArticles`, about 1 KB, where an article is 10 KB or more).
 */
export async function placesOf(
  ctx: Pick<QueryCtx, 'db'>,
  writers: ReadonlySet<Id<'users'>>
): Promise<Place[]> {
  const rows = await Promise.all(
    [...writers].map((id) =>
      ctx.db
        .query('readingRoomArticles')
        .withIndex('by_author', (q) => q.eq('authorId', id))
        .order('desc')
        .take(WRITER_PLACES)
    )
  )
  return rows
    .flat()
    .flatMap(({ articleId, publishedAt, createdAt }) =>
      publishedAt === undefined ? [] : [{ articleId, publishedAt, createdAt }]
    )
    .sort((a, b) => b.publishedAt - a.publishedAt || b.createdAt - a.createdAt)
    .slice(0, PLACES)
}

/** The published articles from `from` on, before `before` (or up to it). */
type Span = { from?: number; before?: number; inclusive?: boolean }

/**
 * Published articles, newest first, without loading those at `places`: it
 * reads the stretches between them. The order is that of the
 * `by_published_date` index, so of equal publish times the article created
 * last comes first, and one published in the same millisecond as a place is
 * still found. Only one that was also created at the same instant is not.
 *
 * A place says no more than what not to load. When one is missing, its article
 * is in the walk; when no article stands there any more, nothing changes. So
 * the caller still checks the writer of each article it gets.
 */
export async function* publishedAround(
  ctx: Pick<QueryCtx, 'db'>,
  places: readonly Place[],
  { from, before, inclusive }: Span = {}
): AsyncGenerator<Doc<'articles'>> {
  const inside = places.filter(
    ({ publishedAt: at }) =>
      (from === undefined || at >= from) &&
      (before === undefined || (inclusive ? at <= before : at < before))
  )

  /** Published between two places next to each other; none: up to the end. */
  const between = (newer: Place | undefined, older: Place | undefined) =>
    ctx.db
      .query('articles')
      .withIndex('by_published_date', (q) => {
        const all = q.eq('published', true)
        const lower = older
          ? all.gt('publishedAt', older.publishedAt)
          : from === undefined
            ? all
            : all.gte('publishedAt', from)
        if (newer) return lower.lt('publishedAt', newer.publishedAt)
        if (before === undefined) return lower
        return inclusive
          ? lower.lte('publishedAt', before)
          : lower.lt('publishedAt', before)
      })
      .order('desc')

  /** Published at the same time as a place, and created on one side of it. */
  const beside = (
    time: number,
    created: { after: number; before?: number } | { before: number }
  ) =>
    ctx.db
      .query('articles')
      .withIndex('by_published_date', (q) => {
        const same = q.eq('published', true).eq('publishedAt', time)
        if (!('after' in created))
          return same.lt('_creationTime', created.before)
        const later = same.gt('_creationTime', created.after)
        return created.before === undefined
          ? later
          : later.lt('_creationTime', created.before)
      })
      .order('desc')

  const stretch = (newer: Place | undefined, older: Place | undefined) => {
    // The same place twice leaves nothing between.
    if (newer && older && newer.publishedAt === older.publishedAt)
      return [
        beside(newer.publishedAt, {
          after: older.createdAt,
          before: newer.createdAt,
        }),
      ]
    return [
      ...(newer
        ? [beside(newer.publishedAt, { before: newer.createdAt })]
        : []),
      between(newer, older),
      ...(older ? [beside(older.publishedAt, { after: older.createdAt })] : []),
    ]
  }

  // One stretch at a time while each has articles. After one with none, two at
  // once, then four and eight, so a long row of places does not cost a wait for
  // each. Only then can an article be loaded that nobody asks for.
  for (let i = 0, some = 1; i <= inside.length; ) {
    const begun = []
    for (const end = i + some; i < end && i <= inside.length; i++)
      for (const query of stretch(inside[i - 1], inside[i])) {
        const articles = query[Symbol.asyncIterator]()
        begun.push({ articles, first: articles.next() })
      }
    let none = true
    try {
      await Promise.all(begun.map(({ first }) => first))
      for (const { articles, first } of begun)
        for (let at = await first; !at.done; at = await articles.next()) {
          none = false
          yield at.value
        }
    } finally {
      await Promise.all(begun.map(({ articles }) => articles.return?.()))
    }
    some = none ? Math.min(some * 2, BEGUN) : 1
  }
}
