import type { SignInIntent } from '@/lib/auth/intent'
import { paymentsStore } from '@/lib/payments/store'
import {
  FIRST_TIP_SHEET,
  firstTip,
  firstTipUnderWay,
  firstTipWriter,
} from './firstTip'
import { firstTipTitle } from '@/components/newcomer/title'
import { knownSheet, sheetStack } from './sheetStack'

/**
 * What the tip bar calls for a newcomer's first tip and for practice money
 * on a phone (the store is ./firstTip). Only a page with a tip bar loads
 * this module.
 */

/**
 * Opens the first-tip sheet for a signed-out tip press, or for a signed-in
 * passkey reader whose practice money never started (`signedIn`: the same
 * start, no passkey; its press asks for the gift). Returns false when the
 * passkey path is off or the intent is not a tip: the caller then opens
 * sign-in, exactly as before.
 */
export function openFirstTip(
  intent: SignInIntent | null | undefined,
  options: {
    signedIn?: boolean
    anchor?: string | null
    /** The article's title, so the sheet can name this tip later. */
    articleTitle?: string
  } = {}
): boolean {
  if (!firstTip.enabled() || !intent || intent.kind !== 'tip') return false
  if (!knownSheet(FIRST_TIP_SHEET)) return false
  const title = firstTipTitle(intent)
  return sheetStack.open(FIRST_TIP_SHEET, {
    intent,
    title,
    ...(options.signedIn ? { signedIn: true } : {}),
    // The line's own anchor (`s-{p}-{k}`), so a link opens on this line.
    ...(options.anchor ? { anchor: options.anchor } : {}),
    ...(options.articleTitle ? { articleTitle: options.articleTitle } : {}),
  })
}

export { useFirstTip } from './firstTipState'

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
  // The reader who pressed, read now: the bar sends only from them.
  paymentsStore.readSession()
  const user = paymentsStore.get().session?.split('|')[0] ?? null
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
        .then((live) => here.tipFromPracticeHere(intent, live, { id, user }))
    )
    .catch(refuse)
  return true
}

/** The last quiet renewal of each reader (the session pair), so readers
 * taking turns on one page never reset each other's wait: A, then B, then
 * A again waits A's own ten minutes. Bounded: the oldest goes first. */
const renewals = new Map<string, { renewing: boolean; at: number }>()
/** How many readers' last renewals are kept. */
export const RENEWALS_KEPT = 8
/** One quiet renewal at most this often for each reader, however often it
 * is asked. */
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
  if (!firstTip.enabled()) return
  paymentsStore.readSession()
  const reader = paymentsStore.get().session ?? ''
  const last = renewals.get(reader)
  if (last && (last.renewing || now - last.at < RENEW_EVERY_MS)) return
  const mine = { renewing: true, at: now }
  // Kept newest last; the oldest reader's entry goes when there are too
  // many.
  renewals.delete(reader)
  renewals.set(reader, mine)
  while (renewals.size > RENEWALS_KEPT)
    renewals.delete(renewals.keys().next().value as string)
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
      mine.renewing = false
    })
}

/** Forget the last quiet renewals (sign-out; tests). */
export function resetQuietRenewal() {
  renewals.clear()
}
