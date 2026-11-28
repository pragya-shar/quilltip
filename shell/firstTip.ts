import { useSyncExternalStore } from 'react'
import type {
  IntentAmount,
  IntentPassage,
  SignInIntent,
} from '@/lib/auth/intent'
import { knownSheet, sheetStack } from './sheetStack'

/**
 * A newcomer's first tip: a signed-out press on "Tip this line $1" that
 * makes an account with a passkey and sends that tip. This module is the
 * seam between the tip bar and the first-tip sheet, and it is in every
 * article's first load, so it imports only the sheet stack.
 *
 * 1. The tip bar's signed-out tip press calls `openFirstTip(intent)` with
 *    the intent it built for sign-in. False: the path is off, or the
 *    intent is not a tip; the bar then opens sign-in as before.
 * 2. After the system prompt the sheet closes and the bar reads this
 *    store (`useFirstTip(articleId)`):
 *    - `opening`: the tip is taken, not sent. The bar shows "Sending $1"
 *      with `detail` under it; the chosen line shows its band; no count,
 *      balance, mark or row changes.
 *    - `ready`: the account is open and can tip. The bar sends exactly
 *      this tip once through its own controller, when that controller is
 *      ready for the new session, then calls `firstTip.handed(id)`. From
 *      there its own phases (sending, sent, the line's mark) are the
 *      moment. Not ready within READY_WAIT_MS: it drops the tip, as an
 *      early press that waited too long, and calls `firstTip.dropped(id)`.
 *      Then `handed` until the bar calls `firstTip.settled(id)` on Sent or
 *      a refusal: the account's figures stay hidden until then.
 *    - `refused`: nothing was sent; the sheet says why.
 * 3. `resumable`: an account was made but the reader stopped before the
 *    tip (the two-step path's "Not now"). The bar's next tip press calls
 *    `openFirstTip` first, which opens the sheet where they stopped.
 *
 * The flow itself (components/newcomer/flow.ts) loads with the sheet and
 * writes here; nothing else does.
 */

export const FIRST_TIP_SHEET = 'first-tip'

/** How long the bar waits for its controller after `ready`. */
export const READY_WAIT_MS = 10_000

/** From this long after the passkey, the wait says so. */
export const SLOW_AFTER_MS = 8_000

/** A handed tip the bar never settles stops holding the figures. */
export const HANDED_LIMIT_MS = 30_000

export type FirstTipState =
  | { phase: 'idle' }
  | {
      phase: 'opening'
      id: string
      articleId: string
      passage: IntentPassage | null
      amount: IntentAmount
      /** The words under "Sending $1". */
      detail: string
    }
  | {
      phase: 'ready'
      id: string
      articleId: string
      passage: IntentPassage | null
      amount: IntentAmount
      /** One sentence the bar shows with the Sent result, once. */
      note?: string
    }
  /** The bar took it and its controller is sending: still not accepted,
   * so no figure moves yet. Settled by the bar on acceptance or refusal
   * (`firstTip.settled`), or after HANDED_LIMIT_MS at the latest. */
  | { phase: 'handed'; id: string; articleId: string }
  | { phase: 'refused'; id: string; articleId: string }

type Listener = () => void

const IDLE: FirstTipState = { phase: 'idle' }
let state: FirstTipState = IDLE
let resumable = false
let handedTimer: ReturnType<typeof setTimeout> | null = null
const listeners = new Set<Listener>()
const emit = () => listeners.forEach((listener) => listener())

/**
 * Switched on by the build (`NEXT_PUBLIC_FIRST_TIP=passkey`); a page or a
 * fixture may switch it on or off before any press.
 */
let enabled = process.env.NEXT_PUBLIC_FIRST_TIP === 'passkey'

/** What the bar and the flow call. */
export const firstTip = {
  get: (): FirstTipState => state,
  subscribe(listener: Listener) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
  /** The bar took the `ready` tip and sends it through its controller. */
  handed(id: string) {
    if (state.phase !== 'ready' || state.id !== id) return
    state = { phase: 'handed', id, articleId: state.articleId }
    resumable = false
    emit()
    if (handedTimer) clearTimeout(handedTimer)
    handedTimer = setTimeout(() => firstTip.settled(id), HANDED_LIMIT_MS)
  },
  /** The bar's controller accepted it (Sent) or refused it. */
  settled(id: string) {
    if (state.phase !== 'handed' || state.id !== id) return
    if (handedTimer) clearTimeout(handedTimer)
    handedTimer = null
    state = IDLE
    emit()
  },
  /** The bar could not send it (its controller never became ready): it
   * says nothing was sent, in its own words. */
  dropped(id: string) {
    if (state.phase !== 'ready' || state.id !== id) return
    state = IDLE
    emit()
  },
  /** Whether the next tip press should go to the sheet first. */
  resumable: () => resumable,
  /** For pages and fixtures: switch the path on or off. */
  setEnabled(on: boolean) {
    enabled = on
  },
  enabled: () => enabled,
}

/** Whether figures must wait: a first tip is on its way, not accepted. */
export function firstTipUnderWay(): boolean {
  const phase = state.phase
  return phase === 'opening' || phase === 'ready' || phase === 'handed'
}

/** Only the flow writes the state (components/newcomer/flow.ts). */
export const firstTipWriter = {
  set(next: FirstTipState) {
    state = next
    emit()
  },
  setResumable(on: boolean) {
    resumable = on
  },
}

/**
 * Opens the first-tip sheet for a signed-out tip press. Returns false
 * when the passkey path is off or the intent is not a tip: the caller
 * then opens sign-in, exactly as before.
 */
export function openFirstTip(intent: SignInIntent | null | undefined): boolean {
  if (!enabled || !intent || intent.kind !== 'tip') return false
  if (!knownSheet(FIRST_TIP_SHEET)) return false
  return sheetStack.open(FIRST_TIP_SHEET, { intent })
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
 * (`ready`), or ends in `refused`. False when the path is off or the
 * intent is not a tip: the caller goes on as before.
 */
export function tipFromPracticeHere(
  intent: SignInIntent | null | undefined
): boolean {
  if (!enabled || !intent || intent.kind !== 'tip') return false
  const id = `practice-here-${++practiceRuns}`
  state = {
    phase: 'opening',
    id,
    articleId: intent.articleId,
    passage: intent.passage,
    amount: intent.amount,
    detail: '',
  }
  emit()
  const refuse = () => {
    if (state.phase !== 'opening' || state.id !== id) return
    state = { phase: 'refused', id, articleId: intent.articleId }
    emit()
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
  if (!enabled || renewing || now - lastRenewal < RENEW_EVERY_MS) return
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
