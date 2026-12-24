/**
 * Checks the public practice offer (`practiceOffer:offer`), the query the
 * signed-out first-tip sheet calls. It answers `grant` with the gift, `save`
 * while a first gift costs too much and a first tip can only be saved for
 * later, or `none`. Only `grant` is fine: at `save` newcomers get no practice
 * money now either. It carries no figure about the treasury, so neither does
 * this.
 */

import { SITE_CONVEX_DEPLOYMENT } from '../../convex/lib/networkGuard'

/** The site's backend, at the public address the site's pages use. */
export const OFFER_QUERY_URL = `https://${SITE_CONVEX_DEPLOYMENT}.convex.cloud/api/query`

export const OFFER_REQUEST = {
  path: 'practiceOffer:offer',
  args: {},
  format: 'json',
}

export type OfferResult = { ok: string } | { problem: string }

/** What the Convex query endpoint answered with HTTP 200. */
export function offerResult(body: unknown): OfferResult {
  const answer = body as { status?: unknown; value?: unknown } | null
  const value = answer?.value as
    | { mode?: unknown; giftCents?: unknown }
    | null
    | undefined
  if (answer?.status === 'success' && value?.mode === 'grant') {
    if (typeof value.giftCents === 'number' && value.giftCents > 0)
      return { ok: `practice offer: grant, gift ${value.giftCents} cents` }
  } else if (answer?.status === 'success' && value?.mode === 'none') {
    return {
      problem:
        'practice offer answers none: newcomers get no practice money ' +
        '(docs/operations/practice-money.md, The signed-out offer)',
    }
  } else if (answer?.status === 'success' && value?.mode === 'save') {
    return {
      problem:
        'practice offer answers save: the network fee is too high for a first ' +
        'gift, so first tips are saved, not sent ' +
        '(docs/operations/practice-money.md, A first tip saved for later)',
    }
  }
  return {
    problem: `practice offer answered ${(JSON.stringify(body) ?? 'nothing').slice(0, 80)}`,
  }
}
