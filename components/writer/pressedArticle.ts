import { api } from '@/convex/_generated/api'
import { convexHttp } from '@/components/newcomer/live/passkeyHttp'
import type { IslandArticle } from '@/components/read/readModel'
import {
  tipFirstPaint,
  type TipFirstPaint,
} from '@/components/read/tipFirstPaint'
import { amountWithin } from '@/lib/auth/intent'
import { formatMoney, money } from '@/lib/payments/money'
import { publicChoices, type PublicTerms } from '@/lib/payments/views'
import { firstName } from '@/system/money/tip'
import { plainText } from './lines'

/** How long the page waits for the answers below. */
export const ASK_MS = 10_000

/** The pressed article as it is now, and its bar's first paint at the
 * largest amount no larger than the pressed one. */
export type PressedNow = { article: IslandArticle; tip: TipFirstPaint }

/** What `articles.getArticleById` says to anyone, as far as it is used. */
type Row = {
  slug: string
  title: string
  updatedAt?: number
  contentVersion?: number
  author: {
    id: string
    name?: string
    username?: string
    stellarAddress?: string | null
  } | null
} | null

/**
 * The article a reader pressed "Tip" for before signing in, asked for again
 * by its id: the page may have a newer one by now, or a version of it that
 * is old. `gone`: this writer's page cannot tip it any more (not public, or
 * its tips are off). `higher`: the smallest tip is larger now than the
 * pressed one. Null: not known (no answer in time, or no price just now).
 */
export async function pressedNow(
  articleId: string,
  userId: string,
  cents: number
): Promise<PressedNow | 'gone' | 'higher' | null> {
  const ask = (query: unknown, args: Record<string, unknown>) =>
    convexHttp(
      process.env.NEXT_PUBLIC_CONVEX_URL ?? '',
      'query',
      query,
      args,
      null,
      fetch,
      { timeoutMs: ASK_MS }
    )
  try {
    const [row, context, terms] = (await Promise.all([
      ask(api.articles.getArticleById, { id: articleId }),
      ask(api.balance.tipContext, { articleId }),
      ask(api.balance.publicTipTerms, {}),
    ])) as [Row, { tippable: boolean }, PublicTerms | null]
    const author = row?.author
    if (
      !row ||
      !author?.username ||
      !author.stellarAddress ||
      author.id !== userId ||
      !context.tippable
    )
      return 'gone'
    const choices = publicChoices(terms ?? undefined)
    if (!terms || !choices.length) return null
    if (cents < (terms.minTipCents ?? 1)) return 'higher'
    // Between two of the amounts offered now: the pressed one, never the next
    // one up. The bar then asks the reader to choose.
    const fits = amountWithin(cents, choices) ?? cents
    const { username } = author
    const name = plainText(author.name, 80) || username
    return {
      article: {
        id: articleId as IslandArticle['id'],
        slug: row.slug,
        title: plainText(row.title, 200) || 'Untitled',
        href: `/${encodeURIComponent(username)}/${encodeURIComponent(row.slug)}`,
        tippable: true,
        version: {
          updatedAt: row.updatedAt,
          contentVersion: row.contentVersion,
        },
        writer: {
          id: author.id as IslandArticle['writer']['id'],
          name,
          firstName: firstName(name) || name,
          username,
          payTo: author.stellarAddress,
        },
      },
      tip: {
        ...tipFirstPaint(articleId, terms),
        offer: {
          amount: money(fits),
          short: {
            ...money(fits),
            display: formatMoney(fits, { short: true }),
          },
        },
      },
    }
  } catch {
    return null
  }
}
