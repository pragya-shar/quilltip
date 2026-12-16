import { fetchQuery } from 'convex/nextjs'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import type { PublicTerms } from '@/lib/payments/views'
import { withinReadLimit } from '@/shell/public/boundedRead'

/**
 * Whether the article can take a tip at all, on the server, from the
 * public facts of the money layer's tip context (`balance.tipContext`, read
 * with no account): registered for tips on this chain, one recipient, the
 * writer's verified address. True, false, or null when it is not known in
 * time. It decides only for everyone at once; the reader's own facts (their
 * balance, their own article) stay the money layer's, in the browser.
 */
export async function articleTippable(
  articleId: string,
  limitMs: number
): Promise<boolean | null> {
  if (limitMs <= 0) return null
  try {
    const context = await withinReadLimit(
      fetchQuery(api.balance.tipContext, {
        articleId: articleId as Id<'articles'>,
      }),
      limitMs
    )
    return context.tippable
  } catch {
    return null
  }
}

/**
 * The money layer's public tip terms (`balance.publicTipTerms`: the per-tip
 * cap and the minimum at the current price), read with no account within
 * the page's limit, for the tip bar's first paint. Null when the layer
 * reports none (no price, no contract); undefined when not known in time.
 */
export async function publicTipTerms(
  limitMs: number
): Promise<PublicTerms | undefined> {
  if (limitMs <= 0) return undefined
  try {
    return await withinReadLimit(
      fetchQuery(api.balance.publicTipTerms, {}),
      limitMs
    )
  } catch {
    return undefined
  }
}
