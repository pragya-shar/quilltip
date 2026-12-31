import {
  IDLE,
  firstTipSaved,
  firstTipState,
  firstTipUnderWay,
  type FirstTipAbout,
  type FirstTipState,
} from './firstTipState'
import { figureHold } from './figureHold'
import { leftOfFirst, leftTips } from '@/lib/payments/leftTips'
import { pressTooOld } from '@/lib/payments/firstTipRequest'
import { pageLoad } from '@/lib/payments/pageLoad'
import { firstTipStood, noteResult } from '@/lib/payments/pressAfterResult'
import { paymentsStore } from '@/lib/payments/store'
import type { FirstTipRequest } from '@/lib/payments/types'
import { showToast } from '@/system/toast'
import { firstTipEndNotice } from './firstTipWords'
import { savedWords } from './savedTipWords'
import { declareSheets } from './declareLater'
import { sheets as newcomerSheets } from './sheets/newcomer'
import { LOCK_KEY, LOCK_STALE_MS } from '@/components/newcomer/tabLock'
import { api } from '@/convex/_generated/api'
import { convexHttp } from '@/components/newcomer/live/passkeyHttp'
import { sessionToken } from '@/components/newcomer/live/storedToken'
import type { IntentAmount, IntentPassage } from '@/lib/auth/intent'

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
    ...(state.why
      ? {
          title: savedWords.notSent(state.about, false),
          description: state.why,
        }
      : firstTipEndNotice(state.about, !!state.unconfirmed)),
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

/** A first tip under way in this browser, kept across a reload: written
 * at the press (`opening`), cleared at its end. A reloaded page reads it
 * and says the truth: the tip was not sent and the reader was not charged;
 * no tip is sent from it without a new press. A press whose first tip
 * Quilltip holds (`held`) is first read from the server: Quilltip may
 * accept it with no page (`restoreHeld`). */
export const STARTED_KEY = 'qt:first-tip:started'

/** From the grant's send, practice money may still land this long: the
 * server sends a first grant once the account is deployed (checking for
 * about nine minutes), and takes none ten minutes after the passkey's
 * session began. A record older than this says nothing on a reload. */
export const GIFT_WAIT_MS = 10 * 60_000

/** On the root while practice money may still land (the article bar reads
 * it, with its event, so its first load carries none of this). */
export const GIFT_ON_WAY_ATTR = 'data-gift-on-way'
export const GIFT_ON_WAY_EVENT = 'qt:gift-on-way'
/** On the root when the reloaded page's account was made but its grant was
 * never asked: the bar's press then starts the first tip signed in (the
 * grant, then the tip; no passkey), while the server still takes it. */
export const GIFT_UNASKED_ATTR = 'data-gift-unasked'
/** On the root while a first tip is saved, not sent, told of by the same
 * event: the balance item and the sign-out question read it, and carry none
 * of this. */
export const SAVED_ATTR = 'data-tip-saved'

type Started = {
  id: string
  articleId: string
  at: number
  /** The reader the session was signed in as; once known, kept. */
  user: string | null
  /** When the grant was first sent; absent while it was not. */
  askedAt?: number
  /** The request that grant named the tip by, when it was made, the session
   * that asked, and its press: the server may prepare the tip for it. */
  asked?: { requestId: string; at: number; session: string } & Pick<
    FirstTipRequest,
    'press' | 'replaces'
  >
  /** The passkey that made the account, once it opened: a signed-in start
   * from a reloaded page signs in with this passkey only. */
  credentialId?: string
  /** The press only saved its tip (the network cost too much to open the
   * account), or the page stopped waiting for the account: the next start
   * asks for that first. */
  unopened?: true
  about?: FirstTipAbout
  /** The tip as pressed, for a reloaded page that shows it on its way. */
  amount?: IntentAmount
  passage?: IntentPassage | null
  /** The first tip Quilltip holds for this press: its request id, and the
   * hold's end on this browser's own clock (never a server time). */
  held?: { requestId: string; until: number }
  /** This press's tip is saved, not sent: Quilltip keeps it for days, so a
   * reloaded page shows it at once, until the server's word of it comes
   * (shell/savedTip.ts). */
  saved?: { endsAt: number; path: string | null; elsewhere?: true }
  /** The server was asked to save this press's tip, under this request id:
   * only its own word says whether it did (`restoreSaving`). `true`: noted
   * by a page of an earlier build, with no id. */
  saving?: string | true
  /** When that request id was made, on the wall clock. */
  savingSince?: number
  /** The page stopped waiting and said so: a reloaded page says nothing more
   * of it, and offers the tip again. */
  again?: true
}

const localStore = (): Storage | null => {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

/** The press in a record; none in one of an earlier release. */
function namesOf({ press, replaces }: Partial<NonNullable<Started['asked']>>) {
  return {
    ...(typeof press?.id === 'string' && Array.isArray(press.names)
      ? { press }
      : {}),
    ...(typeof replaces === 'string' ? { replaces } : {}),
  }
}

function readStarted(): Started | null {
  try {
    const raw = localStore()?.getItem(STARTED_KEY)
    const parsed = raw ? (JSON.parse(raw) as Partial<Started>) : null
    if (
      !parsed ||
      typeof parsed.id !== 'string' ||
      typeof parsed.articleId !== 'string' ||
      typeof parsed.at !== 'number'
    )
      return null
    return {
      id: parsed.id,
      articleId: parsed.articleId,
      at: parsed.at,
      user: typeof parsed.user === 'string' ? parsed.user : null,
      ...(typeof parsed.askedAt === 'number'
        ? { askedAt: parsed.askedAt }
        : {}),
      ...(parsed.asked &&
      typeof parsed.asked.requestId === 'string' &&
      typeof parsed.asked.at === 'number' &&
      typeof parsed.asked.session === 'string'
        ? {
            asked: {
              requestId: parsed.asked.requestId,
              at: parsed.asked.at,
              session: parsed.asked.session,
              ...namesOf(parsed.asked),
            },
          }
        : {}),
      ...(typeof parsed.credentialId === 'string'
        ? { credentialId: parsed.credentialId }
        : {}),
      ...(parsed.unopened ? { unopened: true as const } : {}),
      ...(parsed.saving
        ? {
            saving:
              typeof parsed.saving === 'string'
                ? parsed.saving
                : (true as const),
          }
        : {}),
      ...(typeof parsed.savingSince === 'number'
        ? { savingSince: parsed.savingSince }
        : {}),
      ...(parsed.again ? { again: true as const } : {}),
      ...(parsed.about ? { about: parsed.about } : {}),
      ...(parsed.amount && typeof parsed.amount.cents === 'number'
        ? { amount: parsed.amount }
        : {}),
      ...(parsed.passage !== undefined
        ? { passage: parsed.passage ?? null }
        : {}),
      ...(parsed.held &&
      typeof parsed.held.requestId === 'string' &&
      typeof parsed.held.until === 'number'
        ? {
            held: {
              requestId: parsed.held.requestId,
              until: parsed.held.until,
            },
          }
        : {}),
      ...(parsed.saved &&
      typeof parsed.saved.endsAt === 'number' &&
      (parsed.saved.path === null || typeof parsed.saved.path === 'string')
        ? {
            saved: {
              endsAt: parsed.saved.endsAt,
              path: parsed.saved.path,
              ...(parsed.saved.elsewhere ? { elsewhere: true as const } : {}),
            },
          }
        : {}),
    }
  } catch {
    return null
  }
}

function writeStarted(started: Started) {
  try {
    localStore()?.setItem(STARTED_KEY, JSON.stringify(started))
  } catch {
    // A private window may refuse: a reload then says nothing of it.
  }
}

/** Forget the record; with `id`, only that tip's (a newer one stays). */
function forgetStarted(id?: string) {
  try {
    if (id !== undefined && readStarted()?.id !== id) return
    localStore()?.removeItem(STARTED_KEY)
  } catch {
    // Nothing kept.
  }
}

/** The tip this page made a record for: a record is written only at a tip's
 * first opening, so one dropped for another reader is never made again. */
let recordedId: string | null = null

/** The account the mark `GIFT_UNASKED_ATTR` speaks of. A reloaded page's,
 * whose grant was never asked: the time of the press that made it. A
 * signed-in start from it keeps that time, so the server's window is never
 * extended by a second reload. Null for one the server says may start again
 * (`startAgain`): its press starts afresh. */
let unaskedFrom: {
  at: number | null
  user: string
  credentialId?: string
  unopened?: true
} | null = null

/** The record, if it is still this reader's: a record whose known reader is
 * not the one signed in now (a sign-out and another sign-in, in this tab or
 * another) is dropped, never relabeled. A record with no reader yet takes
 * the reader signed in now. */
function stillReaders(started: Started): Started | null {
  paymentsStore.readSession()
  const now = reader()
  if (started.user !== null && started.user !== now) {
    forgetStarted(started.id)
    return null
  }
  return started
}

/** The record follows the flow's writes: made at a tip's first opening,
 * kept while it opens, and as a saved tip's own while it is saved; gone at
 * any other state. */
function noteStarted(next: FirstTipState) {
  if (next.phase === 'saved') {
    writeStarted({
      id: next.id,
      articleId: next.articleId,
      at: Date.now(),
      user: next.reader,
      amount: next.amount,
      passage: next.passage,
      about: next.about,
      saved: {
        endsAt: next.endsAt,
        path: next.path,
        ...(next.elsewhere ? { elsewhere: true } : {}),
      },
    })
    return
  }
  if (next.phase === 'refused' && next.again) {
    noteAgain(next.id)
    return
  }
  // Nor does a press that was let go say anything of an older record.
  if (next.phase === 'refused' && (next.unanswered || next.earlier)) return
  if (next.phase !== 'opening') {
    forgetStarted()
    return
  }
  if (next.id !== recordedId) {
    recordedId = next.id
    paymentsStore.readSession()
    const now = reader()
    const carried =
      unaskedFrom && now === unaskedFrom.user ? unaskedFrom.at : null
    writeStarted({
      id: next.id,
      articleId: next.articleId,
      at: carried ?? Date.now(),
      // No reader yet: only the run's own sign-in gives it one
      // (`accountOpened`), never the session this tab happens to read.
      user: null,
      amount: next.amount,
      passage: next.passage,
      ...(next.about ? { about: next.about } : {}),
    })
    return
  }
  const before = readStarted()
  if (!before || before.id !== next.id) return
  const kept = stillReaders(before)
  if (kept)
    writeStarted({ ...kept, ...(next.about ? { about: next.about } : {}) })
}

/** The record of the tip that a run works on, for that run to write into.
 * None once its page was put away (`isLeft`): from then on the record is the
 * page's own, for its questions. */
function ownRecord(id: string): Started | null {
  const started = readStarted()
  return started?.id === id && !isLeft(id) ? stillReaders(started) : null
}

/** The account of this tip signed in here: the record is that reader's. */
function noteReader(
  id: string,
  user: string,
  credentialId?: string,
  unopened?: true
) {
  const kept = ownRecord(id)
  if (!kept) return
  // The run's own reader (its own passkey step or sign-in), and only while
  // that reader is the one signed in here: a record never takes a reader
  // from a session another tab made, nor another reader's passkey.
  paymentsStore.readSession()
  if (reader() !== user) return
  if (kept.user !== null && kept.user !== user) return
  writeStarted({
    ...kept,
    user,
    ...(credentialId ? { credentialId } : {}),
    ...(unopened ? { unopened } : {}),
  })
}

/** Quilltip holds this tip's first tip: a reload from now reads it from
 * the server before it says anything (`restoreHeld`). Null: the hold was
 * let go unsigned, and the record speaks of it no more. */
function noteHeld(
  id: string,
  held: { requestId: string; endsAt: number } | null
) {
  // Quilltip's to send now: no control sends under it.
  if (held) leftTips.take(held.requestId)
  const kept = ownRecord(id)
  if (!kept) return
  if (held)
    writeStarted({
      ...kept,
      held: { requestId: held.requestId, until: held.endsAt },
    })
  else if (kept.held) {
    // Its end, for a press that began while it stood. The tip itself may go on
    // from here as an ordinary one, under the same request.
    if (kept.user) noteResult(kept.user, [kept.held.requestId])
    // Written without it (JSON drops an undefined field).
    writeStarted({ ...kept, held: undefined })
  }
}

/** The ask to save this tip leaves now: it may be saved with no answer. */
function noteSaveAsked(id: string, requestId: string, savingSince: number) {
  const kept = ownRecord(id)
  if (kept) writeStarted({ ...kept, saving: requestId, savingSince })
}

/** The flow sent this tip's grant: from now its practice money may land,
 * for the reader signed in now, and the server may prepare the tip. */
function noteGrantAsked(id: string, request: FirstTipRequest) {
  const kept = ownRecord(id)
  if (!kept) return
  const session = sessionOf(kept.user)
  writeStarted({
    ...kept,
    askedAt: kept.askedAt ?? Date.now(),
    ...(session
      ? {
          asked: {
            requestId: request.requestId,
            at: request.madeAt.wall,
            session,
            ...namesOf(request),
          },
        }
      : {}),
  })
}

/** This reader's session as the page's store names it, or null when they
 * are not the one signed in here. */
function sessionOf(user: string | null): string | null {
  paymentsStore.readSession()
  return user !== null && reader() === user ? paymentsStore.get().session : null
}

/** A reloaded page never signed what the grant's ask prepared: the next
 * press of the same tip goes under that request. */
function leaveAsked({ asked, articleId, amount, passage }: Started) {
  if (!asked || !amount) return
  const { session, requestId, at, press, replaces } = asked
  leftTips.leave(
    session,
    leftOfFirst({
      ...{ requestId, articleId, amountCents: amount.cents },
      highlight: passage ?? null,
      madeAt: { steady: null, wall: at },
      ...{ press, replaces },
    })
  )
}

let giftTimer: ReturnType<typeof setTimeout> | null = null
/** The reader the mark speaks to. */
let giftFor: string | null = null
/** One mark at a time on the root: practice money on its way (the default),
 * or an account whose grant was never asked (`GIFT_UNASKED_ATTR`). */
function giftOnWay(
  on: boolean,
  /** Null: until it is taken off. */
  forMs: number | null = 0,
  user: string | null = null,
  id = '',
  attr: string = GIFT_ON_WAY_ATTR
) {
  if (giftTimer) clearTimeout(giftTimer)
  giftTimer = null
  giftFor = on ? user : null
  // The unasked account goes with its mark.
  if (!on || attr !== GIFT_UNASKED_ATTR) unaskedFrom = null
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.removeAttribute(GIFT_ON_WAY_ATTR)
  root.removeAttribute(GIFT_UNASKED_ATTR)
  if (on) {
    root.setAttribute(attr, '')
    if (forMs !== null)
      giftTimer = setTimeout(() => {
        forgetStarted(id)
        giftOnWay(false)
        offerAgain()
      }, forMs)
  }
  tellPage()
}

/** A reader who may start a first tip again now, on the server's word
 * (`firstTipWriter.startAgain`). Two answers say so, each for itself: their
 * saved first tip ended unsent (`saved`), or their first gift never came
 * (`gift`). `unopened`: their account did not open. */
type Again = { user: string; credentialId: string; unopened?: true }
const againFor: { saved: Again | null; gift: Again | null } = {
  saved: null,
  gift: null,
}

/** Their bar offers the first tip signed in, on every page and visit, for
 * as long as the server says so: never beside a tip under way or saved, nor
 * over practice money that may still land. */
function offerAgain() {
  const from = againFor.saved ?? againFor.gift
  if (
    !from ||
    giftTimer ||
    unaskedFrom ||
    firstTipUnderWay() ||
    firstTipSaved() ||
    reader() !== from.user
  )
    return
  const { user, credentialId, unopened } = from
  unaskedFrom = {
    at: null,
    user,
    credentialId,
    // Made for a tip that was only saved, the account may not be open yet.
    ...(againFor.saved || unopened ? { unopened: true as const } : {}),
  }
  giftOnWay(true, null, user, '', GIFT_UNASKED_ATTR)
}

/** The root's marks changed. */
function tellPage() {
  try {
    window.dispatchEvent(new Event(GIFT_ON_WAY_EVENT))
  } catch {
    // No window: nothing listens.
  }
}

let savedMarked = false
firstTipState.subscribe(() => {
  if (savedMarked === firstTipSaved() || typeof document === 'undefined') return
  savedMarked = firstTipSaved()
  document.documentElement.toggleAttribute(SAVED_ATTR, savedMarked)
  tellPage()
})
// A press that ended: the reader may start again, if the server says so.
firstTipState.subscribe(offerAgain)

/** The hold and the record end. */
function endWait() {
  forgetStarted()
  giftOnWay(false)
}

/** The same at a sign-out, or for another reader: nothing the last one asked
 * for stays. */
export function endGiftWait() {
  endWait()
  leftTips.clear()
}

// Another reader on this page (a sign-out, a sign-in): the hold and the
// record were the last reader's.
paymentsStore.subscribe(() => {
  if ((giftTimer || unaskedFrom) && reader() !== giftFor) {
    // A hold for another tab's tip ends here; that tab's record is its own.
    if (elsewhereFor) giftOnWay(false)
    else endGiftWait()
  }
  if (askingSaved && reader() !== askingSaved.user) {
    endAsking()
    endGiftWait()
  }
  // This tab's own tip, still opening, under another known reader now (a
  // sign-out and a sign-in in another tab): its record is dropped. A
  // session seen here never binds a record: another tab may have made it.
  const state = firstTipState.get()
  if (state.phase === 'opening' && state.id === recordedId) {
    const started = readStarted()
    if (started?.id === state.id) stillReaders(started)
  }
  // A saved tip is shown to the reader who saved it only.
  if (state.phase === 'saved' && reader() !== state.reader) {
    const started = readStarted()
    if (started?.saved) stillReaders(started)
    set(IDLE)
  }
  offerAgain()
})

/** A page opened while a first tip is saved: it is shown at once, to its
 * own reader, from this browser's record. The server's word of it follows
 * (shell/savedTip.ts) and may end it. Past its end the record says nothing:
 * only the server knows what became of it. */
function restoreSaved(started: Started, saved: NonNullable<Started['saved']>) {
  if (!stillReaders(started)) return
  if (
    !started.user ||
    !started.about ||
    !started.amount ||
    Date.now() >= saved.endsAt
  ) {
    forgetStarted(started.id)
    return
  }
  set({
    phase: 'saved',
    id: started.id,
    reader: started.user,
    articleId: started.articleId,
    path: saved.path,
    passage: started.passage ?? null,
    amount: started.amount,
    about: started.about,
    endsAt: saved.endsAt,
    ...(saved.elsewhere ? { elsewhere: true } : {}),
  })
}

/** Whether another tab of this browser is working on a first tip now: it
 * holds the first tip's lock (components/newcomer/tabLock.ts), or, with no
 * Web Locks, its fresh stamp. A page that went away let go of both. */
async function firstTipElsewhere(): Promise<boolean> {
  try {
    const locks = (
      globalThis.navigator as
        | {
            locks?: {
              query?: () => Promise<{ held?: { name?: string }[] }>
            }
          }
        | undefined
    )?.locks
    if (locks?.query) {
      const now = await locks.query()
      return (now.held ?? []).some((lock) => lock.name === LOCK_KEY)
    }
    const raw = localStore()?.getItem(LOCK_KEY)
    const stamp = raw ? (JSON.parse(raw) as { at?: number }) : null
    const age = typeof stamp?.at === 'number' ? Date.now() - stamp.at : NaN
    return age >= 0 && age < LOCK_STALE_MS
  } catch {
    return false
  }
}

/** While another tab holds this reader's first tip: how often this tab
 * looks again whether it let go. */
export const ELSEWHERE_LOOK_MS = 2_000

/** Looks again until the other tab lets go (or the mark ended): then the
 * mark ends here and the record, if that tab left one, is read. */
/** The tip another tab works on that this tab watches, and its reader. */
let elsewhereFor: { id: string; user: string } | null = null
let elsewhereTimer: ReturnType<typeof setTimeout> | null = null

/** "On its way" for another tab's tip only once its grant was sent, until
 * the server's window from that send ends. Before that, this tab's bar is
 * its ordinary one ("Add money to tip $1"): nothing is promised. */
function holdForElsewhere(started: Started, user: string) {
  if (started.askedAt === undefined) return
  const left = started.askedAt + GIFT_WAIT_MS - Date.now()
  if (left <= 0 || left > GIFT_WAIT_MS) return
  if (giftTimer && giftFor === user) return
  giftOnWay(true, left, user)
}

/** Looks again every ELSEWHERE_LOOK_MS while another tab holds this
 * reader's first tip: its grant sent → "on its way"; its record gone or
 * replaced, or another reader here → the mark ends; the tab let go → the
 * mark ends and what that tab left is read as on a reload. */
function watchElsewhere(started: Started, user: string) {
  elsewhereFor = { id: started.id, user }
  if (elsewhereTimer) clearTimeout(elsewhereTimer)
  elsewhereTimer = setTimeout(() => {
    elsewhereTimer = null
    const now = readStarted()
    paymentsStore.readSession()
    if (!now || now.id !== started.id || reader() !== user) {
      elsewhereFor = null
      if (giftFor === user) giftOnWay(false)
      offerAgain()
      return
    }
    void firstTipElsewhere().then((busy) => {
      if (elsewhereFor?.id !== started.id) return
      if (busy) {
        holdForElsewhere(now, user)
        return watchElsewhere(now, user)
      }
      elsewhereFor = null
      giftOnWay(false)
      offerAgain()
      void restoreStarted()
    })
  }, ELSEWHERE_LOOK_MS)
}

/**
 * A reloaded page whose first tip was opening: nothing of it runs here, so
 * the tip was not sent and the reader was not charged, and the bar says so.
 * Only for the reader it was pressed for (a record from before sign-in
 * speaks only to a signed-out page), and never while another tab still
 * works on it. If its grant was sent, practice money may still land: until
 * GIFT_WAIT_MS after the send, no "Add money". `own`: this page pressed it
 * and came back (`pageLeft`), so no other tab works on it.
 */
async function restoreStarted(own = false) {
  const started = readStarted()
  if (!started || firstTipState.get().phase !== 'idle') return
  if (started.saved) return restoreSaved(started, started.saved)
  // Another tab still works on it: nothing is said, and nothing of its
  // record is touched.
  if (!own && (await firstTipElsewhere())) {
    // That tab works on this reader's first tip: nothing is said of it
    // here, and no "Add money" is offered while its practice money may come.
    // Looked at again until that tab lets go; then what is left is read.
    paymentsStore.readSession()
    const now = reader()
    if (now && started.user === now) {
      holdForElsewhere(started, now)
      watchElsewhere(started, now)
    }
    return
  }
  paymentsStore.readSession()
  const now = reader()
  const age = Date.now() - started.at
  // A record speaks only to its own reader. One with no reader (pressed
  // signed out; the page went away before its passkey step's session was
  // seen here) speaks only to a signed-out page: on a shared device the
  // next person signed in is not told of it.
  // The device clock may have changed since the press. Only the server
  // can settle a hold, even when the record looks old or in the future.
  if (
    started.user !== now ||
    (!started.held && (age < 0 || age > GIFT_WAIT_MS))
  ) {
    forgetStarted(started.id)
    return
  }
  // Unchanged while the lock was read.
  if (
    readStarted()?.id !== started.id ||
    firstTipState.get().phase !== 'idle' ||
    reader() !== now
  )
    return
  if (!started.held) leaveAsked(started)
  // Its end was said before the reload: only the way on is left.
  if (started.again && now) return offerUnasked(started, now)
  // Quilltip holds this press's signed tip: what the server says of it
  // comes first.
  if (started.held && now) return restoreHeld(started, started.held, now)
  if (started.saving && now) return restoreSaving(started, now)
  sayNotSent(started, now)
}

/** The bar of a reloaded page that asks what became of a first tip: as the
 * tip on its way, with no press. */
function showAsking(
  started: Started,
  detail: string,
  more: { words?: string; requestId?: string } = {}
) {
  set({
    phase: 'opening',
    id: started.id,
    articleId: started.articleId,
    passage: started.passage ?? null,
    amount: started.amount ?? { cents: 100, display: '$1.00', short: '$1' },
    detail,
    ...more,
    ...(started.about ? { about: started.about } : {}),
  })
}
const CHECKING = { words: 'Checking' }
const FIRST_DETAIL = 'Your first tip'
const LATER_DETAIL = 'Still waiting for confirmation. No need to send again.'

type AskingSaved = { started: Started; user: string; stop: () => void }
/** The tip this page asks the server about, and its reader. */
let askingSaved: AskingSaved | null = null

/** How long a reloaded page asks before its words say that it still waits. */
export const SAVED_ASK_SLOW_MS = 10_000

/** The bar shows the tip this page asks about. */
const showsAsked = (started: Started) => {
  const state = firstTipState.get()
  return state.phase === 'opening' && state.id === started.id
}

/** One answer of the server for this reader: undefined with none. */
async function answerFor(
  user: string,
  fn: Parameters<typeof convexHttp>[2],
  args: Parameters<typeof convexHttp>[3]
): Promise<unknown> {
  const url = process.env.NEXT_PUBLIC_CONVEX_URL
  const token = sessionToken()
  if (!url || !token || tokenReader(token) !== user) return undefined
  return convexHttp(url, 'mutation', fn, args, token, fetch, {
    timeoutMs: HELD_READ_LIMIT_MS,
  }).catch(() => undefined)
}

/** What the server says of a tip that was being saved, once it takes no
 * signature of it any more (convex `savedTips.release`). */
const releaseSaved = (requestId: string, user: string) =>
  answerFor(user, api.savedTips.release, { requestId })

/**
 * The server's data was put back to a copy, and it has no word of this tip.
 * Whether that proves that it is not saved: only for an id that was made
 * after that, since no copy can lack it. The server says how long ago it was
 * for an id that a page made before it knew a number (`none-`), and knows
 * the others by themselves. Undefined with no answer.
 */
async function madeSince(
  requestId: string,
  { user, started: { savingSince } }: AskingSaved
): Promise<boolean | undefined> {
  if (savingSince === undefined || !requestId.startsWith('none-')) return false
  const found = await answerFor(user, api.tabs.checkTipRequests, {
    requestIds: [requestId],
  })
  if (!Array.isArray(found)) return undefined
  const [answer] = found as { restoredAgoMs?: unknown }[]
  const age = Date.now() - savingSince
  return age >= 0 && age < Number(answer?.restoredAgoMs)
}

/** Asks until the tip is not saved for certain, or its end was told. Signed
 * first, it is saved: the server's word of it ends the wait
 * (`firstTipWriter.savedWord`). Asked again, nothing changes. */
async function askReleased(asked: AskingSaved, requestId: string) {
  while (askingSaved === asked) {
    const answer = await releaseSaved(requestId, asked.user)
    const unsaved =
      answer === 'none' ||
      (answer === 'not-here' ? await madeSince(requestId, asked) : undefined)
    if (askingSaved !== asked) return
    if (unsaved !== undefined || answer === 'told') {
      // Its end, before the bar has a button again. The record stays as it
      // is where a page that loads again still needs it.
      noteResult(asked.user, [requestId])
      endAsking()
      if (answer === 'told') forgetStarted(asked.started.id)
      else sayNotSent(asked.started, asked.user, unsaved ? 'unsaved' : 'lost')
      return
    }
    await new Promise((resolve) => setTimeout(resolve, HELD_READ_MS))
  }
}

/**
 * A reloaded page whose tip was being saved. The ask may have reached the
 * server with no answer to the page before, and its signature may still be
 * under way: nothing is said of the tip, and no press is taken, before the
 * server takes no signature of it any more (`askReleased`) or tells of the
 * saved tip. With no answer it asks until the press is too old to speak of,
 * and then says nothing.
 */
function restoreSaving(started: Started, user: string) {
  const slow = setTimeout(() => {
    if (showsAsked(started)) showAsking(started, LATER_DETAIL, CHECKING)
  }, SAVED_ASK_SLOW_MS)
  const over = setTimeout(
    () => {
      endAsking()
      forgetStarted(started.id)
    },
    started.at + GIFT_WAIT_MS - Date.now()
  )
  const stop = () => {
    clearTimeout(slow)
    clearTimeout(over)
  }
  const asked = { started, user, stop }
  askingSaved = asked
  showAsking(started, FIRST_DETAIL, CHECKING)
  if (typeof started.saving === 'string')
    void askReleased(asked, started.saving)
}

/** The page asks no more, and shows nothing of it. Returns what it asked. */
function endAsking() {
  const asked = askingSaved
  if (!asked) return null
  askingSaved = null
  asked.stop()
  if (showsAsked(asked.started)) set(IDLE)
  return asked
}

/** The reloaded page's end of a first tip that was not sent: said once,
 * with "on its way" for practice money that may still land, or the press
 * that starts the first tip signed in when no grant was asked. `unsaved`:
 * it was to be saved, and the server says that it is not. `lost`: the server
 * cannot tell any more, and the words say that. */
function sayNotSent(
  started: Started,
  now: string | null,
  end?: 'unsaved' | 'lost'
) {
  set({
    phase: 'refused',
    id: started.id,
    articleId: started.articleId,
    notSent: true,
    unconfirmed: true,
    ...(end ? { [end]: true } : {}),
    ...(started.about ? { about: started.about } : {}),
  })
  // The next article bar says it once.
  if (typeof document !== 'undefined')
    document.documentElement.setAttribute(FIRST_TIP_END_ATTR, '')
  const left =
    started.askedAt === undefined
      ? 0
      : started.askedAt + GIFT_WAIT_MS - Date.now()
  if (left > 0 && left <= GIFT_WAIT_MS) giftOnWay(true, left, now, started.id)
  // Signed in, and no grant was sent: nothing can land, and the account may
  // still take its first grant (the server's window, from the press). The
  // bar's press starts it here, signed in: the grant, then the tip.
  else if (now && started.askedAt === undefined) offerUnasked(started, now)
  // Signed out: the end is said once.
  else forgetStarted(started.id)
}

/** The bar offers the first tip of this press again, signed in, until the
 * server's window from the press ends. */
function offerUnasked(started: Started, user: string) {
  unaskedFrom = {
    at: started.at,
    user,
    ...(started.credentialId ? { credentialId: started.credentialId } : {}),
    ...(started.unopened ? { unopened: true } : {}),
  }
  giftOnWay(
    true,
    started.at + GIFT_WAIT_MS - Date.now(),
    user,
    started.id,
    GIFT_UNASKED_ATTR
  )
}

/** The page stopped waiting: nothing was sent, and its account or its gift
 * may still come. The bar offers the tip again, here and after a reload, for
 * the same reader. */
function noteAgain(id: string) {
  const started = readStarted()
  const kept = started?.id === id ? stillReaders(started) : null
  if (!kept?.user || Date.now() - kept.at >= GIFT_WAIT_MS) {
    forgetStarted()
    return
  }
  // Its hold, if any, was let go, and what it asked for is kept by itself
  // (JSON drops an undefined field).
  writeStarted({ ...kept, held: undefined, asked: undefined, again: true })
  offerUnasked(kept, kept.user)
}

/** How often a reloaded page reads its held first tip while it waits. */
export const HELD_READ_MS = 3_000
/** Past the hold's end on this page's count, an acceptance that began
 * before it may still be committing: read on this much longer. */
export const HELD_END_MARGIN_MS = 5_000
/** One read of the hold gets this long. */
const HELD_READ_LIMIT_MS = 10_000
/** Upper bound on remaining life, both at reload and at the first timed answer. */
export const HELD_LIFE_LIMIT_MS = 10 * 60_000
/** Still held past its life on this page's count: the server fails a hold
 * at its own end, within one check's step. Read on this long for that
 * answer; the page's count alone never says "not sent". */
export const HELD_PAST_READ_MS = 60_000

/** A clock no change of the device's time moves. */
const sinceLoad = () =>
  typeof performance !== 'undefined' ? performance.now() : Date.now()

/** The `<userId>` of a stored session token (`sessionToken`). */
function tokenReader(token: string): string | null {
  try {
    const part = token.split('.')[1] ?? ''
    const { sub } = JSON.parse(
      atob(part.replace(/-/g, '+').replace(/_/g, '/'))
    ) as { sub?: unknown }
    return typeof sub === 'string' ? (sub.split('|')[0] ?? null) : null
  } catch {
    return null
  }
}

/** What became of a held first tip, as the server reads it for `user`:
 * undefined with no answer. A hold still unsigned is let go first: no page
 * signs it any more, so only that release's answer counts. */
async function readHold(
  requestId: string,
  user: string
): Promise<
  | { lifeMs: unknown }
  | 'accepted'
  | 'failed'
  | 'closed'
  | 'stale'
  | 'lost'
  | undefined
> {
  const url = process.env.NEXT_PUBLIC_CONVEX_URL
  const token = sessionToken()
  if (!url || !token || tokenReader(token) !== user) return undefined
  const call = (kind: 'query' | 'mutation', fn: unknown, args: object) =>
    convexHttp(url, kind, fn, { ...args }, token, fetch, {
      timeoutMs: HELD_READ_LIMIT_MS,
    })
  try {
    const found = (await call('query', api.firstTips.state, {
      requestId,
    })) as {
      holdId?: unknown
      status?: unknown
      failure?: unknown
      lifeMs?: unknown
      expiredMs?: unknown
    } | null
    // A missing row, session or receipt cannot prove a failed payment.
    if (found === null) return undefined
    // The server's data was put back to a copy from before this tip's end: no
    // later answer can tell it either. `not-yet` still can.
    if (found.status === 'not-here') return 'lost'
    if (found.status === 'held') return { lifeMs: found.lifeMs }
    if (found.status === 'accepted') return 'accepted'
    // Only a confirmed failure can be too old to announce. Allow another
    // hold's lifetime after expiry for a reader returning to the page.
    if (found.status === 'failed') {
      if (
        typeof found.expiredMs === 'number' &&
        found.expiredMs > HELD_LIFE_LIMIT_MS
      )
        return 'stale'
      return found.failure === 'TAB_NOT_ACCEPTED' ? 'closed' : 'failed'
    }
    if (found.status !== 'unsigned' || typeof found.holdId !== 'string')
      return undefined
    const after = (await call('mutation', api.firstTips.release, {
      holdId: found.holdId,
    })) as { status?: unknown; failure?: unknown } | null
    if (after?.status === 'accepted') return 'accepted'
    if (after?.status === 'not-here') return 'lost'
    if (after?.status === 'failed')
      return after.failure === 'TAB_NOT_ACCEPTED' ? 'closed' : 'failed'
    return undefined
  } catch {
    return undefined
  }
}

/**
 * A reloaded page whose first tip Quilltip holds: it may be accepted with
 * no page, so nothing is said of it before the server answers.
 * - held: "Your first tip is still on its way.", with no press on its bar
 *   (the bar shows the tip as sending), read again until it ends;
 * - accepted: it was sent, and the page says so;
 * - closed: the accepted tip did not complete, with no claim about charges;
 * - failed: "not sent", unless it expired long before this load;
 * - lost: the server can never tell, and the page says that, however late;
 * - no answer: the bar says it is checking, with no press, until the
 *   server answers or the hold's life has passed on this page's count;
 *   then keep checking at a lower rate without allowing a new send.
 * Count down on a monotonic clock, first from a full hold and then
 * from the server's first timed answer. Past that count, a live hold is read
 * on for HELD_PAST_READ_MS, then less often while confirmation is pending.
 * Ends at once, saying nothing more, when the record goes or another reader
 * is signed in here.
 */
async function restoreHeld(...asked: Parameters<typeof askHeld>) {
  const { id } = asked[0]
  askingHeld = id
  await askHeld(...asked)
  if (askingHeld === id) askingHeld = null
}
/** The held tip this page asks the server about. */
let askingHeld: string | null = null

async function askHeld(
  started: Started,
  held: { requestId: string; until: number },
  user: string,
  inMemory = false
) {
  const own = () => {
    const state = firstTipState.get()
    return state.phase === 'opening' && state.id === started.id
  }
  const stillOurs = () => {
    paymentsStore.readSession()
    const state = firstTipState.get()
    return (
      (inMemory ? own() : readStarted()?.id === started.id) &&
      reader() === user &&
      (state.phase === 'idle' || own())
    )
  }
  const show = (more: { words?: string }, detail: string) =>
    showAsking(started, detail, { ...more, requestId: held.requestId })
  const stop = () => {
    if (own()) set(IDLE)
  }
  // A clock jump can leave a plausible but early saved end. Allow a full
  // hold until the server tells us how much time remains.
  let lifeEnd = sinceLoad() + HELD_LIFE_LIMIT_MS + HELD_END_MARGIN_MS
  let readEnd = lifeEnd + HELD_PAST_READ_MS
  let anchored = false
  let uncertain = false
  show(CHECKING, FIRST_DETAIL)
  for (;;) {
    const answer = await readHold(held.requestId, user)
    if (!stillOurs()) return stop()
    // Its end, before the bar has a button again: no press from before this is
    // a tip, and the record that stays after "not sent" stops no later one.
    if (typeof answer === 'string') noteResult(user, [held.requestId])
    if (answer === 'accepted' || answer === 'closed') {
      set(IDLE)
      endGiftWait()
      if (answer === 'closed') {
        showToast({ title: 'Your first tip did not complete.', tone: 'info' })
        return
      }
      const about = started.about
      showToast({
        title: about
          ? `Sent ${about.amount} to ${about.writer}.`
          : 'Your first tip was sent.',
        tone: 'done',
      })
      return
    }
    if (answer === 'failed') return sayNotSent(started, user)
    if (answer === 'lost') return sayNotSent(started, user, 'lost')
    // Only a held answer carries remaining life. A repeated answer must
    // never move the deadline again.
    const watching = typeof answer === 'object'
    const lifeMs = watching ? answer.lifeMs : undefined
    if (!anchored && typeof lifeMs === 'number' && Number.isFinite(lifeMs)) {
      anchored = true
      lifeEnd =
        sinceLoad() +
        Math.min(HELD_LIFE_LIMIT_MS, Math.max(0, lifeMs)) +
        HELD_END_MARGIN_MS
      readEnd = lifeEnd + HELD_PAST_READ_MS
    }
    const until = watching ? readEnd : lifeEnd
    if (answer === 'stale') {
      set(IDLE)
      forgetStarted(started.id)
      return
    }
    if (!uncertain && sinceLoad() >= until) {
      uncertain = true
      show(CHECKING, LATER_DETAIL)
    }
    if (!uncertain && watching) show({}, 'Your first tip is still on its way.')
    await new Promise((resolve) =>
      setTimeout(
        resolve,
        uncertain
          ? 30_000
          : Math.max(0, Math.min(HELD_READ_MS, until - sinceLoad()))
      )
    )
    if (!stillOurs()) return stop()
  }
}

let handedTimer: ReturnType<typeof setTimeout> | null = null
/** Ends a `ready` no bar takes, and an `opening` past its backstop. */
let untakenTimer: ReturnType<typeof setTimeout> | null = null
function set(next: FirstTipState) {
  keepEnd(next)
  firstTipState.write(next)
}

/**
 * The tip pressed on this page last, with the page load it was pressed on. A
 * page that was put away and came back is another load
 * (lib/payments/pageLoad.ts): from then on nothing is written of that tip by
 * the code that worked on it, and no bar takes it. Judged by the load, never
 * by which of two answers came first.
 */
let pressed: { id: string; load: string } | null = null
const isLeft = (id: string) =>
  pressed?.id === id && pressed.load !== pageLoad.mark()

/**
 * This page was put away with a first tip on it, or is back. Back, it says of
 * that tip what a reloaded page says: from its record, and never sent without
 * a new press. A tip that a reload's question already shows is asked about
 * as before.
 */
function pageLeft() {
  const state = firstTipState.get()
  if (!('id' in state) || !isLeft(state.id)) return
  const { id, phase } = state
  if (phase !== 'opening' && phase !== 'ready' && phase !== 'handed') return
  if (askingSaved?.started.id === id || askingHeld === id) return
  if (untakenTimer) clearTimeout(untakenTimer)
  untakenTimer = null
  // Put away: the record stays as it is, for a page that loads instead.
  if (pageLoad.away()) return
  // The bar took it: the payments code asks what became of it, and says so.
  if (phase === 'handed') return firstTip.settled(id)
  const started = phase === 'opening' ? readStarted() : null
  paymentsStore.readSession()
  const age = started ? Date.now() - started.at : -1
  if (
    started?.id === id &&
    // Only the server knows of these two.
    (started.held ||
      started.saving ||
      (started.user === reader() && age >= 0 && age <= GIFT_WAIT_MS))
  ) {
    set(IDLE)
    void restoreStarted(true)
    return
  }
  // Ready and not taken yet, or a record that says nothing to this reader any
  // more: nothing of it was signed, and the page that showed it says so.
  forgetStarted(id)
  set({
    phase: 'refused',
    id,
    articleId: state.articleId,
    notSent: true,
    ...(phase === 'opening' ? { unconfirmed: true as const } : {}),
    ...(state.about ? { about: state.about } : {}),
  })
  endedUnsaid(firstTipState.get())
}
pageLoad.subscribe(pageLeft)

/** What the bar and the flow call. */
export const firstTip = {
  get: firstTipState.get,
  subscribe: firstTipState.subscribe,
  /** The bar takes the `ready` tip to send it through its controller.
   * False when it is no longer there to take (the store let it go): the
   * bar then sends nothing. */
  handed(id: string): boolean {
    const state = firstTipState.get()
    if (state.phase !== 'ready' || state.id !== id || isLeft(id)) return false
    // An old press sends nothing: the timers of its waits may have slept
    // with the phone.
    if (pressTooOld(state.pressedAt, Date.now())) {
      firstTip.endedOff(id)
      return false
    }
    if (untakenTimer) clearTimeout(untakenTimer)
    untakenTimer = null
    set({
      phase: 'handed',
      id,
      articleId: state.articleId,
      ...(state.first ? { requestId: state.first.requestId } : {}),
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
    // Another tip (from a wallet): the saved one is as it was.
    if (firstTipSaved()) return
    // A tip went: the money is here, and a reload says nothing more.
    if (giftTimer || readStarted()) endWait()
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
  /** A press was not sent beside a first tip of this browser's record, and
   * this page may not know of it: another tab began it after this page was
   * opened. Read now, as on a reload. Only while that tip stops the presses
   * of the reader here, and not while this page watches that tab, or shows a
   * first tip on its way itself. */
  look(): void {
    paymentsStore.readSession()
    const now = reader()
    const record = `\n${JSON.stringify(readStarted())}`
    if (elsewhereFor || !now || !firstTipStood(now, Date.now(), record)) return
    // How an earlier press ended, still on the bar.
    if (firstTipState.get().phase === 'refused') set(IDLE)
    void restoreStarted()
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
  /** A signed hold has its own server-side submission. Never hand it to
   * the ordinary signing path, even when its answer was interrupted. */
  followHeld(
    id: string,
    user: string | null,
    held: { requestId: string; endsAt: number },
    accepted: boolean
  ) {
    leftTips.take(held.requestId)
    const current = firstTipState.get()
    if (current.phase !== 'opening' || current.id !== id || isLeft(id)) return
    if (untakenTimer) clearTimeout(untakenTimer)
    untakenTimer = null
    paymentsStore.readSession()
    if (!user || reader() !== user) {
      set(IDLE)
      return
    }
    if (accepted) {
      noteResult(user, [held.requestId])
      forgetStarted(id)
      set(IDLE)
      showToast({
        title: current.about
          ? `Sent ${current.about.amount} to ${current.about.writer}.`
          : 'Your first tip was sent.',
        tone: 'done',
      })
      return
    }
    const started = {
      ...current,
      user,
      at: Date.now(),
      askedAt: Date.now(),
      held: { requestId: held.requestId, until: held.endsAt },
    }
    writeStarted(started)
    void restoreHeld(started, started.held, user, !readStarted())
  },
  /** A saved tip ended unsent: said to its reader only, on this article's
   * bar, whose code may still have to load; away from an article by the
   * shell's notice now, and by the next article's bar once, since a notice
   * goes by itself. */
  savedEnded({
    reader: whose,
    ...end
  }: {
    id: string
    reader: string | null
    articleId: string
    about: FirstTipAbout
    why: string
  }) {
    if (reader() !== whose) {
      const now = firstTipState.get()
      if ('id' in now && now.id === end.id) firstTipWriter.set(IDLE)
      return
    }
    firstTipWriter.set({ phase: 'refused', notSent: true, ...end })
    if (listening > 0) return
    const bar = document.querySelector('.qt-read__dock')
    if (!bar?.getClientRects().length) return endedUnsaid(firstTipState.get())
    document.documentElement.setAttribute(FIRST_TIP_END_ATTR, '')
    tellPage()
  },
  /** The flow still works on this opening: its backstop starts again. */
  alive(id: string) {
    const state = firstTipState.get()
    if (state.phase !== 'opening' || state.id !== id || isLeft(id)) return
    armUntaken(state)
  },
  /** Quilltip holds the run's first tip, until `endsAt` on this page's
   * clock: a reload from now reads it before saying anything. Null: let go
   * unsigned, never to be accepted. */
  heldTip(id: string, held: { requestId: string; endsAt: number } | null) {
    noteHeld(id, held)
  },
  /** The run's grant was sent (its first ask), with the tip's request: a
   * reload from now holds "Add money" while the practice money may land.
   *
   * Returns what the run calls when it is over and its tip is not signed:
   * whichever control sends the same tip next, the bar with the run's own
   * ready tip first, sends it under this request. Nothing is kept once
   * another session is signed in here, or none. */
  grantAsked(id: string, user: string | null, request: FirstTipRequest) {
    noteGrantAsked(id, request)
    const session = sessionOf(user)
    return () => {
      if (sessionOf(user) === session)
        leftTips.leave(session, leftOfFirst(request))
    }
  },
  /** The ask to save the run's tip leaves now, under this request id, made
   * at this time. */
  saveAsked(id: string, requestId: string, madeAt: number) {
    noteSaveAsked(id, requestId, madeAt)
  },
  /** The server tells of this reader's saved tip: that ends the wait of a
   * page that was reloaded while a tip was being saved. */
  savedWord(user: string) {
    if (askingSaved?.user === user) forgetStarted(endAsking()!.started.id)
  },
  /** This reader's session, as the requests that a run leaves are kept for. */
  sessionOf,
  /** The run's account signed in here (its own passkey step or sign-in):
   * the record is its reader's, with the passkey that made it. `unopened`:
   * the press only saves its tip, or the page stopped waiting for the
   * account, so it may not be open yet. */
  accountOpened(
    id: string,
    user: string,
    credentialId?: string,
    unopened?: true
  ) {
    noteReader(id, user, credentialId, unopened)
  },
  /** The passkey of the account the bar's signed-in start is for: it signs
   * in with this one only. `afterSaved`: the account may not be open yet. It
   * came with a tip that was only to be saved, or it did not open: the
   * server's word of that counts for this page's own mark too. */
  unaskedCredential(): {
    credentialId: string
    user: string
    afterSaved?: true
  } | null {
    if (!unaskedFrom?.credentialId) return null
    const { user, credentialId } = unaskedFrom
    const told = againFor.gift?.user === user && againFor.gift.unopened
    return {
      credentialId,
      user,
      ...(unaskedFrom.unopened || told ? { afterSaved: true as const } : {}),
    }
  },
  /** The server's word: this reader may start a first tip now, signed in
   * with this passkey, because their saved one ended unsent, or because their
   * first gift never came. Null: not, or not any more. */
  startAgain(from: Again | null, why: keyof typeof againFor = 'saved') {
    againFor[why] = from
    // The reload's own mark (its press's time) is not this one.
    if (!from && unaskedFrom?.at === null) giftOnWay(false)
    offerAgain()
  },
  set(next: FirstTipState) {
    if ('id' in next) {
      if (isLeft(next.id)) return
      if (next.phase === 'opening' && pressed?.id !== next.id)
        pressed = { id: next.id, load: pageLoad.mark() }
    }
    if (next.phase === 'saved') {
      paymentsStore.readSession()
      // Another reader signed in before it was saved: never shown to them,
      // nor kept as theirs. Its own reader hears of it from the server.
      if (next.reader !== reader()) {
        forgetStarted(next.id)
        set(IDLE)
        return
      }
    }
    const before = firstTipState.get()
    noteStarted(next)
    // A new press, or this reader's own end: no older wait holds the bar.
    // A saved tip: the article bar hears of it too (its event).
    if (next.phase === 'opening' || next.phase === 'saved') giftOnWay(false)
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
      const record = readStarted()
      if (record?.id === id && record.held && record.user) {
        void restoreHeld(record, record.held, record.user)
        return
      }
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

void restoreStarted()
