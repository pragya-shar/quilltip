import { openSignIn } from '@/shell/signIn'
import type { Money } from '@/hooks/read/payments'
import type { FirstTipBar } from './firstTipKit'
import type { ChosenLine } from './LineEngine'
import type { IslandArticle } from './readModel'
import { saveReturnTop } from './returnLine'
import { NO_PRICE_YET } from './noPriceWords'
import {
  keepIntent,
  saveIntent,
  tipIntent,
  type IntentPassage,
} from './signInIntent'

/** Prepare the sign-in intent once its code arrives, using the press's amount. */
export function prepareReadSignIn({
  kind,
  article,
  passage,
  ceiling,
  short,
  away,
  next,
  unasked,
}: {
  kind: 'tip' | 'keep'
  article: IslandArticle
  passage: IntentPassage | null
  ceiling: Money | null
  short: (amount: Money) => Money
  away: boolean
  next: () => void
  unasked: boolean
  /** When the button was pressed (`pressedAt`); Infinity: not said. */
  madeAt?: number
}) {
  const { id: articleId, href: path, writer } = article
  const tip =
    kind === 'tip' && ceiling
      ? tipIntent({
          path,
          articleId,
          passage,
          amount: {
            cents: ceiling.cents,
            display: ceiling.display,
            short: short(ceiling).display,
          },
          writer: writer.name,
        })
      : null
  const intent = away
    ? null
    : kind === 'tip'
      ? tip
      : passage && keepIntent({ path, articleId, passage })
  return {
    tip,
    toSignIn() {
      if (!unasked) {
        if (openSignIn(intent ?? undefined)) return
        if (intent) {
          saveIntent(intent)
          saveReturnTop(path)
        }
      }
      next()
    },
  }
}

/**
 * Answers a press that needs an account. A newcomer's tip (`newcomer`, with
 * that path on) opens the first-tip sheet: a passkey, then this tip; also
 * away from the article (the writer page's dock), where the sheet hands the
 * tip to this bar, for the article it names, so nothing needs resuming. Else
 * sign-in, as before. `release` lets the pressed look go.
 *
 * A newcomer's press on a button that stated no price is not sign-in with the
 * tip lost: it waits for the price, and the sheet states it. If the code for
 * that does not come, the bar says that nothing was sent. One that stated its
 * price and cannot be kept for another reason is sign-in.
 */
export function answerPress(
  asked: Parameters<typeof prepareReadSignIn>[0],
  newcomer: FirstTipBar | null,
  passage: ChosenLine | null,
  release: () => void,
  signedIn: Parameters<FirstTipBar['open']>[5]
) {
  const { tip, toSignIn } = prepareReadSignIn(asked)
  const article = {
    title: asked.article.title,
    payTo: asked.article.writer.payTo,
    madeAt: asked.madeAt,
  }
  if (tip && newcomer?.open(tip, passage, article, toSignIn, release, signedIn))
    return
  if (!asked.ceiling && asked.kind === 'tip' && newcomer && !signedIn) {
    const missed = () => newcomer.say({ line: passage, words: NO_PRICE_YET })
    newcomer.open(null, passage, article, missed, release, false, asked)
    return
  }
  release()
  toSignIn()
}
