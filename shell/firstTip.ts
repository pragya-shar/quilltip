import type { IntentAmount, IntentPassage } from '@/lib/auth/intent'

/**
 * A newcomer's first tip: a signed-out press on "Tip this line $1" that
 * makes an account with a passkey and sends that tip. This module is the
 * first tip's store. Every page loads it (the balance hides its figure
 * while a first tip is under way), so it imports nothing; what the tip bar
 * calls lives in ./firstTipBar.
 *
 * 1. The tip bar's signed-out tip press calls `openFirstTip(intent)` with
 *    the intent it built for sign-in. False: the path is off, or the
 *    intent is not a tip; the bar then opens sign-in as before.
 * 2. After the system prompt the sheet closes and the bar reads this
 *    store (`useFirstTip(articleId)`, in ./firstTipBar):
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
 *
 * The flow itself (components/newcomer/flow.ts) loads with the sheet and
 * writes here; nothing else does.
 */

export const FIRST_TIP_SHEET = 'first-tip'

/** How long a `ready` tip waits for a bar to take it (the store's wait;
 * the bar keeps no timer of its own). */
export const READY_WAIT_MS = 10_000

/** From this long after the passkey, the wait says so. */
export const SLOW_AFTER_MS = 8_000

/** A handed tip the bar never settles stops holding the figures. */
export const HANDED_LIMIT_MS = 30_000

/** The backstop for a tip still opening: past the flow's own 30 s end, the
 * store ends it, so the figures are never held for ever. */
export const OPENING_LIMIT_MS = 45_000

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
let handedTimer: ReturnType<typeof setTimeout> | null = null
/** Ends a `ready` no bar takes, and an `opening` past its backstop. */
let untakenTimer: ReturnType<typeof setTimeout> | null = null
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
  /** The bar takes the `ready` tip to send it through its controller.
   * False when it is no longer there to take (the store let it go): the
   * bar then sends nothing. */
  handed(id: string): boolean {
    if (state.phase !== 'ready' || state.id !== id) return false
    if (untakenTimer) clearTimeout(untakenTimer)
    untakenTimer = null
    state = { phase: 'handed', id, articleId: state.articleId }
    emit()
    if (handedTimer) clearTimeout(handedTimer)
    handedTimer = setTimeout(() => firstTip.settled(id), HANDED_LIMIT_MS)
    return true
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

/** Only the flow writes the state (components/newcomer/flow.ts). The store
 * owns the wait for a bar: a `ready` that no bar takes within READY_WAIT_MS
 * (the reader left the article), and an `opening` past OPENING_LIMIT_MS,
 * end as `refused`: nothing was sent, the bar says so, and the figures show
 * again. */
export const firstTipWriter = {
  set(next: FirstTipState) {
    const before = state
    state = next
    emit()
    // The same tip in the same phase (its words changed): the clock runs on.
    if (
      before.phase === next.phase &&
      'id' in before &&
      'id' in next &&
      before.id === next.id
    )
      return
    if (untakenTimer) clearTimeout(untakenTimer)
    untakenTimer = null
    if (next.phase !== 'ready' && next.phase !== 'opening') return
    const { id, phase, articleId } = next
    untakenTimer = setTimeout(
      () => {
        untakenTimer = null
        if (state.phase !== phase || !('id' in state) || state.id !== id) return
        // Nothing was sent: the bar says so, as for any refusal.
        state = { phase: 'refused', id, articleId }
        emit()
      },
      phase === 'ready' ? READY_WAIT_MS : OPENING_LIMIT_MS
    )
  },
}
