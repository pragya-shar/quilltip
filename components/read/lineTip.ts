import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import type { TipController } from '@/hooks/read/payments'
import { paymentsStore } from '@/lib/payments/store'

/**
 * The controller of a line that was just chosen, until the engine has one
 * for it. The one that stands in for that moment offers a tip of $1. Where
 * this reader was just told why no tip can be sent on this article (their
 * money is spent, or this phone has no key), that is still so on another
 * line: it stays said, and no tip button is drawn for a moment. So does what
 * a signed-out reader's button states. Only for the same reader and article,
 * and never over the engine's own answer.
 */
export function useLineTip(
  tip: TipController,
  id: string,
  articleId: string
): TipController {
  const session = useSyncExternalStore(
    paymentsStore.subscribe,
    () => paymentsStore.get().session,
    () => null
  )
  const answered = useSyncExternalStore(
    paymentsStore.subscribe,
    () => id in paymentsStore.get().tips,
    () => false
  )
  const last = useRef<{
    session: string | null
    articleId: string
    tip: TipController
  } | null>(null)
  useEffect(() => {
    if (answered && tip.ready) last.current = { session, articleId, tip }
  }, [answered, tip, session, articleId])
  const known =
    !tip.ready &&
    !answered &&
    last.current?.session === session &&
    last.current.articleId === articleId
      ? last.current.tip
      : null
  return useMemo(() => {
    if (!known || !(known.unavailable || known.blocked === 'balance'))
      return tip
    const { unavailable, blocked, amount, signedOut } = known
    // Signed out, the price (or that there is none) is the same for every
    // line of the article: it has been said.
    if (unavailable === 'signed-out')
      return { ...tip, unavailable, blocked, amount, signedOut, ready: true }
    return { ...tip, unavailable, blocked, amount }
  }, [known, tip])
}
