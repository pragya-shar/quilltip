import type { Doc, Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import type { ChainEnv } from './chain/env'
import { verifiedStellarAddress } from './walletVerification'

/**
 * Whether an article can take a tip at all, whoever the reader: the checks
 * of acceptance that depend on the article only (`tabLedger.checkTabTip`).
 *
 * - "Tips on": the balance contract is configured (`TAB_CONTRACT_ID`), and
 *   the article has a `chainArticles` row in the current chain epoch whose
 *   status is `REGISTERED`.
 * - "The writer can receive": that row pays one recipient, its own
 *   `authorAddress` (no splits), and the writer's verified Stellar address
 *   on this network is that address.
 *
 * Returns the address tips go to, or why there is none: `not-tippable`, or
 * `splits` for a registration that would pay anyone else. Prepare still
 * decides each tip.
 */
export async function articleTipPayee(
  ctx: QueryCtx,
  article: Pick<Doc<'articles'>, '_id' | 'authorId'>,
  chain: Pick<ChainEnv, 'tabContractId' | 'chainEpoch' | 'passphrase'>,
  author?: Doc<'users'> | null
): Promise<{ payee: string } | { refusal: 'not-tippable' | 'splits' }> {
  if (!chain.tabContractId) return { refusal: 'not-tippable' }
  const row = (
    await ctx.db
      .query('chainArticles')
      .withIndex('by_article', (q) =>
        q.eq('articleId', article._id as Id<'articles'>)
      )
      .take(20)
  ).find((r) => r.chainEpoch === chain.chainEpoch)
  if (!row || row.status !== 'REGISTERED') return { refusal: 'not-tippable' }
  if (
    row.splits.length > 1 ||
    row.splits.some((s) => s.recipient !== row.authorAddress)
  )
    return { refusal: 'splits' }
  const writer =
    author === undefined ? await ctx.db.get(article.authorId) : author
  if (
    !writer ||
    verifiedStellarAddress(writer, chain.passphrase) !== row.authorAddress
  )
    return { refusal: 'not-tippable' }
  return { payee: row.authorAddress }
}
