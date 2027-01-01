'use client'

/**
 * Operations on `paymentsStore` used only by the engine, the payments
 * runtime and Pocket surfaces (`components/payments/PaymentsEngine`,
 * `lib/payments/runtime`, `components/pocket/*`). Kept in its own module so
 * none of this code enters a page's first load (`scripts/perf/first-load.ts`
 * forbids every `lib/payments` module beyond `store` and `types` there).
 *
 * Shares the store's single state and subscriber set (`paymentsStore`) and
 * keeps the single tap-expiry timer map (`tapTimers`) together with
 * `dropLate`, `queueTap`, `unregister` and `takeTap`.
 */
import { pressAge } from './crossedPress'
import { clocksNow } from './firstTipRequest'
import {
  idsOf,
  pageOutbox,
  pressedOn,
  waitsForReader,
  type OutboxEntry,
} from './outbox'
import { pageLoad } from './pageLoad'
import { mayBecomeTip, walletChangeOnly } from './pressAfterResult'
import { reservedTips } from './reservedTips'
import {
  CLEARED,
  TAP_WAIT_MS,
  paymentsStore,
  readerOf,
  requestEngine,
  tapsOf,
  type PaymentsState,
  type QueuedTap,
  type TipRegistration,
} from './store'
import type { RequestClocks } from './types'

/** The pair the server answered for: `<userId>|<sessionId>`. */
export function pairOf(userId: string, sessionId: string): string {
  return `${userId}|${sessionId}`
}

/**
 * Whether the engine answering for `pair` (null: no one signed in) may
 * publish, send and take taps now. Signed in: the store is claimed for that
 * pair and the session token names it. Otherwise only for no one.
 */
export function bindingHolds(s: PaymentsState, pair: string | null): boolean {
  if (s.auth !== 'signed-in') return pair === null
  return pair !== null && s.owner === pair && s.session === pair
}

const tapTimers = new Map<string, ReturnType<typeof setTimeout>>()

/** The press may be sent: no tip of its reader was on its way when it was
 * made, or is now (lib/payments/pressAfterResult.ts). */
const maySend = ({ pair, at }: QueuedTap) =>
  mayBecomeTip(readerOf(pair) ?? '', at)

/** What a control says of a tap that was not sent (`missedTaps`). */
const missedFor = (tap: QueuedTap): true | 'earlier' | 'wallet' => {
  if (maySend(tap)) return true
  const reader = readerOf(tap.pair)
  return reader && walletChangeOnly(reader, tap.at, '', '')
    ? 'wallet'
    : 'earlier'
}

/** Drops a queued tap that may not be sent any more (it waited past
 * `TAP_WAIT_MS`, say), and marks it missed. */
function dropLate(id: string, requestId: string) {
  const current = paymentsStore.get()
  const tap = current.queuedTaps[id]
  if (!tap || tap.requestId !== requestId) return
  tapTimers.delete(id)
  const { [id]: _late, ...queuedTaps } = current.queuedTaps
  paymentsStore.set({
    queuedTaps,
    missedTaps: { ...current.missedTaps, [id]: missedFor(tap) },
  })
}

/** No press made before now is taken by an engine that is ready later, on a
 * tip control or on Send. Each of them says so (`missedTaps`, `missedSends`). */
function letGoPresses() {
  const { queuedTaps, waitingSends } = paymentsStore.get()
  for (const [id, tap] of Object.entries(queuedTaps))
    dropLate(id, tap.requestId)
  if (waitingSends.length) paymentsStore.set({ waitingSends: [] })
}

/** The page was put away, or came back. */
pageLoad.subscribe(() => {
  letGoPresses()
  // Every tip of the last load is only asked about from now on.
  forgetMissedSends()
})

/**
 * The presses on Send that no engine has taken yet (`waitingSends`), each with
 * the pair and the clocks of its call and the timer of its limit. One that
 * leaves the store in any other way than `takeWaiting` sent nothing, and this
 * is said (`missedSends`): its limit, a balance that takes no tips, a new
 * session, or everything of a reader cleared.
 */
const sends = new Map<
  string,
  {
    pair: string | null
    called: RequestClocks & { steady: number }
    timer: ReturnType<typeof setTimeout>
  }
>()
type Missed = PaymentsState['missedSends']
/** The tips whose last press on Send sent nothing, and whose they are (a user
 * id). The store says them while that reader is here. While nobody is, they
 * wait here; with another account they are gone. */
let missedOf: string | null = null
let missedTips: Missed = {}

function forgetMissedSends() {
  if (missedOf === null) return
  missedOf = null
  missedTips = {}
  paymentsStore.set({ missedSends: missedTips })
}

/** The reader who is here: nobody on a signed-out page. */
const readerHere = ({ auth, session }: PaymentsState) =>
  auth === 'signed-out' ? null : readerOf(session)

/** Nothing of a press on Send was written. Said while the tip still waits for
 * the reader who made it in `pair`, and only to them: read again now, for one
 * that has ended, or that another page has, has no Send any more. It is said
 * by the id the tip has now, which can be newer than the press
 * (`followMissed`). */
function missSending(requestId: string, pair: string | null) {
  const current = paymentsStore.get()
  const reader = readerOf(pair)
  const here = readerHere(current)
  if (!pair || !reader || (here !== null && here !== reader)) return
  const mark = pageLoad.mark()
  const waits = pageOutbox()
    .list(reader)
    .find(
      (entry) =>
        idsOf(entry).includes(requestId) &&
        pressedOn(entry, mark) &&
        waitsForReader(entry, (here && current.session) || pair)
    )
  if (!waits) return
  missedTips = {
    ...(missedOf === reader ? missedTips : {}),
    [waits.requestId]: true,
  }
  missedOf = reader
  if (here) paymentsStore.set({ missedSends: missedTips })
}

/** A tip that waits can get another id: a prepare from before it was laid back
 * answers late. What is said of its last press goes with it. */
function followMissed() {
  if (missedOf === null) return
  const next = { ...missedTips }
  let moved = false
  for (const entry of pageOutbox().list(missedOf)) {
    const { requestId } = entry
    const said = idsOf(entry).filter((id) => id !== requestId && id in next)
    if (!said.length) continue
    for (const id of said) delete next[id]
    next[requestId] = true
    moved = true
  }
  if (!moved) return
  missedTips = next
  if (readerHere(paymentsStore.get()) === missedOf)
    paymentsStore.set({ missedSends: missedTips })
}

/** A press on Send was written: what was said of an earlier one goes, under
 * each id that the tip has had. */
function wroteWaiting(entry: OutboxEntry) {
  const ids = idsOf(entry)
  if (missedOf !== entry.userId || !ids.some((id) => id in missedTips)) return
  missedTips = Object.fromEntries(
    Object.entries(missedTips).filter(([id]) => !ids.includes(id))
  )
  if (readerHere(paymentsStore.get()) === missedOf)
    paymentsStore.set({ missedSends: missedTips })
}

const NOTHING_MISSED: Missed = {}
paymentsStore.subscribe(() => {
  if (missedOf !== null) {
    const here = readerHere(paymentsStore.get())
    const said = here === missedOf ? missedTips : NOTHING_MISSED
    if (here !== null && here !== missedOf) forgetMissedSends()
    else if (paymentsStore.get().missedSends !== said)
      paymentsStore.set({ missedSends: said })
  }
  for (const [requestId, { pair, timer }] of sends) {
    const { waitingSends } = paymentsStore.get()
    if (waitingSends.some((send) => send.requestId === requestId)) continue
    clearTimeout(timer)
    sends.delete(requestId)
    missSending(requestId, pair)
  }
})

/** A signed-out visitor's tip control needs the engine for its amounts. */
function wantPublic() {
  const current = paymentsStore.get()
  if (
    current.auth === 'signed-out' &&
    Object.keys(current.registrations).length
  )
    requestEngine()
}

export const paymentsActions = {
  /**
   * Whether the engine answering for `pair` may send now: the token is read
   * again first, so a change no event announced is seen.
   */
  bound(pair: string | null): boolean {
    paymentsStore.readSession()
    return bindingHolds(paymentsStore.get(), pair)
  },
  /**
   * The engine is about to publish figures for the pair the server answered
   * for. Anything held for another pair goes first; taps, and presses on
   * Send, stay only when they were made in this pair's session.
   */
  claim(owner: string) {
    const current = paymentsStore.get()
    if (current.owner === owner) return
    const queuedTaps = tapsOf(owner)
    paymentsStore.set({
      ...CLEARED,
      queuedTaps,
      missedTaps: current.owner === null ? current.missedTaps : {},
      // A new list: the engine looks at it again, now that it is bound.
      waitingSends: current.waitingSends.filter(({ pair }) => pair === owner),
      owner,
    })
  },
  /** Adds or updates a control; its computed controller stays. */
  register(id: string, registration: TipRegistration) {
    const current = paymentsStore.get()
    paymentsStore.set({
      registrations: { ...current.registrations, [id]: registration },
    })
    wantPublic()
  },
  unregister(id: string) {
    const current = paymentsStore.get()
    const { [id]: _gone, ...rest } = current.registrations
    const { [id]: _tip, ...tips } = current.tips
    const { [id]: _tap, ...queuedTaps } = current.queuedTaps
    const { [id]: _missed, ...missedTaps } = current.missedTaps
    clearTimeout(tapTimers.get(id))
    tapTimers.delete(id)
    paymentsStore.set({ registrations: rest, tips, queuedTaps, missedTaps })
  },
  /**
   * Queues a press once per control; the engine takes it when ready, within
   * `TAP_WAIT_MS`. A second press while one waits does nothing. One made
   * while a tip of this reader is on its way is not kept: nothing was sent.
   */
  queueTap(id: string, tap: QueuedTap) {
    const current = paymentsStore.get()
    if (id in current.queuedTaps) return
    if (!maySend(tap)) {
      paymentsActions.missTap(id, tap)
      requestEngine()
      return
    }
    const { [id]: _missed, ...missedTaps } = current.missedTaps
    paymentsStore.set({
      queuedTaps: { ...current.queuedTaps, [id]: tap },
      missedTaps,
    })
    clearTimeout(tapTimers.get(id))
    tapTimers.set(
      id,
      setTimeout(
        () => dropLate(id, tap.requestId),
        Math.max(0, tap.at + TAP_WAIT_MS - Date.now())
      )
    )
    requestEngine()
  },
  /**
   * Takes a queued tap once, for the engine answering for `pair`, when a
   * control is ready: only while the binding holds (the token is read again
   * first) and only a tap made in that pair's session; one made in another
   * is dropped. A late one is dropped and marked missed (a timer can run
   * late in a hidden tab), and so is one made before the last tip's end.
   */
  takeTap(id: string, pair: string | null): QueuedTap | undefined {
    if (!paymentsActions.bound(pair)) return undefined
    const current = paymentsStore.get()
    const tap = current.queuedTaps[id]
    if (!tap) return undefined
    if (tap.pair !== pair) {
      clearTimeout(tapTimers.get(id))
      tapTimers.delete(id)
      const { [id]: _other, ...rest } = current.queuedTaps
      paymentsStore.set({ queuedTaps: rest })
      return undefined
    }
    if (Date.now() - tap.at > TAP_WAIT_MS || !maySend(tap)) {
      clearTimeout(tapTimers.get(id))
      tapTimers.delete(id)
      dropLate(id, tap.requestId)
      return undefined
    }
    clearTimeout(tapTimers.get(id))
    tapTimers.delete(id)
    const { [id]: _taken, ...rest } = current.queuedTaps
    paymentsStore.set({ queuedTaps: rest })
    return tap
  },
  /** A tap was not kept, or taken and not sent (its amount is not offered):
   * the control says so until its next press. */
  missTap(id: string, tap: QueuedTap) {
    const current = paymentsStore.get()
    paymentsStore.set({
      missedTaps: { ...current.missedTaps, [id]: missedFor(tap) },
    })
  },
  /** A press on this control was let go before anything of it was written: the
   * control says so, while the reader who made it in `pair` is here. */
  missSend(id: string, pair: string, why: true | 'earlier') {
    const current = paymentsStore.get()
    if (!(id in current.registrations)) return
    if (readerOf(current.session) !== readerOf(pair)) return
    paymentsStore.set({ missedTaps: { ...current.missedTaps, [id]: why } })
  },
  /**
   * The reader pressed Send on a tip kept waiting through an account switch:
   * the engine sends it once, if the session still names them. `down`: when
   * the finger went down, where the button noted it. Each press ends in one of
   * two ways: its tip is written to be sent, or `missedSends` names it, until
   * the next press. One that waits for the engine does so for `TAP_WAIT_MS`,
   * and one that is taken for its load's lock (publishTip.ts); pressed again
   * meanwhile, it is the same press.
   */
  sendWaiting(requestId: string, down?: RequestClocks) {
    const same = (tip: { requestId: string }) => tip.requestId === requestId
    if (sends.has(requestId) || reservedTips().some(same)) return
    // The pair the token names at this press, read now.
    paymentsStore.readSession()
    const { session: pair, waitingSends, missedSends } = paymentsStore.get()
    const { [requestId]: _missed, ...missed } = missedSends
    if (missedOf !== null && missedOf === readerOf(pair)) missedTips = missed
    const called = clocksNow()
    sends.set(requestId, {
      pair,
      called,
      timer: setTimeout(() => {
        const now = paymentsStore.get().waitingSends
        paymentsStore.set({ waitingSends: now.filter((send) => !same(send)) })
      }, TAP_WAIT_MS),
    })
    paymentsStore.set({
      waitingSends: [
        ...waitingSends,
        { requestId, pair, down: down ?? called },
      ],
      missedSends: missed,
    })
    requestEngine()
  },
  /**
   * Takes the presses on Send, for the engine answering for `pair`; null: the
   * balance takes no tips. Only those made in that pair's session, and none
   * past its limit (a timer can run late in a hidden tab). The others sent
   * nothing. While the binding does not hold, none is taken and none is ended:
   * the page can be in a new session of its reader that the server has not
   * answered yet, with Send still there (`holdFigures`), so a press waits for
   * `claim`, and no longer than its own limit.
   */
  takeWaiting(pair: string | null): PaymentsState['waitingSends'] {
    if (pair !== null && !paymentsActions.bound(pair)) return []
    const now = clocksNow()
    const taken = paymentsStore.get().waitingSends.filter((send) => {
      const kept = sends.get(send.requestId)
      if (pair === null || send.pair !== pair || !kept) return false
      return pressAge(kept.called, now) <= TAP_WAIT_MS
    })
    for (const { requestId } of taken) {
      clearTimeout(sends.get(requestId)!.timer)
      sends.delete(requestId)
    }
    paymentsStore.set({ waitingSends: [] })
    return taken
  },
  /** A press on Send was taken, and nothing of it was written. */
  missWaiting: missSending,
  /** The reader linked another wallet: what they pressed before was for the
   * balance of the last one, in whichever of their sessions it was made. */
  letGoPresses,
  wroteWaiting,
  /** The outbox changed (`missedSends` names each tip by the id it has now). */
  followMissed,
  /** The control was pressed again: it no longer says nothing was sent. */
  clearMissed(id: string) {
    const current = paymentsStore.get()
    if (!(id in current.missedTaps)) return
    const { [id]: _missed, ...missedTaps } = current.missedTaps
    paymentsStore.set({ missedTaps })
  },
  watch(kind: 'reader' | 'writer' | 'earnings') {
    const current = paymentsStore.get()
    paymentsStore.set({
      watches: { ...current.watches, [kind]: current.watches[kind] + 1 },
    })
    return () => {
      const now = paymentsStore.get()
      paymentsStore.set({
        watches: { ...now.watches, [kind]: now.watches[kind] - 1 },
      })
    }
  },
}
