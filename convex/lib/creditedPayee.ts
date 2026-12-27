import type { Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { creditOf, type ArticleCredit } from './articleCredit'

/**
 * Who a tip on a credited article is paid to, as a receipt and a thanks name
 * them: Quilltip put the text up, so its tips are Quilltip's. Never the
 * account the article stands under, and never the text's author, who is not
 * on Quilltip.
 */
export const CREDITED_PAYEE = 'Quilltip'

/** What a receipt says of a credited text, besides who is paid. */
export type TipCredit =
  | { kind: 'sample' }
  /** A text in the public domain, and who wrote it: never who is paid. */
  | { kind: 'library'; author: string }

/** The credit of each article asked about, read once for each of them. */
export function creditsOnce(ctx: Pick<QueryCtx, 'db'>) {
  const read = new Map<Id<'articles'>, Promise<ArticleCredit | null>>()
  return (articleId: Id<'articles'>): Promise<ArticleCredit | null> => {
    const known = read.get(articleId) ?? creditOf(ctx, articleId)
    read.set(articleId, known)
    return known
  }
}

export const tipCreditOf = (credit: ArticleCredit): TipCredit =>
  credit.kind === 'library'
    ? { kind: 'library', author: credit.author }
    : { kind: 'sample' }
