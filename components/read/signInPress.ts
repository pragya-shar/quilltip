import { openSignIn } from '@/shell/signIn'
import type { Money } from '@/hooks/read/payments'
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
