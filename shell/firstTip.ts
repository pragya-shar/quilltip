import {
  IDLE,
  firstTipState,
  firstTipUnderWay,
  type FirstTipState,
} from './firstTipState'
import { figureHold } from './figureHold'
import { paymentsStore } from '@/lib/payments/store'
import { showToast } from '@/system/toast'
import { firstTipEndNotice } from './firstTipWords'
import { declareSheets } from './declareLater'
import { sheets as newcomerSheets } from './sheets/newcomer'

export { firstTipUnderWay, type FirstTipState }

/** From the press that makes a passkey until the tip is under way. */
let pressing = false
/** Article bars that can say a first tip's end now (their hand-off is
 * mounted). */
let listening = 0

/** Set on the root when an end was said on no bar: the next article bar
 * takes its part and says it once (then clears it). */
export const FIRST_TIP_END_ATTR = 'data-first-tip-end'

/**
 * A first tip the store let go unsent, with no bar to say it (the reader is
 * on Today, Search or Balance): the shell's notice says it now, and the next
 * article bar says it once (the root's mark, which holds nothing else). One
 * notice per end: a bar listening at that moment says it instead.
 */
function endedUnsaid(state: FirstTipState) {
  if (listening > 0 || state.phase !== 'refused' || !state.about) return
  showToast({
    ...firstTipEndNotice(state.about, !!state.unconfirmed),
    tone: 'info',
  })
  if (typeof document !== 'undefined')
    document.documentElement.setAttribute(FIRST_TIP_END_ATTR, '')
}

/** The reader this page's session is signed in as now, or null. */
const reader = () => paymentsStore.get().session?.split('|')[0] ?? null

/** The reader when the store's end was written: it is said to that reader
 * only. Undefined while the store holds no end. */
let endReader: string | null | undefined

/** The end leaves the store (sign-out, a new press, the bar's next tip):
 * the root's mark goes with it. Another reader on this page (a sign-in in
 * another tab) is never told of this reader's tip: the end is let go. */
function keepEnd(next: FirstTipState) {
  if (next.phase === 'refused' && next.notSent) {
    paymentsStore.readSession()
    endReader = reader()
    return
  }
  endReader = undefined
  if (typeof document !== 'undefined')
    document.documentElement.removeAttribute(FIRST_TIP_END_ATTR)
}
paymentsStore.subscribe(() => {
  if (endReader !== undefined && reader() !== endReader) set(IDLE)
})
let pressChanged: () => void = () => {}

// The first-tip sheet is declared with the first tip's code, so no page's
// first load carries it.
declareSheets(newcomerSheets)

// The balance figures, and the bar's account slot, wait from the press of
// "Create a passkey and tip $1" while a first tip is on its way.
figureHold.plug(
  () => pressing || firstTipUnderWay(),
  (listener) => {
    pressChanged = listener
    return firstTipState.subscribe(listener)
  }
)

/**
 * A newcomer's first tip: a signed-out press on "Tip this line $1" that
 * makes an account with a passkey and sends that tip. This module is the
 * first tip's store: the rules that change its state. The state itself and
 * the switch are in ./firstTipState, which a page's first load may hold;
 * this module loads with the first tip. What the tip bar calls lives in
 * ./firstTipBar.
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
export const READY_WAIT_MS = 30_000

/** From this long after the passkey, the wait says so. */
export const SLOW_AFTER_MS = 8_000

/** A handed tip the bar never settles stops holding the figures: a
 * backstop past the bar's own outcome (which may check for minutes), so
 * the figure never shows before Sent while the bar is still sending. */
export const HANDED_LIMIT_MS = 5 * 60_000

/** The backstop for a tip still opening whose flow went quiet: the flow
 * says it is alive while it waits (`firstTipWriter.alive`), so only an
 * opening that nothing is working on ends here. */
export const OPENING_LIMIT_MS = 45_000

let handedTimer: ReturnType<typeof setTimeout> | null = null
/** Ends a `ready` no bar takes, and an `opening` past its backstop. */
let untakenTimer: ReturnType<typeof setTimeout> | null = null
function set(next: FirstTipState) {
  keepEnd(next)
  firstTipState.write(next)
}

/** What the bar and the flow call. */
export const firstTip = {
  get: firstTipState.get,
  subscribe: firstTipState.subscribe,
  /** The bar takes the `ready` tip to send it through its controller.
   * False when it is no longer there to take (the store let it go): the
   * bar then sends nothing. */
  handed(id: string): boolean {
    const state = firstTipState.get()
    if (state.phase !== 'ready' || state.id !== id) return false
    if (untakenTimer) clearTimeout(untakenTimer)
    untakenTimer = null
    set({
      phase: 'handed',
      id,
      articleId: state.articleId,
      ...(state.detail ? { detail: state.detail } : {}),
      ...(state.about ? { about: state.about } : {}),
    })
    if (handedTimer) clearTimeout(handedTimer)
    handedTimer = setTimeout(() => firstTip.settled(id), HANDED_LIMIT_MS)
    return true
  },
  /** The signer refused the handed tip at its press's price (the price
   * moved since the press): nothing was signed. It ends as not sent, and
   * the account stays ready for an ordinary press at the new price. */
  notSigned(id: string) {
    const state = firstTipState.get()
    if (state.phase !== 'handed' || state.id !== id) return
    if (handedTimer) clearTimeout(handedTimer)
    handedTimer = null
    set({
      phase: 'refused',
      id,
      articleId: state.articleId,
      notSent: true,
      unconfirmed: true,
      ...(state.about ? { about: state.about } : {}),
    })
  },
  /** The bar's controller accepted it (Sent) or refused it. */
  settled(id: string) {
    const state = firstTipState.get()
    if (state.phase !== 'handed' || state.id !== id) return
    if (handedTimer) clearTimeout(handedTimer)
    handedTimer = null
    set(IDLE)
  },
  /** Tipping is off on the bar (a final refusal, or the price pause)
   * before the tip was taken: it ends now, unsent, as the bar says. Never
   * once taken: a tip the bar is sending is not ended here. */
  endedOff(id: string) {
    const state = firstTipState.get()
    if (
      (state.phase !== 'opening' && state.phase !== 'ready') ||
      state.id !== id
    )
      return
    if (untakenTimer) clearTimeout(untakenTimer)
    untakenTimer = null
    set({
      phase: 'refused',
      id,
      articleId: state.articleId,
      notSent: true,
      // Nothing was signed: said as "The tip was not sent. You were not
      // charged.", whether the account was still opening (it may not be
      // known to have opened) or ready.
      unconfirmed: true,
      ...(state.about ? { about: state.about } : {}),
    })
  },
  /** The bar could not send it (another line, another user's session):
   * nothing was sent, and the bar says so. */
  dropped(id: string) {
    const state = firstTipState.get()
    if (state.phase !== 'ready' || state.id !== id) return
    if (untakenTimer) clearTimeout(untakenTimer)
    untakenTimer = null
    set({
      phase: 'refused',
      id,
      articleId: state.articleId,
      notSent: true,
      ...(state.about ? { about: state.about } : {}),
    })
  },
  /** The bar sent a tip: an earlier first tip's "not sent" end for this
   * reader is over, so no bar says it again. */
  tipSent() {
    const state = firstTipState.get()
    if (state.phase !== 'refused' || !state.notSent) return
    if (!firstTip.endIsForReader()) return
    set(IDLE)
  },
  /** Whether the store's end is this page's reader's to hear (the reader
   * it was written for): another reader is never told of it. */
  endIsForReader(): boolean {
    return endReader === undefined || reader() === endReader
  },
  /** An article bar that can say an end is mounted; the returned function
   * says it is gone. */
  listen(): () => void {
    listening += 1
    let gone = false
    return () => {
      if (gone) return
      gone = true
      listening -= 1
    }
  },
  /** For pages and fixtures: switch the path on or off. */
  setEnabled: firstTipState.setEnabled,
  enabled: firstTipState.enabled,
}

/** Only the flow writes the state (components/newcomer/flow.ts). The store
 * owns the wait for a bar: a `ready` that no bar takes within READY_WAIT_MS
 * (the reader left the article), and an `opening` past OPENING_LIMIT_MS,
 * end as `refused`: nothing was sent, the bar says so, and the figures show
 * again. */
export const firstTipWriter = {
  /** The press that makes a passkey (true) and its end, either way. */
  pressing(on: boolean) {
    if (pressing === on) return
    pressing = on
    pressChanged()
  },
  /** The flow still works on this opening: its backstop starts again. */
  alive(id: string) {
    const state = firstTipState.get()
    if (state.phase !== 'opening' || state.id !== id) return
    armUntaken(state)
  },
  set(next: FirstTipState) {
    const before = firstTipState.get()
    set(next)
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
    armUntaken(next)
  },
}

function armUntaken(
  next: Extract<FirstTipState, { phase: 'ready' | 'opening' }>
) {
  if (untakenTimer) clearTimeout(untakenTimer)
  const { id, phase, articleId, about } = next
  untakenTimer = setTimeout(
    () => {
      untakenTimer = null
      const state = firstTipState.get()
      if (state.phase !== phase || !('id' in state) || state.id !== id) return
      // Nothing was sent: the bar says so, as for any refusal.
      set({
        phase: 'refused',
        id,
        articleId,
        notSent: true,
        ...(phase === 'opening' ? { unconfirmed: true as const } : {}),
        ...(about ? { about } : {}),
      })
      endedUnsaid(firstTipState.get())
    },
    phase === 'ready' ? READY_WAIT_MS : OPENING_LIMIT_MS
  )
}
