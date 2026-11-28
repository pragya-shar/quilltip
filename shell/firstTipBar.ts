import { useSyncExternalStore } from 'react'
import type { SignInIntent } from '@/lib/auth/intent'
import {
  FIRST_TIP_SHEET,
  firstTip,
  firstTipUnderWay,
  firstTipWriter,
  type FirstTipState,
} from './firstTip'
import { knownSheet, sheetStack } from './sheetStack'

/**
 * What the tip bar calls for a newcomer's first tip and for practice money
 * on a phone (the store is ./firstTip). Only a page with a tip bar loads
 * this module.
 */

const IDLE: FirstTipState = { phase: 'idle' }

/**
 * Opens the first-tip sheet for a signed-out tip press, or for a signed-in
 * passkey reader whose practice money never started (`signedIn`: the same
 * start, no passkey; its press asks for the gift). Returns false when the
 * passkey path is off or the intent is not a tip: the caller then opens
 * sign-in, exactly as before.
 */
export function openFirstTip(
  intent: SignInIntent | null | undefined,
  options: { signedIn?: boolean } = {}
): boolean {
  if (!firstTip.enabled() || !intent || intent.kind !== 'tip') return false
  if (!knownSheet(FIRST_TIP_SHEET)) return false
  return sheetStack.open(
    FIRST_TIP_SHEET,
    options.signedIn ? { intent, signedIn: true } : { intent }
  )
}

/** The first tip as this article's bar should show it. */
export function useFirstTip(articleId: string): FirstTipState {
  const current = useSyncExternalStore(
    firstTip.subscribe,
    firstTip.get,
    () => IDLE
  )
  return 'articleId' in current && current.articleId === articleId
    ? current
    : IDLE
}

let practiceRuns = 0

/**
 * A signed-in reader's tip press on a phone without the practice money's
 * key, while practice money covers the tip: no sheet and no prompt. The
 * bar shows "Sending $1" at once (`opening`); the newcomer package asks
 * the server for this browser's key, then hands the bar exactly this tip
 * (`ready`), or ends in `refused`. False when the path is off, the intent
 * is not a tip, or a first tip is already under way: the bar then sends
 * nothing from this press.
 */
export function tipFromPracticeHere(
  intent: SignInIntent | null | undefined
): boolean {
  if (!firstTip.enabled() || !intent || intent.kind !== 'tip') return false
  // A first tip under way is never replaced: this press sends nothing.
  if (firstTipUnderWay()) return false
  const id = `practice-here-${++practiceRuns}`
  firstTipWriter.set({
    phase: 'opening',
    id,
    articleId: intent.articleId,
    passage: intent.passage,
    amount: intent.amount,
    detail: '',
  })
  const refuse = () => {
    const now = firstTip.get()
    if (now.phase !== 'opening' || now.id !== id) return
    firstTipWriter.set({ phase: 'refused', id, articleId: intent.articleId })
  }
  Promise.all([
    import('@/components/newcomer/practiceHere'),
    import('@/components/newcomer/services'),
  ])
    .then(([here, services]) =>
      services
        .newcomerServices()
        .then((live) => here.tipFromPracticeHere(intent, live, { id }))
    )
    .catch(refuse)
  return true
}

let renewing = false
let lastRenewal = Number.NEGATIVE_INFINITY
/** One quiet renewal at most this often, however often it is asked. */
export const RENEW_EVERY_MS = 10 * 60_000

/**
 * Practice money's key on this phone, kept live out of sight. Call it when
 * the app opens for a signed-in reader and when Balance is read. If this
 * browser had the key and it has ended or ends within a day, the newcomer
 * package asks the server for a new one in the background: no sheet, no
 * prompt, no words. A refusal changes nothing now; the next press finds
 * it. A phone that never had the key is left to the sign-in and the press,
 * which say so once.
 */
export function renewPracticeKeyQuietly(now = Date.now()): void {
  if (!firstTip.enabled() || renewing || now - lastRenewal < RENEW_EVERY_MS)
    return
  renewing = true
  lastRenewal = now
  Promise.all([
    import('@/components/newcomer/practiceHere'),
    import('@/components/newcomer/services'),
  ])
    .then(([here, services]) =>
      services.newcomerServices().then((live) => here.renewQuietly(live))
    )
    .catch(() => {
      // Nothing to say: the press is the fallback.
    })
    .finally(() => {
      renewing = false
    })
}

/** For tests: forget the last quiet renewal. */
export function resetQuietRenewal() {
  renewing = false
  lastRenewal = Number.NEGATIVE_INFINITY
}
