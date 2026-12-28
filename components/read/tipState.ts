import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import type { PublicTerms } from '@/lib/payments/views'
import { goodAnswerFor } from '@/lib/seo/keptAnswers'
import { publicQuery } from '@/lib/seo/publicQuery'
import { withinReadLimit } from '@/shell/public/boundedRead'
import { WALLET_TIP_ON } from '@/lib/walletTip/flag'

/**
 * Seconds a good answer below may be used again, for every visitor. Only a yes
 * and a price in force are kept: a no may change at the writer's next step, so
 * it is asked again on each visit. The browser asks for itself when the money
 * layer loads, and the server that takes the tip decides.
 */
const KEPT_SECONDS = 60

const isYes = (answer: boolean) => answer

const readTippable = goodAnswerFor(
  async (limitMs, articleId: Id<'articles'>) =>
    (await publicQuery(limitMs, api.balance.tipContext, { articleId }))
      .tippable,
  isYes,
  'article-takes-tips-v1',
  KEPT_SECONDS
)

const readWalletTippable = goodAnswerFor(
  async (limitMs, articleId: Id<'articles'>) =>
    (await publicQuery(limitMs, api.walletTips.terms, { articleId })).eligible,
  isYes,
  'article-takes-wallet-tips-v1',
  KEPT_SECONDS
)

const readTerms = goodAnswerFor(
  (limitMs): Promise<PublicTerms> =>
    publicQuery(limitMs, api.balance.publicTipTerms, {}),
  // A price past its own time offers amounts that no tip would take.
  (terms) => terms !== null && Date.now() < terms.priceAt + terms.priceMaxAgeMs,
  'public-tip-terms-v1',
  KEPT_SECONDS
)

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
    return await withinReadLimit(
      readTippable(limitMs, articleId as Id<'articles'>),
      limitMs
    )
  } catch {
    return null
  }
}

/**
 * Whether the article takes a tip from a wallet now, for anyone
 * (`walletTips.terms`): read only in a build with Tip from wallet on.
 * True, false, or null when it is not known in time.
 */
export async function articleWalletTippable(
  articleId: string,
  limitMs: number
): Promise<boolean | null> {
  if (!WALLET_TIP_ON || limitMs <= 0) return null
  try {
    return await withinReadLimit(
      readWalletTippable(limitMs, articleId as Id<'articles'>),
      limitMs
    )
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
    return await withinReadLimit(readTerms(limitMs), limitMs)
  } catch {
    return undefined
  }
}
