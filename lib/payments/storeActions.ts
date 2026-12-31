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
import { clocksNow } from './firstTipRequest'
import { pageLoad } from './pageLoad'
import { mayBecomeTip } from './pressAfterResult'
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
const missedFor = (tap: QueuedTap) => maySend(tap) || 'earlier'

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

/** The page was put away, or came back: no press made before then is taken
 * by an engine that is ready later. Each control says nothing was sent. */
pageLoad.subscribe(() => {
  const { queuedTaps, waitingSends } = paymentsStore.get()
  for (const [id, tap] of Object.entries(queuedTaps))
    dropLate(id, tap.requestId)
  if (waitingSends.length) paymentsStore.set({ waitingSends: [] })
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
   * for. Anything held for another pair goes first; taps stay only when
   * they were made in this pair's session.
   */
  claim(owner: string) {
    const current = paymentsStore.get()
    if (current.owner === owner) return
    const queuedTaps = tapsOf(owner)
    paymentsStore.set({
      ...CLEARED,
      queuedTaps,
      missedTaps: current.owner === null ? current.missedTaps : {},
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
  /** The reader pressed Send on a tip kept waiting through an account
   * switch: the engine sends it once, if the session still names them. */
  sendWaiting(requestId: string) {
    if (paymentsStore.get().waitingSends.some((w) => w.requestId === requestId))
      return
    // The pair the token names at this press, read now.
    paymentsStore.readSession()
    const current = paymentsStore.get()
    paymentsStore.set({
      waitingSends: [
        ...current.waitingSends,
        { requestId, pair: current.session, down: clocksNow() },
      ],
    })
    requestEngine()
  },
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
