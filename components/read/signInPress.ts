import { openSignIn } from '@/shell/signIn'
import type { Money } from '@/hooks/read/payments'
import type { FirstTipBar } from './firstTipKit'
import type { ChosenLine } from './LineEngine'
import type { IslandArticle } from './readModel'
import { saveReturnTop } from './returnLine'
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
  }
  if (tip && newcomer?.open(tip, passage, article, toSignIn, release, signedIn))
    return
  release()
  toSignIn()
}
