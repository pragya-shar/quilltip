import { formatMoney, money } from '@/lib/payments/money'
import { quickPicks } from '@/system/money/tip'
import { articleIdOf } from '@/lib/payments/target'
import type { Money } from '@/lib/payments/types'
import {
  defaultChoice,
  publicChoices,
  type PublicTerms,
} from '@/lib/payments/views'

/**
 * What the server knows of the tip bar before any script, as plain data,
 * so the bar draws its first paint with no payments code; the money layer
 * replaces it once its code has loaded. Import this module from server
 * code only (ArticleView): it reads the layer's helpers, which never belong
 * in a first load. Client code imports its type.
 */
export type TipFirstPaint = {
  /** False for an id that is not a document id: no tip control at all. */
  control: boolean
  /** Whether the public tip terms were read in time. */
  known: boolean
  /**
   * The amount a reader is offered before choosing, by the money layer's
   * own rule: its default (`defaultChoice`) among the public amounts
   * (`publicChoices`), "$1.00" and its short form "$1". Null when no amount
   * fits (no price), or when the terms were not read in time.
   */
  offer: { amount: Money; short: Money } | null
  /** The amounts in view beside the button ("$1", "$2", "$5"), in their
   * short form: those the terms allow. */
  picks?: Money[]
}

/**
 * The first paint from the public terms (`balance.publicTipTerms`), with
 * the rule the engine applies: the ladder amounts within the minimum and
 * the per-tip cap, and the default among them ($1 when it fits, else the
 * smallest). A signed-in reader with enough balance and today's limit left,
 * who has not chosen another amount, is offered the same; the server
 * cannot know their balance, their limit used today, an earlier choice or
 * a price that moved since, so the bar checks the amount again at the
 * press it hands over.
 */
export function tipFirstPaint(
  articleId: string,
  terms: PublicTerms | undefined
): TipFirstPaint {
  const choices = terms === undefined ? [] : publicChoices(terms)
  const cents = terms === undefined ? null : defaultChoice(choices)
  const inShort = (each: number) => ({
    ...money(each),
    display: formatMoney(each, { short: true }),
  })
  return {
    control: articleIdOf(articleId) !== null,
    known: terms !== undefined,
    offer:
      cents === null ? null : { amount: money(cents), short: inShort(cents) },
    picks: quickPicks(choices.map(inShort)),
  }
}
