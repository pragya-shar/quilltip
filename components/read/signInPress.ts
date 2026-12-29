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
  at,
  next,
  unasked,
}: {
  kind: 'tip' | 'keep'
  article: IslandArticle
  passage: IntentPassage | null
  ceiling: Money | null
  short: (amount: Money) => Money
  away: boolean
  /** The page at the press. This code may come after the reader left it. */
  at: string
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
  const intent =
    kind === 'tip' ? tip : passage && keepIntent({ path, articleId, passage })
  // Away from the article (the writer page), the sheet closes on this page,
  // so its dock takes the amount back (components/writer/KeptOffer.tsx).
  const from = away ? at : undefined
  return {
    tip,
    from,
    toSignIn() {
      // Pressed on a page that is gone: nothing opens over the next one.
      if (window.location.pathname !== at) return
      if (!unasked) {
        const here = from && tip ? tipIntent({ ...tip, path: from }) : intent
        if (openSignIn(here ?? undefined)) return
        // The sign-in page returns to the article.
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
 * tip to this bar, for the article it names. Else sign-in; so does "I have
 * an account" in that sheet, and the offer comes back here (`from`).
 * `release` lets the pressed look go.
 *
 * A newcomer's press on a button that stated no price is not sign-in with the
 * tip lost: it waits for the price, and the sheet states it. If the code for
 * that does not come, the bar says that nothing was sent.
 */
export function answerPress(
  asked: Parameters<typeof prepareReadSignIn>[0],
  newcomer: FirstTipBar | null,
  passage: ChosenLine | null,
  release: () => void,
  signedIn: Parameters<FirstTipBar['open']>[5]
) {
  const { tip, from, toSignIn } = prepareReadSignIn(asked)
  const article = {
    title: asked.article.title,
    payTo: asked.article.writer.payTo,
    from,
    madeAt: asked.madeAt,
  }
  if (tip && newcomer?.open(tip, passage, article, toSignIn, release, signedIn))
    return
  if (!tip && asked.kind === 'tip' && newcomer && !signedIn) {
    const missed = () => newcomer.say({ line: passage, words: NO_PRICE_YET })
    newcomer.open(null, passage, article, missed, release, false, asked)
    return
  }
  release()
  toSignIn()
}
