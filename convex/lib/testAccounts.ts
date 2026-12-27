import type { NamedTableInfo, OrderedQuery } from 'convex/server'
import type { DataModel, Id } from '../_generated/dataModel'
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
