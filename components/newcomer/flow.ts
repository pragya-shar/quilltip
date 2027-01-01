import type { SignInIntent } from '@/lib/auth/intent'
import { isMoved, type SupersededReason } from '@/lib/auth/moved'
import { canSaveSignInStorage } from '@/lib/auth/storageProbe'
import { FIRST_TIP_FOR_MS, pressTooOld } from '@/lib/payments/firstTipRequest'
import { mayBecomeTip } from '@/lib/payments/pressAfterResult'
import { readerOf } from '@/lib/payments/store'
import type { FirstTipRequest, RequestClocks } from '@/lib/payments/types'
import {
  SLOW_AFTER_MS,
  firstTip,
  firstTipUnderWay,
  firstTipWriter,
} from '@/shell/firstTip'
import {
  NewcomerError,
  type CreatedPasskey,
  type GiftResult,
  type NewcomerFailure,
  type NewcomerServices,
  type Offer,
  type OpenedAccount,
  type PasskeySupport,
  type Prepared,
  type SaveNo,
  type SaveResult,
} from './services'
import type { HeldFirstTip } from './live/heldTip'
import { watchSleep } from './asleep'
import {
  firstPress,
  savePress,
  underNumber,
  wasAccepted,
  type FirstPress,
} from './firstPress'
import { giftMark } from './giftMark'
import { pressMoment, type PressMoment } from './pressMoment'
import { FLOW_LIMIT_MS, HELD_PRESS_MS } from './flowLimit'
import { PASSKEY_HINT_MS } from '@/lib/passkey/promptWait'
import { words, type Refusal } from './words'
import { savedWords } from '@/shell/savedTipWords'

export type TipIntent = Extract<SignInIntent, { kind: 'tip' }>

/** A neutral line under the start sheet's primary, after something
 * stopped the first try. None is an error: nothing the reader did went
 * wrong, and nothing was sent. */
export type StartNote =
  | 'cancelled'
  | 'failed'
  | 'exists'
  | 'offline'
  /** The passkey made before never reached Quilltip: a new one is needed. */
  | 'lost'
  /** The passkey's registration ran out of time: a new one is needed. */
  | 'timed-out'
  /** No passkey now, before the prompt: which limit (the primary asks
   * again). */
  | 'busy-network'
  | 'busy-requests'
  | 'busy-shared'
  /** The sheet could not start the tip (not the network): asks again. */
  | 'not-started'
  /** The challenge aged out and a new one came: one more tap. */
  | 'tap-again'
  /** Another account's session signed this page out: no passkey here,
   * only a full load goes on. */
  | 'page-retired'
  /** The press found the reader signed in: no passkey, and the start is
   * the signed-in one now (its primary sends with no passkey). */
  | 'signed-in'
  /** Site storage refused a synchronous write probe at the press: no prompt,
   * no lock, no challenge spent; the next press probes again. */
  | 'storage'

/** The server's answers for one moment: a later press may get another. */
const FOR_NOW: ReadonlySet<Refusal> = new Set([
  'connection-limit',
  'rate-limited',
  'run-out',
  'had-today',
  'empty',
  'paused',
  'price',
  // The gift's transaction was refused, or failed.
  'refused',
  'account-failed',
  'account-fee',
])
/** The notes the bar says in its own place: no passkey was made, and the
 * press beside them is the one way on. */
const BAR_NOTES: ReadonlySet<StartNote> = new Set([
  'cancelled',
  'failed',
  'offline',
])

/** How a press on the bar ended its passkey step (`pressNow`). */
export type PressEnd = 'made' | StartNote | null

/** What the sheet shows. */
/** Why a sign-in is needed, besides the session's age. */
export type SignInWhy = 'signed-out' | 'no-reader' | 'renewal' | 'back'

/** A press's renewal (flow.refusedHere): the reader who pressed, the
 * account's own passkey once looked up (`looked`), and whether its sign-in
 * is under way. */
type Renewal = {
  reader: string | null
  credential: string | null
  looked: boolean
  busy: boolean
  /** Its key was asked for and the sheet closed: the next open resets it. */
  done?: boolean
}

export type View =
  /** The sheet opened; what the tap needs is on its way. `held`: the
   * primary was pressed meanwhile, and that press acts when it arrives.
   * `again`: a signed-in reader pressed "Try again", which stays, busy.
   * `gone`: the press was let go, and its sheet closes on what it shows. */
  | { name: 'preparing'; held?: true; again?: true; gone?: true }
  | { name: 'start'; note: StartNote | null }
  | { name: 'unsupported'; why: Exclude<PasskeySupport, 'yes'> }
  /** No first tip with a passkey now, known before the press: the other
   * ways in, and no passkey asked for. 'practice': no practice money now;
   * 'key': this browser cannot hold a device key that script cannot read. */
  | { name: 'no-gift'; why: 'practice' | 'key' }
  /** The system's passkey sheet is up. `slow`, once nothing has come of it
   * for a while: 'device', it is still open, so the sheet says where to
   * look and how to leave (`again`: it can also be asked for once more);
   * 'server', the device answered and Quilltip has not. */
  | { name: 'prompting'; slow?: 'device' | 'server'; again?: true }
  /** 'unknown': no answer, the account may exist (Try again finds out);
   * 'expired': the registration ran out of time before the account opened;
   * 'paused': new accounts are paused. */
  | { name: 'account-failed'; reason: 'unknown' | 'expired' | 'paused' }
  /** Another tab of this browser is making the account: nothing here. */
  | { name: 'other-tab' }
  /** This page's first tip is still opening its account (a press on
   * another article or line): nothing is sent from this press. */
  | { name: 'still-opening' }
  | {
      name: 'refused'
      reason: Refusal
      resetAt?: number
      /** Why a sign-in is needed, when it is not the session's age: this
       * browser was signed out, or the passkey step named no one. */
      why?: SignInWhy
    }
  /** After the prompt: a passkey was saved, no account was made (this
   * network's account limit). */
  | { name: 'network-full' }
  /** The sign-in with the saved passkey found no account yet while a late
   * answer may still make it: Try again at `retryAt`, never a new passkey. */
  | { name: 'account-wait'; retryAt: number }
  /** The account exists with a passkey that is not on this device. */
  | { name: 'account-elsewhere' }
  /** Another account's session signed this page out, and its load was
   * refused: nothing is sent from here; only a full load goes on. The
   * saved passkey is kept for that load. */
  | { name: 'page-retired' }
  /** Another tab settled a newer sign-in or sign-out before this press
   * finished: nothing was sent, no grant or tip was requested. */
  | { name: 'superseded'; reason: SupersededReason; created: boolean }
  /** The sheet is closed; the tip bar shows the rest. */
  | { name: 'away' }

export type FlowUi = {
  /** Opens the first-tip sheet again over the page (after a refusal). */
  open(intent: TipIntent): void
  /** `byItself`: with nothing under way after it, so the bar has a button
   * that sends again. No press lands there for a moment. */
  close(byItself?: boolean): void
  /** The open first-tip sheet (its stack entry's key), or null when none
   * is open. Null from the reader's close, before its body unmounts (the
   * sheet's exit keeps it mounted for a moment), and another key once
   * another opening shows: a held press acts only in the sheet it was
   * made in. */
  shown?(): unknown
}

export type TabLock = {
  /** False when another tab is making an account right now. */
  take(): boolean
  release(): void
  /** When a sheet opens: asks for the lock if it is free, and keeps it;
   * else waits for it while the sheet is open. Resolves once it is known
   * whether this tab has it. */
  prime?(): Promise<void> | void
  /** The wait for the answer to that ask, while it is out: `take` says
   * false then, and no other tab is known to have the lock. Null once it
   * is known. It always ends: a request that fails answers too. */
  asking?(): Promise<void> | null
  /** Told when the lock is now this tab's own: one it waited for, or the
   * answer to its first ask. */
  onHeld?(listener: () => void): void
  /** Lets the lock go: no first tip is under way or offered here (the
   * reader closed the sheet before a passkey, the run ended, sign-out). */
  drop?(): void
}

type Deps = {
  services: NewcomerServices
  ui: FlowUi
  lock: TabLock
  after?: (ms: number, run: () => void) => () => void
  /** Marks for timing the first minute (performance.mark in a browser). */
  mark?: (name: string) => void
  now?: () => number
  /** Whether the reader's last press still lets the page ask for a
   * passkey (the browser's user activation). Read when a press held
   * while the sheet prepared comes due. */
  activation?: () => boolean
  /** The user this page's session is signed in as (its token), or null:
   * read when the account opens, so the bar sends only from that user. */
  sessionUser?: () => string | null
  /** Whether this page holds a session now (lib/passkey/signedInHere.ts):
   * read to let a refusal's signed-in start go once the session has. */
  signedIn?: () => boolean
  /** Whether a sign-out is under way in this browser now, here or in
   * another tab (shell/signOut/state.ts `isSigningOut`): read at a press,
   * on each change to storage, and as its passkey answers. One that
   * begins after the press sends nothing of it. */
  signingOut?: () => boolean
  /** Synchronous press-time check that this browser can store a new session.
   * Defaults to `canSaveSignInStorage` in a browser and `true` without window. */
  canSaveStorage?: () => boolean
}

export { FLOW_LIMIT_MS }

/** How often a sent, unconfirmed grant is asked again. */
export const PENDING_RETRY_MS = 3_000
/** The least time between two grant asks when a change brings one
 * forward. */
export const CHANGE_FLOOR_MS = 500

/** How long a grant with no answer is asked for before the tip ends as
 * not sent (it never left this browser). */
export const GRANT_ASK_LIMIT_MS = 2 * 60_000

/** An ask that is with the server when that time ends is waited for this
 * much longer: the gift may land inside it, and the server then prepares the
 * tip in the same answer. */
export const GRANT_LAST_ANSWER_MS = 30_000

/** The gift is in the reader's balance, and the ask that brought it has no
 * answer: that ask gets this much longer, and then the same is asked again
 * beside it. Twice as long before each next time. */
export const GIFT_ANSWER_MS = 5_000

/** How often it is asked again past FLOW_LIMIT_MS. */
export const PENDING_SLOW_RETRY_MS = 10_000

/** How long a refusal waits for the offer as it is now (`offerAgain`). */
export const OFFER_AGAIN_MS = 5_000

/** How often a waiting flow tells the store it is still at work (well
 * under the store's OPENING_LIMIT_MS backstop). */
export const ALIVE_EVERY_MS = 15_000

/** A prepared challenge is asked for again past this (the server keeps one
 * for 5 minutes). Before the passkey code's own renewal (a minute before
 * that end), so one that nobody needs is let go, not asked for twice. */
export const PREPARED_MAX_MS = 225_000

/** How often a slow prompt is looked at again, for what is true now. */
export const PROMPT_LOOK_MS = 1_000

/** The bar's words while a first tip is made, in the only order they take:
 * a run goes forward through them and never back. */
const BAR_STAGES = [
  'opening',
  'openingSlow',
  'money',
  'moneySlow',
  'moneyReady',
] as const
type BarStage = (typeof BAR_STAGES)[number]

/** A sheet closed this long is closed, not drawn again: this browser's one
 * place goes back, and so does an offer no press could use. */
export const DISPOSE_AFTER_MS = 1_000

/** One tip: the same line, or article, and the same amount. */
const sameTip = (a: TipIntent, b: TipIntent) =>
  a.articleId === b.articleId &&
  a.amount.cents === b.amount.cents &&
  a.passage?.text === b.passage?.text &&
  a.passage?.startOffset === b.passage?.startOffset &&
  a.passage?.endOffset === b.passage?.endOffset

type Listener = () => void

/** A press that can start a run: as the finger or the key went down, and at
 * its click. */
type Press = { down: PressMoment; up: PressMoment }

/** Why a run's calls ended: the page was put away (`leave`). */
const LEFT = Symbol('left')

/**
 * A newcomer's first tip, from the sheet's open to the tip handed to the
 * bar. One per page: the account it makes is the browser's.
 *
 * The rule it keeps: nothing reads as sent until the bar's controller has
 * the server's acceptance. Every way out before that says nothing was
 * sent.
 */
export function createFlow(deps: Deps) {
  const { services, ui, lock } = deps
  const after =
    deps.after ??
    ((ms: number, run: () => void) => {
      const id = setTimeout(run, ms)
      return () => clearTimeout(id)
    })
  const mark = deps.mark ?? (() => {})
  const now = deps.now ?? (() => Date.now())
  const activation =
    deps.activation ??
    (() => {
      try {
        return navigator.userActivation?.isActive ?? true
      } catch {
        return true
      }
    })

  let view: View = { name: 'preparing' }
  let intent: TipIntent | null = null
  let prepared: Prepared | null = null
  /** The offer as first read, before its challenge came (`prepare`). */
  let early: Offer | null = null
  /** The run under way: its mode and gift, kept after its challenge is
   * used (a challenge is good for one passkey only). */
  let run: Offer | null = null
  /** A tip being saved, and the request it is saved under: the same one
   * until its outcome is known, so it is never saved twice. */
  let saving: { tip: TipIntent; request: FirstPress } | null = null
  /** A tip of this account was to be saved, and the network is cheap again:
   * the account's deploy, which its fee stopped, is asked for once more. */
  let cheaper = false
  let preparing: Promise<void> | null = null
  let passkey: CreatedPasskey | null = null
  let account: OpenedAccount | null = null
  /** The title of the article the tip under way is for. */
  let intentTitle: string | null = null
  /** The pressed line's anchor, so a way to the article opens on it. */
  let intentAnchor: string | null = null
  /** The writer's payout address the article page was rendered with: a
   * first tip held by Quilltip is signed to this address only. */
  let intentPayTo: string | null = null
  /** The last press: what the bar's button, or the sheet, names now. The
   * sheet's primary sends this one, whatever was pressed before it. */
  let asked: {
    tip: TipIntent
    title: string | null
    anchor: string | null
    payTo?: string | null
  } | null = null
  /** A press on Try again waits for its new challenge: it is for the tip
   * whose prompt it closed, which the sheet names until its prompt is up. An
   * opening for another tip meanwhile waits in `asked`, as while a prompt is
   * up. */
  let repeating = false
  /** The tip of the last press, until a passkey or a run fixes one. */
  const takeAsked = () => {
    if (!asked || passkey || run || repeating) return
    intent = asked.tip
    intentTitle = asked.title
    intentAnchor = asked.anchor
    intentPayTo = asked.payTo ?? null
  }
  /** The user the opened account signed in as (the bar's check). */
  let accountUser: string | null = null
  /** The one openAccount call in flight. */
  let opening: Promise<OpenedAccount> | null = null
  /** The last openAccount had no answer: the account may exist. */
  let accountUnknown = false
  /** The last openAccount said the registration ran out of time. */
  let accountExpired = false
  /** This passkey's registration was sent once more after no answer. */
  let resent = false
  /** The account's deploy was asked for once more after it failed. */
  let accountRetried = false
  /** The sheet is closed (dismissed, not reopened). */
  let closed = false
  /** This reader's flow ended (a sign-out): nothing asked for before it is
   * kept. */
  let ended = false
  /** How many times the flow was let go (`stop`): an answer to a press made
   * before then is nobody's now. */
  let stops = 0
  /** Sign-outs seen beginning in this browser (`signingOut` turning true),
   * and whether one was under way at the last look. */
  let signOutsBegun = 0
  let signingOutNow = false
  /** Looks at `signingOut`: true now, and counted if it just began. */
  const lookSigningOut = () => {
    const now = deps.signingOut?.() === true
    if (now && !signingOutNow) signOutsBegun += 1
    signingOutNow = now
    return now
  }
  /** What "another tab" stands over when this tab has an account under way
   * (a passkey made, or a signed-in start): that tab letting go brings it
   * back, never the start that makes a new passkey. */
  let underOtherTab: View | null = null
  /** The unused challenge of a line let go, or of a sheet closed, waits for
   * this tab's next press (`keepUnused`). */
  let kept = false
  /** A signed-in reader whose practice money never started: the start
   * asks for the gift with no passkey. */
  let signedInStart = false
  /** A signed-in start from a reloaded page: the passkey that made its
   * account, with the reader it belongs to. Its "Sign in and tip" signs in
   * with this passkey only, and only while that reader is signed in. */
  let signInCredential: ReturnType<typeof firstTipWriter.unaskedCredential> =
    null
  /** The credential of this signed-in start, if it is the reader's now. */
  const ownCredential = (): string | null =>
    signInCredential && signInCredential.user === deps.sessionUser?.()
      ? signInCredential.credentialId
      : null
  /** "Sign in and tip" is on the sheet: the challenge of its passkey is
   * asked for now, so the first tap opens the prompt. That passkey is the
   * one this page made ('passkey' stands for one with no id), or the one of
   * a signed-in start. */
  const readyOwnSignIn = () => {
    const own = passkey ? account?.account : ownCredential()
    if (typeof own === 'string' && own !== 'passkey')
      void services.readySignIn?.(own)
  }
  let preparedAt = 0
  /** The offer was asked for with no sheet open, for a press on the bar
   * itself (`arm`). */
  let armed = false
  /** Whether this tab has the browser's one place is known (`arm`). */
  let placed: Promise<void> | void
  /** Who wants that press ready, each until it lets go of it (`disarm`): the
   * chosen line, and a press that waits. A sheet or the wallet help opened
   * over the bar takes the press, and gives it back as it closes
   * (`giveBack`). */
  const wants = new Set<unknown>()
  /** Closed with the passkey's prompt up: given back once that ends. */
  let closedOver = false
  /** Such a press that was stopped, while the sheet that says so opens
   * (`open`). */
  let resumed: TipIntent | null = null
  /** When the primary was pressed while the sheet prepared, or null. The
   * press belongs to one opening of the sheet (so to its one tip), and
   * goes with it: at the close, and at the next open. */
  let heldAt: number | null = null
  /** The sheet the held press was made in (`ui.shown()` at the press). */
  let heldSheet: unknown = null
  /** What its button promised: the offer read by then, if any. */
  let heldMode: Offer['mode'] | null = null
  /** How it began, and XLM's price as it was held. */
  let heldDown: PressMoment | null = null
  let heldPrice: Promise<number | null> = Promise.resolve(null)
  const readPrice = () => services.notePress().catch(() => null)
  const holdPress = (
    at: number,
    sheet: unknown,
    mode: Offer['mode'] | null | undefined = offered()?.mode,
    own = { down: began ?? pressMoment(), price: readPrice() }
  ) => {
    heldAt = at
    heldDown = own.down
    heldPrice = own.price
    heldSheet = sheet
    heldMode = mode ?? null
    began = null
  }
  /** The held press that create() is called for just now (preparedFor), or
   * null for a press of its own. */
  let standsFor: {
    at: number
    sheet: unknown
    mode: Offer['mode'] | null
    down: PressMoment
    price: Promise<number | null>
  } | null = null
  /**
   * create() holds its press for an answer. A press that stands for a held
   * one waits a second time (the offer came, the lock's answer or the next
   * challenge has not): it keeps that press's time, beginning, price, sheet
   * and promise, so HELD_PRESS_MS counts from the finger and never starts
   * again.
   */
  const holdThisPress = () => {
    const from = standsFor
    if (from) holdPress(from.at, from.sheet, from.mode, from)
    else holdPress(now(), ui.shown?.() ?? null)
  }
  /** The offer as last read, for a start. */
  const offered = (): Offer | null => prepared ?? early
  /** The flow's own create(), for a held press that comes due. */
  let createNow: () => void = () => {}
  /** The press that waited and goes on just now (`onceReady`, a held one):
   * when it was made, its two ends where they were kept, and XLM's price
   * then. */
  let repeatedTap: {
    at: number
    press: Press | null
    price: Promise<number | null>
  } | null = null
  /** The tap that waits for its challenge there: the latest one, and never
   * one of a sheet that was closed since. */
  let waitingTap: object | null = null
  /**
   * A tap on a passkey's sign-in came before the prompt's challenge: the
   * view is as it was, and the same tap opens the prompt once the challenge
   * is here. Only while the browser still counts it, in HELD_PRESS_MS, with
   * the same reader and view on the same sheet, and once a tap: else the
   * next tap does.
   */
  const onceReady = (error: unknown, repeated: unknown, tap: () => void) => {
    const ready = error instanceof NewcomerError && error.detail.ready
    if (!ready || repeated !== null) return
    const [at, here, sheet] = [now(), view, ui.shown?.()]
    const [made, price] = [press, runPrice]
    const reader = deps.sessionUser?.()
    const mine = (waitingTap = {})
    ready.then(
      () => {
        if (waitingTap !== mine || view !== here) return
        if (closed || ui.shown?.() !== sheet) return
        // Another account, or a sign-out, in another tab since the tap.
        if (deps.sessionUser?.() !== reader) return
        if (now() - at > HELD_PRESS_MS || !activation()) return
        repeatedTap = { at, press: made, price }
        try {
          tap()
        } finally {
          repeatedTap = null
        }
      },
      () => {}
    )
  }
  /** The bar's press is ready no more: this browser's one place goes back,
   * and the challenge stays for the next press. Nothing under way is
   * touched. */
  const unready = () => {
    if (!armed || inFlight()) return
    armed = false
    closed = true
    keepUnused()
    lock.release()
    lock.drop?.()
  }
  /** The bar's press, ready again as before something opened over it. */
  const giveBack = () => {
    closedOver = false
    if (wants.size) void makeReady()
  }
  /** A prompt has ended with no passkey and no sheet: the bar's press is
   * ready again, or, with nothing that wants it, this browser's one place
   * goes back, so no other tab is told that a tip is being made here. */
  const backToBar = () => {
    giveBack()
    if (armed || ui.shown?.()) return
    closed = true
    keepUnused()
    lock.release()
    lock.drop?.()
  }
  /** A press on the bar waits for this passkey step: its one end is told. */
  let followed = false
  const follow = (done?: (end: PressEnd) => void) => {
    followed = true
    const stop = api.subscribe(() => {
      if (view.name === 'prompting') {
        if (view.slow === 'device' && intent) ui.open(intent)
        return
      }
      // Try again there: the same press, asked once more.
      if (view.name === 'preparing' && view.held) return
      stop()
      followed = false
      const note = view.name === 'start' ? view.note : null
      const inBar = note && BAR_NOTES.has(note) && !closed && intent
      done?.(view.name === 'away' ? 'made' : inBar ? note : null)
      // The passkey is made, and the bar carries the rest; or the page
      // let the flow go (a sign-out).
      if (view.name === 'away' || closed || !intent) return
      // No passkey made, and the same press is good: back to the bar it
      // was made on, ready again.
      if (inBar) {
        view = { name: 'start', note: null }
        ui.close()
        closed = false
        backToBar()
        return
      }
      // A sheet already open says so itself, for the tip it names.
      if (ui.shown?.()) return
      resumed = intent
      ui.open(intent)
    })
  }
  /** The last press that can lead to a handed tip: when it was made, by the
   * clock that runs on while the phone sleeps, when its finger went down, and
   * XLM's price then. */
  let runPress = 0
  let runDown: RequestClocks = { steady: null, wall: 0 }
  let runPrice: Promise<number | null> = Promise.resolve(null)
  /** That press at its two ends, and the beginning of the click the page
   * handles now, where it saw one (`pressBegan`): taken once. */
  let press: Press | null = null
  let began: PressMoment | null = null
  const notePress = () => {
    const up = pressMoment()
    press = repeatedTap?.press ?? { down: began ?? up, up }
    began = null
    runPress = repeatedTap?.at ?? now()
    runDown = { steady: press.down.steady, wall: press.down.at }
    // A press that waited keeps the price it was made at. Where none could be
    // read then, it is read once more.
    runPrice = repeatedTap
      ? repeatedTap.price.then((price) => price ?? readPrice())
      : readPrice()
  }
  /** Whose gift this browser knew of (`giftMark`) as this start opened, or as
   * the run began, and of its own gift since. */
  let marked: string | null = null
  const markGift = (reader: string | null) => {
    giftMark.set(reader)
    marked = reader
  }
  /**
   * Whether this press may still become its reader's first tip. Another tab
   * may have made one meanwhile, also while the finger was down: the server
   * then answers with the same gift, and this tab would send one more tip
   * that nobody meant. Not where:
   * - the gift has come to this browser since this start opened, or its run
   *   began, and not by this flow;
   * - the session changed under the finger or the key;
   * - a tip of this reader ended since it went down, or is on its way.
   * A browser that refuses its storage does not say, and could not send.
   * No reader yet: the account is new. A tip that is only saved asks for no
   * gift, and the server keeps one of them.
   */
  const mayStart = (): boolean => {
    const reader = accountUser
    if (!reader || !press || run?.mode === 'save') return true
    const { down, up } = press
    if (down.pair !== null && down.pair !== up.pair) return false
    if (giftMark.had(reader) && marked !== reader) return false
    return (
      mayBecomeTip(reader, down.at, down.stood) &&
      mayBecomeTip(reader, down.at, up.stood)
    )
  }
  /** The press is let go: nothing is asked for and nothing is sent, the sheet
   * closes, and its line stays chosen for the next press. The bar says so, to
   * the reader who pressed: whoever came under their finger hears nothing. */
  const dropPress = () => {
    const was = press?.down.pair ?? null
    const now = pressMoment().pair
    const theirs = now === null ? was === null : readerOf(now) === accountUser
    dropRun(null)
    const stands = firstTip.get().phase
    if (theirs && intent && (stands === 'idle' || stands === 'refused'))
      firstTipWriter.set({
        phase: 'refused',
        id: tipId(),
        articleId: intent.articleId,
        notSent: true,
        earlier: true,
      })
    closed = true
    set({ name: 'preparing', gone: true })
    ui.close(true)
  }
  /** The run of this press: its sheet closes, and the bar carries it. */
  const startRun = () => {
    if (!mayStart()) return dropPress()
    marked = giftMark.of()
    nextRun()
    set({ name: 'away' })
    barOpening()
    limitAfter()
    ui.close()
    goOn(runId)
  }
  let stopRefresh: (() => void) | null = null
  let stopDispose: (() => void) | null = null
  let stopLetGo: (() => void) | null = null
  /** The sheet now showing this flow (`sheetShown`), if it said so. */
  let shownSheet: object | null = null
  let runId = 0
  /** Ends a wait of the run under way (its watch let go at once). */
  let runEnded: (() => void) | null = null
  /** A new run, or none: the run under way ends here. */
  const nextRun = () => {
    runId += 1
    runEnded?.()
    runEnded = null
  }
  let stopTimer: (() => void) | null = null
  let stopLimit: (() => void) | null = null
  /** The runs whose calls are not over yet. A new run leaves an old one's
   * calls to their late answers; a sign-out ends them all (`stop`), so none
   * goes on to sign or ask for a reader who left. */
  const running = new Set<AbortController>()
  const startCalls = () => {
    const calls = new AbortController()
    running.add(calls)
    return calls
  }
  const endCalls = (calls: AbortController, why?: symbol) => {
    running.delete(calls)
    calls.abort(why)
  }
  /** Whether the bar shows the opening wait now. */
  let barWaiting = false
  /** An account is being opened, not yet answered. */
  let accountOpening = false
  /** "Try again" asked for the account's deploy once more: its answer goes on
   * with that press. */
  let retrying = false
  const listeners = new Set<Listener>()

  const set = (next: View) => {
    view = next
    listeners.forEach((listener) => listener())
    if (view.name === 'away') closedOver = false
    else if (closedOver && view.name !== 'prompting') backToBar()
  }
  const failureOf = (error: unknown): NewcomerFailure =>
    error instanceof NewcomerError ? error.kind : 'failed'
  /** The answer to a press, dropped once the flow was let go since (`end`). */
  const forThisPress = <T>(
    answer: Promise<T>,
    done: (value: T) => void,
    failed: (error: unknown) => void
  ) => {
    const mine = stops
    answer.then(
      (value) => {
        if (stops === mine) done(value)
      },
      (error) => {
        if (stops === mine) failed(error)
      }
    )
  }
  /** The start for a signed-in reader: their account, and no passkey.
   * `refused`: made by a passkey refused as signed in, not by the sheet's
   * opening for a signed-in reader. */
  let refusedStart = false
  /** Who this start is for: the account of the page it opened on, never one
   * that another tab stored since. Only this reader's press goes on. */
  let openedFor: string | null = null
  const startSignedIn = (refused = false) => {
    signedInStart = true
    refusedStart = refused
    openedFor = services.pageReader?.() ?? deps.sessionUser?.() ?? null
    // Refused as signed in: whatever gift this browser knows of came before
    // this start, by another tab.
    marked = refused ? null : giftMark.of()
    account = { account: services.account() }
    signInCredential = firstTipWriter.unaskedCredential?.() ?? null
  }
  /**
   * A refusal's signed-in start, with no tip under way, ends once this page
   * holds no session (signed out elsewhere): the passkey start again. So does
   * one whose press was refused since: nobody here can try it again.
   * True when it ended.
   */
  const sessionLeft = (): boolean => {
    if (!refusedStart || !signedInStart || passkey || accountOpening)
      return false
    if (run && view.name !== 'refused') return false
    if (deps.signedIn?.() !== false) return false
    if (run) {
      dropRun(accountUser)
      view = { name: 'preparing' }
    }
    refusedStart = false
    signedInStart = false
    account = null
    signInCredential = null
    return true
  }
  // Unique to this page: a tip a reloaded page says was not sent never
  // shares an id with this page's own runs.
  const pageMark = Math.random().toString(36).slice(2, 10)
  const tipId = () => `first-tip-${pageMark}-${runId}`
  /** The run whose tip ended in the store (the bar ended it when tipping
   * went off there, or the run itself refused it). Kept here: a reader
   * change that sets the store to idle never makes it writable again. */
  let endedTip: string | null = null
  const noteEnded = () => {
    const state = firstTip.get()
    if (state.phase === 'refused' && state.id === tipId()) endedTip = state.id
  }
  const stopEndWatch = firstTip.subscribe(noteEnded)
  /** The bar ended this run's tip: the run goes on for the account, and
   * writes no more of the tip. */
  const barEnded = () => {
    noteEnded()
    return endedTip === tipId()
  }

  /** Where the bar's words are in this run (BAR_STAGES). */
  let stage: BarStage = 'opening'
  /** The server last said this account is not open yet. Kept over a run
   * that ended so: the next one opens it first. */
  let notOpen = false
  /** The run's words go on to `next`, never back to an earlier one. */
  const barAt = (next: BarStage) => {
    if (BAR_STAGES.indexOf(next) <= BAR_STAGES.indexOf(stage)) return
    stage = next
    if (!barWaiting) return
    barSay()
    if (next === 'money') barSlowLater()
  }
  /** Said once the words of this stage have stood for a while. */
  const barSlowLater = () => {
    stopTimer?.()
    stopTimer = after(SLOW_AFTER_MS, () =>
      barAt(stage === 'money' ? 'moneySlow' : 'openingSlow')
    )
  }
  /** The bar: the tip is taken, and a run starts. An account known to be
   * open only waits for its practice money. One that is asked for first
   * (`cheaper`) may not be. */
  const barOpening = () => {
    stage = account && !notOpen && !cheaper ? 'money' : 'opening'
    barSay()
    barSlowLater()
  }
  /** The request a run's gift ask names its tip by. */
  let askedAs: { id: string; requestId: string } | null = null
  const barSay = () => {
    if (!intent || barEnded()) return
    barWaiting = true
    const slow = stage === 'openingSlow' || stage === 'moneySlow'
    firstTipWriter.set({
      phase: 'opening',
      id: tipId(),
      articleId: intent.articleId,
      passage: intent.passage,
      amount: intent.amount,
      ...(run?.mode === 'save'
        ? {
            words: savedWords.saving,
            detail: slow ? savedWords.savingSlow : '',
          }
        : { detail: words[stage] }),
      ...(askedAs?.id === tipId() ? { requestId: askedAs.requestId } : {}),
      about: {
        amount: intent.amount.short ?? intent.amount.display,
        writer: intent.writer,
        title: intentTitle,
      },
    })
  }
  /** While the bar waits, the store hears that this attempt goes on, so
   * its backstop never ends a tip whose answer may still land. */
  const limitAfter = () => {
    stopLimit?.()
    const id = tipId()
    const beat = () => {
      stopLimit = after(ALIVE_EVERY_MS, () => {
        if (!barWaiting || tipId() !== id) return
        firstTipWriter.alive(id)
        beat()
      })
    }
    beat()
  }
  const barRefused = (why?: 'again' | 'unanswered' | false) => {
    stopTimer?.()
    stopLimit?.()
    barWaiting = false
    if (!intent || barEnded()) return
    firstTipWriter.set({
      phase: 'refused',
      id: tipId(),
      articleId: intent.articleId,
      ...(why ? { [why]: true as const } : {}),
    })
  }
  /** The ready tip has no press price: it ends now, unsent, with nothing
   * signed ("The tip was not sent. You were not charged."). */
  const barUnpriced = () => {
    stopTimer?.()
    stopLimit?.()
    barWaiting = false
    if (!intent || barEnded()) return
    firstTipWriter.set({
      phase: 'refused',
      id: tipId(),
      articleId: intent.articleId,
      notSent: true,
      unconfirmed: true,
      about: {
        amount: intent.amount.short ?? intent.amount.display,
        writer: intent.writer,
        title: intentTitle,
      },
    })
  }
  const barReady = (
    priceUsd: number,
    { wall, steady }: RequestClocks,
    first?: FirstTipRequest
  ) => {
    stopTimer?.()
    stopLimit?.()
    barWaiting = false
    if (!intent || barEnded()) return
    mark('qt:first-tip:ready')
    // These words stay under "Sending $1" through the bar's own sending,
    // until Sent.
    firstTipWriter.set({
      phase: 'ready',
      id: tipId(),
      articleId: intent.articleId,
      passage: intent.passage,
      amount: intent.amount,
      detail: words.moneyReady,
      // A signed-in start's account is the session's own.
      // The user the account opened as, or the signed-in reader who
      // pressed: never whoever this page's session is by then.
      account: accountUser,
      priceUsd,
      pressedAt: wall,
      steady,
      ...(first ? { first } : {}),
      about: {
        amount: intent.amount.short ?? intent.amount.display,
        writer: intent.writer,
        title: intentTitle,
      },
    })
  }

  /** Gives a prepared challenge back (it aged, or no press can use it). */
  const disposePrepared = () => {
    stopRefresh?.()
    stopRefresh = null
    if (prepared) services.dispose?.(prepared.create)
    prepared = null
    kept = false
  }
  /**
   * Nothing is pressed now: an unused challenge stays for this tab's next
   * press, until it is used or ages. The server counts each one it gives,
   * for this reader's network too, so a reader who looks at many lines asks
   * for one. An offer with nothing to press on costs nothing to ask again.
   */
  const keepUnused = () => {
    if (asksPasskey(prepared)) kept = true
    else disposePrepared()
  }
  /** Older than the server keeps it. */
  const aged = () => now() - preparedAt > PREPARED_MAX_MS
  /** Asked for before it ages past what the server keeps. The start is
   * drawn again when the answer comes, or fails, so its primary always
   * says what a press does now. */
  const refreshLater = () => {
    stopRefresh?.()
    stopRefresh = after(PREPARED_MAX_MS, () => {
      stopRefresh = null
      if (passkey || view.name === 'prompting') return
      // A signed-in start has no challenge that ages: its offer stays until
      // the new one is here, so a press meanwhile sends.
      const stays = signedInStart && !closed
      if (!stays) disposePrepared()
      // With no sheet open it is not asked for again on its own: the next
      // line, or the sheet, asks.
      if (armed || closed) {
        unready()
        return
      }
      // With the offer gone, a button under "You are offline" says "Try
      // again": drawn now, not only with the answer.
      if (asksAgain()) set({ ...view })
      void prepare(stays).then(startAgain, () => {
        // Nothing says that the old offer still holds.
        disposePrepared()
        if (view.name === 'start') set({ ...view })
      })
    })
  }
  /** `arm`, for whoever wants it. */
  const makeReady = async (): Promise<void> => {
    if (armed && prepared && aged()) disposePrepared()
    if (armed && (prepared || preparing))
      return void (await Promise.allSettled([
        preparing,
        placed,
        nextChallenge(),
      ]))
    // A refusal whose session has gone stops no press. One that still shows
    // hears it by itself (`sessionChanged`).
    if (closed) sessionLeft()
    if (passkey || run) return
    if (signedInStart || ui.shown?.() || inFlight()) return
    if (view.name !== 'preparing' && view.name !== 'start') return
    if (services.support() !== 'yes') return
    stopDispose?.()
    stopLetGo?.()
    stopDispose = stopLetGo = null
    if (prepared && aged()) disposePrepared()
    closed = ended = kept = false
    armed = true
    placed = lock.prime?.()
    await prepare().then(() => {
      // Nothing for a press here: the one place is not held for it.
      if (armed && prepared && !sendsNow(prepared)) {
        lock.release()
        lock.drop?.()
      }
    }, unready)
    await Promise.allSettled([nextChallenge(), placed])
  }
  /** `anew`: also with an offer here, which stays until the answer comes. */
  const prepare = (anew = false): Promise<void> => {
    if (prepared && !anew) return Promise.resolve()
    preparing ??= services
      .prepare((offer) => {
        if (ended) return
        early = offer
        // Said with the sheet, not once the challenge is here too.
        if (view.name === 'preparing') set({ ...view })
      }, signedInStart)
      .then((answer) => {
        // Arrived after its reader signed out: given back at once.
        if (ended) {
          services.dispose?.(answer.create)
          return
        }
        // The one before, unless this answer goes on with it.
        if (prepared && prepared.create !== answer.create)
          services.dispose?.(prepared.create)
        prepared = answer
        preparedAt = now()
        refreshLater()
        if (closed) keepUnused()
      })
      .finally(() => {
        preparing = null
      })
    return preparing
  }

  /**
   * A prompt uses its challenge, and the next one is asked for as it ends:
   * null with one here, else the wait for it. One that does not come leaves
   * nothing prepared, so the next press asks again and says why.
   */
  const nextChallenge = (): Promise<unknown> | null => {
    const offer = prepared
    const coming = (offer && services.nextChallenge?.(offer.create)) || null
    coming?.catch(() => {
      if (prepared === offer) disposePrepared()
    })
    return coming
  }

  /** Why prepare() failed, as the start sheet says it: which limit, or
   * offline only when the network did not answer. */
  const prepareNote = (error: unknown): StartNote => {
    if (error instanceof NewcomerError && error.kind === 'busy')
      return error.detail.busy === 'requests'
        ? 'busy-requests'
        : error.detail.busy === 'shared'
          ? 'busy-shared'
          : 'busy-network'
    const kind = failureOf(error)
    if (kind === 'page-retired') return 'page-retired'
    return kind === 'network' ? 'offline' : 'not-started'
  }

  /** Another tab has the lock. */
  const otherTab = () => {
    underOtherTab = passkey || signedInStart ? view : null
    set({ name: 'other-tab' })
  }

  /** A start with no answer from the server: its button says "Try again",
   * and a press asks again and sends nothing. */
  const asksAgain = () =>
    view.name === 'start' &&
    !prepared &&
    (signedInStart ||
      view.note === 'offline' ||
      view.note === 'not-started' ||
      Boolean(view.note?.startsWith('busy-')))

  /** The start sheet, or what stands in for it before the press. */
  const showStart = (note: StartNote | null) => {
    // A passkey made before a reload whose answer was lost: never a new
    // one; the sign-in with it finds out.
    if (prepared?.lost && !passkey && !signedInStart) {
      passkey = prepared.lost
      accountUnknown = true
      resent = true
      // Its challenge is asked for now, so "Sign in and tip" opens the
      // prompt in its first tap.
      const { lost } = passkey.passkey as { lost?: string }
      if (lost) void services.readySignIn?.(lost)
      set({ name: 'account-failed', reason: 'unknown' })
      return
    }
    if (prepared?.keys === 'no') {
      set({ name: 'no-gift', why: 'key' })
      return
    }
    if (prepared?.mode === 'none') {
      set({ name: 'no-gift', why: 'practice' })
      return
    }
    // A signed-in start's press sends with no prompt, so it is never held:
    // its button comes once the offer and the answer to the lock's first
    // ask are both here. Until then nothing is there to press.
    const placing = signedInStart && prepared ? lock.asking?.() : null
    if (placing) {
      set({ name: 'preparing' })
      void placing.then(() => {
        // A sheet closed meanwhile shows nothing; its next opening reads
        // the offer and the lock again.
        if (!closed && signedInStart && prepared) preparedFor(note)
      })
      return
    }
    set({ name: 'start', note })
  }

  /**
   * The prepared answer arrived for a sheet still preparing: the start, or,
   * for a press held meanwhile, that press, once. The press is let go if
   * the sheet is closing (shown no more before its body unmounts), or if
   * the start has a note to read first (why a new passkey is asked for).
   * Late (past HELD_PRESS_MS, or the browser no longer counts the press),
   * the start asks for one more tap. Never a second prompt: create() sends
   * only from 'start'.
   *
   * Where the browser has no `navigator.userActivation`, `activation`
   * says true and only the clock and the checks above guard the press. A
   * press the browser no longer allows is refused by WebAuthn, and the
   * start then says the prompt was cancelled.
   */
  const preparedFor = (note: StartNote | null) => {
    if (view.name !== 'preparing') return
    const at = heldAt
    heldAt = null
    const heldIn = heldSheet
    heldSheet = null
    const promised = heldMode
    heldMode = null
    // A closed sheet holds no press: dismiss() lets it go as it sets
    // `closed`, and create() holds none after. Another opening of the
    // sheet does not inherit it, even before its body's open() runs.
    const letGo =
      at === null ||
      note !== null ||
      (ui.shown && (heldIn === null || ui.shown() !== heldIn))
    // A press whose button promised another end (saved, or sent) is asked
    // for once more, under the words that hold now.
    const turned = (promised ?? 'grant') !== prepared?.mode
    const late =
      at !== null && (turned || now() - at > HELD_PRESS_MS || !activation())
    if (letGo || late) repeating = false
    // Held where no sheet of the flow's shows (the wallet help): said there.
    const here = letGo && at !== null && !note && !heldIn && !closed
    showStart(here ? 'tap-again' : note)
    if (!letGo && current().name === 'start') {
      if (late) set({ name: 'start', note: 'tap-again' })
      else if (at !== null) {
        // It goes on as the press it was, also where another tap on the page
        // came meanwhile.
        const [down, price] = [heldDown ?? pressMoment(), heldPrice]
        standsFor = { at, sheet: heldIn, mode: promised, down, price }
        repeatedTap = { at, press: null, price }
        began = down
        try {
          createNow()
        } finally {
          standsFor = repeatedTap = began = null
        }
      }
    }
    repeating = false
  }
  /** A new offer came under a start that shows: drawn as that offer has it,
   * under the same note. */
  const startAgain = () => {
    if (view.name === 'start') showStart(view.note)
  }
  /** The start again, on the offer that is here or a new one. */
  const startOver = () => {
    if (prepared) return showStart(null)
    set({ name: 'preparing' })
    void prepare().then(() => preparedFor(null), notPrepared)
  }
  /** The view now (read again after a call that may have changed it). */
  const current = (): View => view
  /** The prepare failed: said on the start; a held press is let go. */
  const notPrepared = (error: unknown) => {
    heldAt = null
    repeating = false
    set({ name: 'start', note: prepareNote(error) })
  }

  /** Whether a press could ask for a passkey on this answer. */
  const asksPasskey = (answer: Prepared | null): answer is Prepared =>
    answer !== null &&
    answer.mode !== 'none' &&
    answer.keys !== 'no' &&
    !answer.lost
  /** And with no sheet first: never for a tip that is only saved, which the
   * sheet says before the passkey. */
  const sendsNow = (answer: Prepared | null): answer is Prepared =>
    asksPasskey(answer) && answer.mode === 'grant'

  let stopPrompt: (() => void) | null = null
  /** A press on Try again while the prompt was up: the run it ended starts
   * once more when its new challenge is here (preparedFor). */
  let againAt: { at: number; sheet: unknown } | null = null
  /**
   * The system's passkey prompt is up. A person who never saw it, or whose
   * browser shows none, is told so after PASSKEY_HINT_MS and given a way
   * out, in place of a button that only spins until the prompt's own limit.
   */
  const promptUp = (again = false) => {
    againAt = null
    set({ name: 'prompting' })
    const prompt = services.passkeyPrompt
    if (!prompt) return
    const look = (ms: number) => {
      stopPrompt?.()
      stopPrompt = after(ms, () => {
        stopPrompt = null
        if (view.name !== 'prompting') return
        const slow = prompt.open() ? 'device' : 'server'
        if (view.slow !== slow)
          set({
            name: 'prompting',
            slow,
            ...(again && slow === 'device' ? { again: true as const } : {}),
          })
        look(PROMPT_LOOK_MS)
      })
    }
    look(PASSKEY_HINT_MS)
  }

  /** A tip is between its press and the bar: its intent is fixed. */
  const inFlight = () =>
    view.name === 'prompting' ||
    view.name === 'away' ||
    view.name === 'still-opening'

  /** Once a passkey or a run exists, the tip is the press that made it: the
   * sheet always names the tip Try again sends. */
  const ownIntent = () =>
    inFlight() || passkey || run || repeating ? intent : null

  /** The account: one call in flight, shared by every run that needs it. */
  const openTheAccount = (run?: AbortSignal): Promise<OpenedAccount> => {
    if (account) return Promise.resolve(account)
    const mine = stops
    opening ??= (async () => {
      accountOpening = true
      try {
        const opened = await services.openAccount(passkey!, run)
        if (stops === mine) accountOpened(opened)
        return opened
      } catch (error) {
        if (stops !== mine) throw error
        const kind = failureOf(error)
        // No answer, or a registration that ran out of time: the account may
        // exist; Try again finds out by signing in with this passkey.
        // No answer, a registration that ran out of time, or any failure
        // after the answer was sent: the account may exist. The bounded
        // path follows (one resend, then the sign-in), never a replay.
        if (
          kind === 'network' ||
          kind === 'expired' ||
          kind === 'failed' ||
          kind === 'page-retired'
        )
          accountUnknown = true
        accountExpired = kind === 'expired'
        throw error
      } finally {
        if (stops === mine) {
          accountOpening = false
          opening = null
        }
      }
    })()
    return opening
  }
  /** The account exists. If the sheet already said it did not open (the
   * 30 s end came first), it says now what is true. */
  const accountOpened = (opened: OpenedAccount) => {
    account = opened
    accountUser = typeof opened.user === 'string' ? opened.user : null
    accountUnknown = false
    accountExpired = false
    if (view.name === 'account-failed')
      set({ name: 'refused', reason: 'network' })
    // Whose tip this is, for a sheet that tells of it.
    else listeners.forEach((listener) => listener())
  }
  /** This browser's key; a failure here is the browser's, not the
   * network's (some private windows keep nothing). */
  const keyOrRefuse = async (signal?: AbortSignal, reader?: string | null) => {
    try {
      return await services.deviceKey({ signal, reader })
    } catch (error) {
      // Dropped (the run ended, or its reader changed): no answer, not this
      // browser's failure.
      if (error instanceof NewcomerError && error.kind === 'network')
        throw error
      throw new NewcomerError('failed', 'device')
    }
  }
  const refusalOf = (error: unknown): Refusal =>
    error instanceof NewcomerError && error.cause === 'device'
      ? 'device'
      : 'network'

  /**
   * A sign-in that ended as someone other than the reader who pressed: no
   * grant is asked and nothing is sent, the sheet says so, and nothing of
   * the first reader's run stays (as at a sign-out): its tip ends, its
   * practice key and mark here go, and the next open by the account now
   * signed in starts afresh. With its sheet closed (it closes for the wait)
   * that sheet opens to say it, and that opening keeps these words.
   */
  const otherAccount = (
    reader: string | null,
    reason: 'other-account' | 'reader-changed' = 'other-account'
  ) => {
    barRefused()
    dropRun(reader)
    set({ name: 'refused', reason })
    if (!intent || ui.shown?.()) return
    resumed = intent
    ui.open(intent)
  }

  /** Nothing of `reader`'s run stays here: their mark and keys (by their own
   * account), the run's state, and the tab's lock. Says nothing. */
  const dropRun = (reader: string | null) => {
    // Only what this browser kept for that reader: their mark, and the keys
    // of the account a call of theirs read (never the account read last,
    // which may already be the next reader's).
    if (reader && giftMark.had(reader)) giftMark.clear()
    if (reader) void services.forgetGiftKey({ reader }).catch(() => {})
    nextRun()
    stopTimer?.()
    stopLimit?.()
    stopRefresh?.()
    stopTimer = stopLimit = stopRefresh = null
    barWaiting = false
    notOpen = false
    if (prepared) services.dispose?.(prepared.create)
    prepared = null
    passkey = null
    resent = false
    account = null
    accountUser = null
    run = null
    signedInStart = false
    signInCredential = null
    accountUnknown = false
    accountExpired = false
    saving = null
    accountRetried = cheaper = false
    lock.release()
    lock.drop?.()
  }

  /** A press on a phone whose practice key the server no longer renews
   * on this session: the reader who pressed, and the account's own passkey
   * once the server has named it. One passkey sign-in, then this phone's
   * key, never a first grant. */
  let renewal: Renewal | null = null

  /** The passkey sign-in of a renewal, then this phone's key. The renewal
   * view stays up meanwhile, with its button loading. */
  const confirmRenewal = () => {
    const mine = renewal
    if (!mine?.credential || mine.busy || !services.signInWithPasskey) return
    const repeated = repeatedTap
    const busy = (on: boolean) => {
      mine.busy = on
      if (renewal === mine) set({ ...view })
    }
    busy(true)
    services
      .signInWithPasskey({ passkey: { lost: mine.credential } })
      .then(
        async (opened) => {
          if (renewal !== mine) return
          // The session could not be read yet right after the sign-in:
          // nothing is known, so nothing is said or cleared, and the same
          // view offers the sign-in again.
          if (!opened.user) {
            busy(false)
            return
          }
          // Signed in as someone else: nothing is asked for them here.
          if (opened.user !== mine.reader) {
            renewal = null
            otherAccount(mine.reader)
            return
          }
          // This phone's key for that reader: a key request, no grant.
          const { practiceHereAfterSignIn } = await import('./practiceHere')
          await practiceHereAfterSignIn(services).run({ user: opened.user })
          if (renewal !== mine) return
          // Another reader signed in meanwhile (another tab): this press
          // ended for them, and the sheet says so.
          if ((deps.sessionUser?.() ?? opened.user) !== mine.reader) {
            renewal = null
            set({ name: 'refused', reason: 'reader-changed' })
            return
          }
          // Done here: the tip waits for its own press. The sheet closes on
          // the renewal view, its button still loading; the next open
          // starts afresh (open()).
          mine.done = true
          ui.close()
        },
        (error) => {
          // No prompt, or it was closed: the same view; the next tap asks
          // again.
          busy(false)
          if (renewal === mine) onceReady(error, repeated, confirmRenewal)
        }
      )
      .catch(() => busy(false))
  }

  /** No reader can be named for this run (no session here, or the
   * passkey step named none): nothing is cleared, nothing is asked, and the
   * sheet offers the sign-in again, saying which. */
  const signInAgain = (why: SignInWhy) => {
    barRefused()
    lock.release()
    readyOwnSignIn()
    set({ name: 'refused', reason: 'sign-in-again', why })
    ui.open(intent!)
  }

  /**
   * What every run after the passkey starts with: the account, the reader the
   * whole run is for, and this browser's key. Null: the run ended here, and
   * the sheet says why (nothing was asked for).
   */
  const beginRun = async (
    id: number,
    signal: AbortSignal,
    on: {
      /** Said when the key step had no answer in time. */
      unanswered: () => Refusal
    }
  ) => {
    const opened = await openTheAccount(signal)
    if (id !== runId) return null
    mark('qt:first-tip:account')
    // Signed in here, by this flow's own passkey step or sign-in: a reload
    // from now speaks only to this run's own reader (never to a session
    // another tab made), and knows the account's passkey.
    const reader =
      typeof opened.user === 'string'
        ? opened.user
        : signedInStart
          ? accountUser
          : null
    const credential =
      passkey &&
      typeof opened.account === 'string' &&
      opened.account !== 'passkey'
        ? opened.account
        : signInCredential?.user === reader
          ? signInCredential?.credentialId
          : undefined
    // A save opens nothing on the network: a start after a reload has to ask
    // for the account first.
    if (reader)
      firstTipWriter.accountOpened?.(
        tipId(),
        reader,
        credential,
        run?.mode === 'save' ? true : undefined
      )
    // `reader`: who this whole run is for, taken once. Every key step and
    // ask of the run acts only for this reader, and the run ends as
    // another account's the moment someone else is signed in here.
    // Only the run's own: never whoever is signed in when it runs.
    // Whether this run may go on: its reader still the one signed in here.
    // (The page always reads its session; a flow given no way to read it
    // has the services' own reader check only.)
    const readerGone = (): boolean => {
      if (!deps.sessionUser) return false
      const now = deps.sessionUser() ?? null
      if (reader && now === reader) return false
      // No reader for the run, or no session here: sign in again, with
      // nothing cleared. Another reader: theirs is never touched.
      if (!reader) signInAgain('no-reader')
      else if (!now) signInAgain('signed-out')
      else otherAccount(reader, 'reader-changed')
      return true
    }
    // The key step reads the account over the connection: bounded as the
    // grant's asks are. No answer in time ends the run not sent, with Try
    // again (nothing was asked for).
    if (readerGone()) return null
    const keyAsked = keyOrRefuse(signal, reader)
    const key = await Promise.race([
      keyAsked,
      new Promise<null>((resolve) => {
        const stop = after(GRANT_ASK_LIMIT_MS + 1, () => resolve(null))
        void keyAsked.then(
          () => stop?.(),
          () => stop?.()
        )
      }),
    ])
    if (id !== runId) return null
    if (key === null) {
      lock.release()
      barRefused()
      set({ name: 'refused', reason: on.unanswered() })
      ui.open(intent!)
      return null
    }
    // A key that script can read is not offered for the gift.
    if (key.extractable) throw new NewcomerError('failed', 'device')
    mark('qt:first-tip:key')
    return { reader, readerGone, key }
  }

  const supersededOf = (
    error: unknown
  ): { reason: SupersededReason; created: boolean } | null =>
    error instanceof NewcomerError &&
    error.kind === 'superseded' &&
    error.detail.superseded
      ? error.detail.superseded
      : null

  /** A run that failed on the way: the sheet says what is known of it.
   * `unanswered`: said when the account is there and nothing answered. */
  const runFailed = (error: unknown, unanswered: Refusal = 'network') => {
    const sup = supersededOf(error)
    if (sup) {
      barRefused(!!saving && 'unanswered')
      dropRun(null)
      set({ name: 'superseded', reason: sup.reason, created: sup.created })
      ui.open(intent!)
      return
    }
    barRefused(!!saving && 'unanswered')
    lock.release()
    if (account) {
      // Signed in; the gift had no answer, or this browser kept no key.
      set({
        name: 'refused',
        reason: refusalOf(error) === 'device' ? 'device' : unanswered,
      })
    } else if (failureOf(error) === 'page-retired') {
      set({ name: 'page-retired' })
    } else {
      const kind = failureOf(error)
      set({
        name: 'account-failed',
        reason:
          kind === 'accounts-paused'
            ? 'paused'
            : kind === 'expired'
              ? 'expired'
              : 'unknown',
      })
    }
    ui.open(intent!)
  }

  /**
   * The offer, read once more for a run the network's price stopped: it can
   * have changed since the press. A first gift that costs too much now may
   * still be saved, and a tip that is not saved any more may be sent. The
   * sheet then offers that, for the tip this run is for; its press is the
   * reader's (`retry`). No answer, or the same offer: nothing changes.
   */
  const offerAgain = async (id: number, reader: string | null) => {
    if (!services.offerNow || !run) return
    const next = await Promise.race([
      services.offerNow(reader).catch(() => null),
      new Promise<null>((resolve) =>
        after(OFFER_AGAIN_MS, () => resolve(null))
      ),
    ])
    if (id !== runId || !run || !intent || !next || next.mode === run.mode)
      return
    if (next.mode === 'none') return
    if (intent.amount.cents > Math.min(next.gift.cents, next.perTip.cents))
      return
    cheaper = next.mode === 'grant'
    run = next
  }

  /**
   * After the passkey, while the network costs too much for a first gift:
   * the account, then the tip signed here and kept by Quilltip. Nothing is
   * sent now, and nothing here says so.
   */
  const runSave = async (id: number) => {
    // The press that started this run: its time, and the price noted then.
    const madeAt = runPress
    const down = runDown
    const pressPrice = runPrice
    const ended = startCalls()
    // Nothing was asked for: not saved, for certain. After an ask it may be.
    const noAnswer = (): Refusal => (saving ? 'network' : 'unanswered')
    try {
      const began = await beginRun(id, ended.signal, { unanswered: noAnswer })
      if (!began || id !== runId || began.readerGone()) return
      const { reader, key } = began
      const tip = intent!
      const session = firstTipWriter.sessionOf(reader)
      const choice = {
        articleId: tip.articleId,
        amountCents: tip.amount.cents,
        highlight: tip.passage ?? null,
      }
      /** What this press asks for once the server said that nothing is saved
       * under the id it had. */
      let next: FirstPress | null = null
      // The same tip, asked again: the same request, so it is never saved
      // twice.
      const ask = async (): Promise<SaveResult> => {
        if (!services.saveFirstTip) return { ok: false, reason: 'save-closed' }
        const asked = saving && sameTip(saving.tip, tip) ? saving : null
        // An old press asks for nothing. An ask before it may have saved the
        // tip: only the server knows of that one.
        if (pressTooOld(madeAt, now())) return { ok: asked ? 'unknown' : 'old' }
        const { request } = (saving = asked ?? {
          tip,
          request: next ?? savePress(session, choice, down),
        })
        // Before it leaves: from now a page after this one asks the server
        // whether the tip is saved.
        firstTipWriter.saveAsked?.(
          tipId(),
          request.requestId,
          request.madeAt.wall
        )
        return services.saveFirstTip({
          tip: request,
          devicePublicKey: key.publicKey,
          extractable: key.extractable,
          priceUsd: pressPrice,
          pressedAt: madeAt,
          payTo: intentPayTo,
          signal: ended.signal,
          reader,
        })
      }
      let answer = await ask()
      if (id !== runId) return
      if (answer.ok === 'lapsed') {
        next = savePress(session, choice, down, saving!.request)
        saving = null
        answer = await ask()
        if (id !== runId) return
      }
      // Once: a second old id ends as not saved.
      if (answer.ok === 'old-id') {
        next = underNumber(session, saving!.request, answer.tipRevision)
        saving = null
        answer = await ask()
        if (id !== runId) return
      }
      const requestId = saving?.request.requestId ?? tipId()
      const about = {
        amount: tip.amount.short ?? tip.amount.display,
        writer: tip.writer,
        title: intentTitle,
      }
      if (answer.ok === true || answer.ok === 'over') {
        stopTimer?.()
        stopLimit?.()
        barWaiting = false
        // Over: the next press starts afresh (`open`).
        saving = run = null
        // Said even if the bar had given up on the wait: it is saved.
        if (answer.ok === true && reader)
          firstTipWriter.set({
            phase: 'saved',
            id: requestId,
            reader,
            articleId: tip.articleId,
            path: tip.path,
            passage: tip.passage,
            amount: tip.amount,
            about,
            endsAt: answer.endsAt,
          })
        // Dropped by the reader on another page: the server's word of it was
        // heard there. Any other end reaches this page from the server.
        else if (answer.ok === 'over' && answer.ended === 'dropped')
          firstTipWriter.savedEnded({
            id: requestId,
            reader,
            articleId: tip.articleId,
            about,
            why: savedWords.why(answer.ended),
          })
        else firstTipWriter.set({ phase: 'idle' })
        lock.release()
        lock.drop?.()
        return
      }
      if (began.readerGone()) return
      // The press was too old by then (a phone that slept in the wait): not
      // saved, for certain, and the bar says that nothing was sent. The next
      // press starts afresh.
      if (answer.ok === 'old') {
        barUnpriced()
        saving = run = null
        lock.release()
        lock.drop?.()
        return
      }
      const reason: Refusal =
        answer.ok === false
          ? answer.reason
          : answer.ok === 'unknown'
            ? 'network'
            : 'save-closed'
      if (reason === 'reader-changed') return otherAccount(reader, reason)
      // Not saved, for certain: a later press is a new request.
      if (answer.ok !== 'unknown' && reason !== 'sign-in-again') saving = null
      if (reason === 'save-closed') {
        await offerAgain(id, reader)
        if (id !== runId) return
      }
      lock.release()
      // No answer is no end: Safari fails a page's requests when a reload
      // begins, and this page may still run then.
      barRefused(answer.ok === 'unknown' && 'unanswered')
      if (reason === 'sign-in-again') readyOwnSignIn()
      set({ name: 'refused', reason })
      ui.open(intent!)
    } catch (error) {
      if (id !== runId) return
      runFailed(error, noAnswer())
    } finally {
      endCalls(ended)
    }
  }

  /** The run under way goes on from its passkey: its tip is saved, or its
   * gift is asked for and then the tip sent. */
  const goOn = (id: number) => {
    if (run?.mode === 'save') return void runSave(id)
    if (!cheaper) return void runGrant(id)
    // The network is cheap again: the account's deploy, which its fee may
    // have stopped, is asked for before the gift that waits for it.
    cheaper = false
    const go = () => {
      if (id === runId) void runGrant(id)
    }
    if (!services.retryAccount) return go()
    services.retryAccount().then(go, go)
  }

  /** After the passkey: the account, then the gift. */
  const runGrant = async (id: number) => {
    const startedAt = now()
    // The press that started this run: its time, and the price noted then.
    const madeAt = runPress
    const down = runDown
    const pressPrice = runPrice
    // Ended with the run, whichever way it ends: a key step or an ask
    // still waiting then sends and writes nothing afterwards.
    const ended = startCalls()
    /** The press's first tip held by Quilltip, once asked for. */
    let holding: Promise<HeldFirstTip | null> = Promise.resolve(null)
    // Whether the run ends with its held tip still to let go: every way
    // but the bar's ready tip, and a release that was answered.
    let releaseAtEnd = true
    let runReader: string | null = null
    /** An end with the tip not signed here: the server may have prepared it,
     * or may still, so the reader's next press of it goes under the same
     * request. Set once an ask has left. */
    let leaveAsk = () => {}
    /** Until when the gift is asked for. */
    const limit = startedAt + GRANT_ASK_LIMIT_MS
    let until = limit
    // The phone may sleep through the wait. What was asked is then lost while
    // the money may be here, so on waking the same is asked at once, and the
    // wait has half a minute more: that answer brings the prepared tip. Only
    // for a press still young enough for that tip (by the clock that runs on
    // in a sleep), and only before the end is said.
    let pressedAt = madeAt
    let onWaking = () => {}
    const sleep = watchSleep({ now, after }, () => onWaking())
    ended.signal.addEventListener('abort', sleep.close)
    const askOnWaking = () => sleep.woke() && !pressTooOld(pressedAt, now())
    const follow = (
      held: { requestId: string; endsAt: number },
      accepted: boolean
    ) => {
      releaseAtEnd = false
      leaveAsk = () => {}
      if (accepted) markGift(runReader)
      stopTimer?.()
      stopLimit?.()
      barWaiting = false
      lock.release()
      lock.drop?.()
      firstTipWriter.followHeld(tipId(), runReader, held, accepted)
    }
    try {
      const began = await beginRun(id, ended.signal, {
        unanswered: () => 'unanswered',
      })
      if (!began || id !== runId) return
      const { key, readerGone } = began
      runReader = began.reader
      // No answer is not a refusal: the grant may have landed. It is asked
      // again with the same key (the server answers the same grant).
      // What the server last said of the account (`notOpen`) is kept over
      // an ask that had no answer.
      // The first tip's request, the same for every ask of this run, and of
      // a run before it for the same tip that stopped waiting: the server
      // prepares it once the grant is sent and indexed, and the bar sends
      // under it only if its tip is this same tip.
      const choice = {
        articleId: intent!.articleId,
        amountCents: intent!.amount.cents,
        highlight: intent!.passage ?? null,
      }
      const session = firstTipWriter.sessionOf(runReader)
      const firstRequest = firstPress(session, choice, down)
      pressedAt = Math.min(madeAt, firstRequest.madeAt.wall)
      // The bar knows its own tip by it before the ask leaves: the server
      // may list the tip before it answers.
      askedAs = { id: tipId(), requestId: firstRequest.requestId }
      if (barWaiting) barSay()
      /** The server's first definite answer to this run. An ask that another
       * one left beside it may still be the one that brings it. */
      let decided: GiftResult | null = null
      let decide!: (answer: GiftResult) => void
      const definite = new Promise<GiftResult>((resolve) => {
        decide = (answer) => {
          decided ??= answer
          resolve(decided)
        }
      })
      /** It came, and may still be used: a "no" always, a "yes" while the
       * press is young enough for its tip. The reader was told nothing yet. */
      const heard = () =>
        decided !== null &&
        (decided.ok !== true || !pressTooOld(pressedAt, now()))
      /** The gift is here, and the ask's answer is not: the next one leaves
       * at once. */
      let beside = false
      let besides = 0
      /** The ask that is out is a waking's. */
      let wakingAsk = false
      const askGift = (): Promise<GiftResult> => {
        if (decided) return Promise.resolve(decided)
        /** The request left, and the server has not answered it. */
        let withServer = false
        let answered = () => {}
        const asked = services
          .grantGift({
            devicePublicKey: key.publicKey,
            extractable: key.extractable,
            tip: firstRequest,
            signal: ended.signal,
            reader: runReader,
            // Its request left: a reload, or a second tab, from now knows
            // its practice money may land. An ask that returned without
            // sending notes nothing.
            sent: () => {
              withServer = true
              leaveAsk =
                firstTipWriter.grantAsked?.(tipId(), runReader, firstRequest) ??
                leaveAsk
            },
            waiting: () => {
              withServer = false
              answered()
            },
          })
          .then((answer) => {
            if (answer.ok === 'pending') notOpen = answer.account === 'not-open'
            // The server read the account: past its opening, for good.
            else notOpen = false
            if (id === runId && answer.ok === 'pending' && !notOpen)
              barAt('money')
            if (answer.ok !== 'pending') decide(answer)
            return answer
          })
          .catch((error: unknown): GiftResult => {
            // This browser cannot keep the key: that is known, not late.
            if (refusalOf(error) === 'device') throw error
            // A definite answer before the tip was sent: not sent.
            if (failureOf(error) === 'accounts-paused')
              return { ok: false, reason: 'paused' }
            // No answer: the grant may have landed; asked again.
            return { ok: 'pending' }
          })
        // An answer held open (the connection up, no reply) is waited for
        // only until the ask's limit, and a request the server still has
        // then a moment longer: its gift may be landing, with the tip
        // prepared in the answer. Then it counts as no answer, and the wait
        // ends with Try again. The server answers that same grant whenever
        // it is asked again. (The half minute of a waking is that moment.)
        const left = Math.max(0, until - now())
        const over = new AbortController()
        return Promise.race([
          asked,
          definite,
          new Promise<GiftResult>((resolve) => {
            const none = () => resolve({ ok: 'pending' })
            let stop = after(left + 1, () => {
              if (!withServer || until > limit) return none()
              answered = none
              stop = after(GRANT_LAST_ANSWER_MS, none)
            })
            // The gift came and its answer did not (a tunnel, a change of
            // network): the reader does not wait for that one answer. The
            // same request brings the same gift and the same prepared tip,
            // and whichever ask is answered first is taken.
            let stopBeside = () => {}
            void watch?.funded(over.signal).then(() => {
              if (over.signal.aborted) return
              stopBeside = after(GIFT_ANSWER_MS * 2 ** besides, () => {
                // Not sent yet, or answered that it must wait: no answer
                // is missing. Past the limit the press has its end.
                if (!withServer || now() > limit) return
                besides += 1
                beside = true
                none()
              })
            })
            onWaking = () => {
              // Not sent yet: it leaves by itself once there is a connection.
              // The ask of the last waking has its time first, so no two of
              // them are out at once.
              const waits = wakingAsk && now() - askedAt < GRANT_LAST_ANSWER_MS
              if (!withServer || waits || !askOnWaking()) return
              besides += 1
              beside = true
              none()
            }
            over.signal.addEventListener('abort', () => {
              stop()
              stopBeside()
              onWaking = () => {}
            })
          }),
        ]).finally(() => over.abort())
      }
      if (readerGone()) return
      // The first tip, held by Quilltip: asked for and signed beside the
      // gift's ask, so the server accepts it once the gift lands, with or
      // without this page. None: the press goes on as before.
      if (services.holdFirstTip) {
        // A reload from the hold's answer on reads the hold before it says
        // anything of this tip: Quilltip may accept it with no page, and
        // the signature may be with the server before its answer is here.
        let noted = false
        const noteHeld = (held: { requestId: string; endsAt: number }) => {
          if (id !== runId) return
          noted = true
          firstTipWriter.heldTip?.(tipId(), {
            requestId: held.requestId,
            endsAt: held.endsAt,
          })
        }
        holding = services
          .holdFirstTip({
            tip: firstRequest,
            devicePublicKey: key.publicKey,
            extractable: key.extractable,
            priceUsd: pressPrice,
            payTo: intentPayTo,
            signal: ended.signal,
            reader: runReader,
            onHold: noteHeld,
          })
          .then((held) => {
            if (held) noteHeld(held)
            // Let go unsigned (or refused): nothing of it can be accepted,
            // so a reload says what it said before holds.
            else if (noted && id === runId)
              firstTipWriter.heldTip?.(tipId(), null)
            return held
          })
          .catch(() => null)
      }
      // The reader's money state, watched for the whole wait (one watch),
      // and let go when the run ends.
      const watch = services.grantWatch?.() ?? null
      ended.signal.addEventListener('abort', () => watch?.close())
      // Each ask marks what the watch sees as it leaves: a change after
      // that, even during the ask, brings the next ask forward.
      let askedAt = now()
      const ask = () => {
        const waking = askOnWaking()
        sleep.done()
        askedAt = now()
        if (waking) {
          const more = askedAt + GRANT_LAST_ANSWER_MS
          until = Math.max(until, Math.min(more, pressedAt + FIRST_TIP_FOR_MS))
        }
        wakingAsk = waking || askedAt > limit
        watch?.mark()
        return askGift()
      }
      let gift = await ask()
      // Sent, not yet confirmed: the bar keeps waiting, and the grant is
      // asked again until the server answers, less often past the limit.
      let unanswered = false
      while (gift.ok === 'pending') {
        if (id !== runId) return
        // Asked long enough: the bar never sent this tip, so "not sent" is
        // true; Try again asks once more for the same grant, with the same
        // key (the services' deviceKey reuses the key it was sent with).
        const again = askOnWaking()
        if (now() > until && !again) {
          unanswered = true
          break
        }
        const wait =
          beside || again
            ? 0
            : now() - startedAt < FLOW_LIMIT_MS || until > limit
              ? PENDING_RETRY_MS
              : PENDING_SLOW_RETRY_MS
        beside = false
        // Asked again at the next tick, or as soon as the reader's money
        // state changes on the server (the grant may answer then), but not
        // sooner than CHANGE_FLOOR_MS after the last ask; and at once, with
        // nothing asked, when the run ends.
        await new Promise<void>((resolve) => {
          const done = new AbortController()
          let stopTick: (() => void) | null | undefined = null
          let stopFloor: (() => void) | null | undefined = null
          const go = () => {
            if (done.signal.aborted) return
            done.abort()
            stopTick?.()
            stopFloor?.()
            if (runEnded === go) runEnded = null
            resolve()
          }
          runEnded = go
          if (wait === 0) return go()
          stopTick = after(wait, go)
          onWaking = () => {
            if (askOnWaking()) go()
          }
          void definite.then(go)
          void watch?.changed(done.signal).then(() => {
            const left = askedAt + CHANGE_FLOOR_MS - now()
            if (left > 0) stopFloor = after(left, go)
            else go()
          })
        })
        if (id !== runId) return
        // Another reader signed in meanwhile (another tab): this run's
        // grant is never asked under their session.
        if (readerGone()) return
        // The wait may have ended in that pause: the half minute of a waking,
        // or a sleep past what a press is good for. Nobody would wait for the
        // answer to an ask now, so none leaves.
        const last = until > limit ? until : madeAt + FIRST_TIP_FOR_MS
        if (now() > last && !heard() && !askOnWaking()) {
          unanswered = true
          break
        }
        gift = await ask()
      }
      sleep.close()
      if (id !== runId) return
      const held = await holding
      if (id !== runId) return
      // A press that ends unsent lets its held tip go first, so "not sent"
      // stays true. One Quilltip accepted meanwhile was sent: its gift
      // landed, and the press goes on as granted.
      const released =
        gift.ok !== true && held !== null
          ? await services.releaseHeld?.(held)
          : undefined
      if (released === 'accepted' || released === 'released')
        releaseAtEnd = false
      const heldSent = released === 'accepted'
      if (id !== runId) return
      if (
        !held &&
        gift.ok === true &&
        (gift.hold === 'accepted' || gift.hold === 'waiting')
      ) {
        // The grant saw our signed request even though this page lost the hold reply.
        markGift(runReader)
        return follow(
          { requestId: firstRequest.requestId, endsAt: Date.now() },
          gift.hold === 'accepted'
        )
      }
      if (held && released !== 'released') {
        // The server owns this authorization. A signed hold is never
        // handed to the bar for a second signature under a prepare id.
        releaseAtEnd = false
        const outcome = heldSent
          ? 'accepted'
          : gift.ok !== true
            ? 'ended'
            : gift.hold === 'accepted' || gift.hold === 'failed'
              ? gift.hold
              : await services.heldEnd?.(held, ended.signal)
        if (id !== runId) return
        if (gift.ok === true) markGift(runReader)
        if (outcome !== 'failed') return follow(held, outcome === 'accepted')
        leaveAsk = () => {}
        barUnpriced()
        lock.release()
        lock.drop?.()
        return
      }
      if (gift.ok === true && gift.accepted) {
        // An earlier press of this same tip was sent, and nobody heard of it:
        // nothing is signed again, and it is said as sent.
        wasAccepted(session, firstRequest, gift.accepted)
        const { requestId } = gift.accepted
        return follow({ requestId, endsAt: Date.now() }, true)
      }
      // Said before the bar hears how this run ended, so its button is never
      // held for this request; a bar that sends the tip takes it back. (A
      // hold of it ended on the server: nothing goes under it.)
      if (!held) leaveAsk()
      leaveAsk = () => {}
      if (gift.ok === true) {
        // This browser now holds the practice money's key.
        markGift(runReader)
        // The press's price goes with the tip: the bar's send is judged
        // against it, never against the price now. With none known, the
        // tip is never handed: not sent, not charged, the account ready.
        const priceUsd = await pressPrice.catch(() => null)
        // Nor when the press is old by now: a phone that slept in the wait
        // hears this answer as it wakes, and the reader has moved on.
        const tooLate = pressTooOld(madeAt, now())
        releaseAtEnd = false
        // The run is over once the bar has its ready tip (or its end, which
        // clears the reload record): only then may another tab start a
        // first tip, so a tab loading meanwhile never reads this tab's tip
        // as left behind.
        const over = () => {
          lock.release()
          lock.drop?.()
        }
        if (id !== runId) return over()
        if (!priceUsd || tooLate) barUnpriced()
        else
          barReady(priceUsd, down, {
            ...firstRequest,
            ...(gift.ok === true && gift.prepared
              ? { prepared: gift.prepared }
              : {}),
          })
        over()
        return
      }
      const reason =
        unanswered || gift.ok !== false
          ? notOpen
            ? 'not-open'
            : 'unanswered'
          : gift.reason
      if (reason === 'reader-changed') return otherAccount(runReader, reason)
      // Too expensive by now: the same tip may be saved instead, where the
      // server says that tips are. Anywhere else the refusal is said at once.
      if (gift.ok === false && gift.savesTips) {
        await offerAgain(id, runReader)
        if (id !== runId) return
      }
      lock.release()
      // The bar's next start, here or after a reload, asks for the account
      // first and does not call it ready.
      if (reason === 'not-open' && runReader)
        firstTipWriter.accountOpened?.(tipId(), runReader, undefined, true)
      barRefused((reason === 'not-open' || reason === 'unanswered') && 'again')
      if (reason === 'sign-in-again') readyOwnSignIn()
      set({
        name: 'refused',
        reason,
        ...(gift.ok === false && gift.resetAt !== undefined
          ? { resetAt: gift.resetAt }
          : {}),
      })
      ui.open(intent!)
    } catch (error) {
      if (id !== runId) return
      const held = await holding
      if (id !== runId) return
      if (held) {
        const released = releaseAtEnd
          ? await services.releaseHeld?.(held).catch(() => 'unknown')
          : 'unknown'
        releaseAtEnd = false
        if (id !== runId) return
        if (released !== 'released')
          return follow(held, released === 'accepted')
      } else leaveAsk()
      leaveAsk = () => {}
      runFailed(error)
    } finally {
      endCalls(ended)
      // The page was put away: the record says what became of it, as after a
      // reload (shell/firstTip.ts).
      if (ended.signal.reason === LEFT) return
      // Ended from outside: its held tip, if any, is let go; without one the
      // ask's request is kept.
      const leave = leaveAsk
      const release = releaseAtEnd
      void holding.then((held) => {
        if (!held) leave()
        else if (release) void services.releaseHeld?.(held)
      })
    }
  }

  const api = {
    get: () => view,
    subscribe(listener: Listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    intent: () => intent,
    /** The article title of the tip under way, as its press stated it. */
    intentTitle: () => intentTitle,
    intentAnchor: () => intentAnchor,
    /** What the sheet shows for this press: the tip under way, if one
     * is, else this press. The same intent is the one sent. */
    shown: (next: TipIntent): TipIntent => ownIntent() ?? next,
    /** Whether the sheet for this press tells of another one: the first tip
     * under way, or how it ended. For no press: whether it tells of any. */
    tellsOfAnother(next: TipIntent | null): boolean {
      const own = ownIntent()
      return (
        view.name === 'still-opening' ||
        (own !== null && !(next && sameTip(own, next)))
      )
    },
    /** Whose first tip this is: null until the server has named the account. */
    owner: () => accountUser,
    /** The account is being made or signed in to: its name may come. */
    opening: () => accountOpening || view.name === 'prompting',
    /** A passkey was made, and no account is known to have opened with it. */
    unconfirmed: () => Boolean(passkey) && !account,
    /** Whether this browser holds a sign-in of that account. */
    ownerStored: () => (deps.sessionUser?.() ?? null) === accountUser,
    /** A first tip that ended, and whose account is not here, goes as at a
     * sign-out. One under way stays. True when it went. */
    forgetEnded(): boolean {
      if (api.opening() || firstTipUnderWay()) return false
      dropRun(accountUser)
      // Also a press on Try again that waits for its new challenge.
      heldAt = null
      repeating = false
      set({ name: 'preparing' })
      return true
    },
    prepared: () => prepared,
    /** What the sheet shows: the run under way, else what was prepared. */
    offer: (): Offer | null => run ?? offered(),

    /**
     * Follows the live answer "a first tip with a passkey is available".
     * Only a sheet waiting for its first press changes: the start sheet
     * becomes the other ways in, and back. Returns the way to stop.
     */
    watch(): () => void {
      if (!services.watchAvailable) return () => {}
      return services.watchAvailable((available) => {
        if (!prepared || passkey) return
        if (available && prepared.mode === 'none') {
          // A "none" start made no registration: one is prepared now, and
          // the start follows its answer.
          if (!prepared.create) {
            prepared = null
            void prepare().then(
              () => {
                if (view.name === 'no-gift') showStart(null)
              },
              () => {}
            )
            return
          }
          prepared = { ...prepared, mode: 'grant' }
          if (view.name === 'no-gift') showStart(null)
        } else if (!available && prepared.mode === 'grant') {
          prepared = { ...prepared, mode: 'none' }
          if (view.name === 'start') showStart(null)
        }
      })
    },

    /** Whether this start asks for the gift of a signed-in reader. */
    signedInStart: () => signedInStart,
    /** Whether a signed-in start is for an account that may not have opened:
     * the notice does not call it ready. Known before the start has run. */
    unopened: () =>
      (signInCredential ?? firstTipWriter.unaskedCredential?.())?.afterSaved ===
      true,
    asksAgain,
    /** Whether "Try again" would try nothing: an expired or twice
     * unanswered registration, and no sign-in in the services. */
    retryEnded: () =>
      !account &&
      !accountOpening &&
      (accountExpired || (accountUnknown && resent)) &&
      !services.signInWithPasskey,
    /** Whether "Try again" signs in first (a system prompt). Never while
     * the first call is still in flight: Try again then waits for it. */
    retrySignsIn: () =>
      !account &&
      !accountOpening &&
      accountUnknown &&
      (accountExpired || resent) &&
      Boolean(passkey) &&
      Boolean(services.signInWithPasskey),
    /** Whether the account's one retry was spent. */
    accountRetried: () => accountRetried,
    /** Whether "Sign in and tip" can sign in: with this passkey, or, on a
     * signed-in start (no passkey here), a passkey sign-in that names
     * none. Without either, the sheet offers no sign-in. */
    /** A press's renewal: whether its passkey was looked up and found, and
     * whether its sign-in is under way. Null with no renewal. */
    renewal: () =>
      renewal
        ? {
            looked: renewal.looked,
            found: Boolean(renewal.credential),
            busy: renewal.busy,
          }
        : null,

    canSignInAgain: () =>
      renewal
        ? Boolean(services.signInWithPasskey && renewal.credential)
        : Boolean(services.signInWithPasskey) &&
          (Boolean(passkey) ||
            (signedInStart && !passkey && Boolean(ownCredential()))),

    /**
     * The sheet opened with this intent. `signedIn`: the reader is signed
     * in with a passkey account whose practice money never started (the
     * account opened, the gift did not): the same start, with no passkey.
     */
    open(
      next: TipIntent,
      options: {
        signedIn?: boolean
        articleTitle?: string
        anchor?: string
        payTo?: string | null
      } = {}
    ) {
      stopDispose?.()
      stopLetGo?.()
      stopDispose = stopLetGo = null
      closed = armed = ended = closedOver = false
      // A kept offer too old to press on is asked for again now, not at the
      // press; and one asked for signed out is not a signed-in reader's.
      if (kept && (options.signedIn || aged())) disposePrepared()
      kept = false
      const stopped = resumed && sameTip(resumed, next)
      resumed = null
      // The same tip keeps the title and the anchor its press gave.
      const same = asked && sameTip(asked.tip, next) ? asked : null
      asked = {
        tip: next,
        title: options.articleTitle ?? same?.title ?? null,
        anchor: options.anchor ?? same?.anchor ?? null,
        payTo: options.payTo ?? same?.payTo ?? null,
      }
      // A new opening of the sheet never inherits a press made in another.
      heldAt = waitingTap = null
      repeating = false
      // The other tab let go while this sheet says "another tab": this
      // sheet offers the press again.
      lock.onHeld?.(() => {
        if (view.name !== 'other-tab' || closed) return
        const back = underOtherTab
        underOtherTab = null
        if (back) set(back)
        else showStart(null)
      })
      // The system's sheet is up: it stays as it is. This opening is kept
      // (`asked`) for when its prompt ends with no passkey.
      if (view.name === 'prompting' || (renewal?.busy && !renewal.done)) {
        lock.prime?.()
        return
      }
      // Opened for a press on the bar whose passkey stopped, or whose reader
      // changed: it says so, for that press. Any other tip is its own. A
      // changed reader's sheet has no press, so it holds no other tab back.
      if (stopped) {
        if (view.name !== 'refused') lock.prime?.()
        return
      }
      // A press's renewal view does not outlive its sheet.
      if (renewal) {
        renewal = null
        view = { name: 'preparing' }
      }
      // A run that ended signed out elsewhere, kept for its reader: who is
      // signed in now decides. Another reader: nothing of that run is
      // shown to them, and their own start opens. The run's reader back:
      // the sign-out no longer holds.
      if (
        view.name === 'refused' &&
        view.reason === 'sign-in-again' &&
        view.why === 'signed-out' &&
        accountUser &&
        deps.sessionUser
      ) {
        const now = deps.sessionUser() ?? null
        if (now && now !== accountUser) {
          dropRun(accountUser)
          view = { name: 'preparing' }
        } else if (now === accountUser) {
          readyOwnSignIn()
          set({ name: 'refused', reason: 'sign-in-again', why: 'back' })
        }
      }
      // Refused for that moment only (this connection's limit, the day's
      // money, a pause, no price, a transaction that failed, an account that
      // did not open), and the bar offers the tip to its signed-in reader
      // again: a new press, never the old answer. That answer was the
      // server's, and it offers the tip only while no gift of this reader was
      // sent or waits. An ask that arrives after all gets that one gift,
      // never a second.
      if (
        options.signedIn &&
        view.name === 'refused' &&
        FOR_NOW.has(view.reason)
      ) {
        dropRun(null)
        view = { name: 'preparing' }
      }
      // A refusal's start whose session has gone is the passkey start again.
      const left = !options.signedIn && sessionLeft()
      // Asked for after any reset above, which lets the lock go: a lock
      // taken before it would be dropped while this sheet shows.
      lock.prime?.()
      // A first tip that finished (handed to the bar, or saved): a later press
      // starts afresh, never on the old one's state.
      if (
        (passkey || signedInStart) &&
        view.name === 'away' &&
        !accountOpening &&
        (!run || firstTip.get().phase === 'idle')
      ) {
        passkey = null
        resent = false
        account = null
        accountUser = null
        run = null
        signedInStart = false
        accountUnknown = false
        nextRun()
        view = { name: 'preparing' }
      }
      // A tip under way keeps the line and amount captured at its press;
      // otherwise this press is the one the sheet shows and sends.
      // Once a passkey exists the tip is the press that made it: a press
      // elsewhere never replaces what Try again sends.
      if (!inFlight()) takeAsked()
      // A signed-in start, read again at each open while none runs: the
      // account and its passkey are the reader's signed in now.
      if (options.signedIn && !passkey && !run) startSignedIn()
      // A tip under way (a passkey made, or a signed-in start pressed): one
      // tip at a time, and no second start.
      if (passkey || (signedInStart && run)) {
        if (view.name === 'away') {
          // A press elsewhere while this page's first tip opens.
          if (accountOpening || firstTipUnderWay())
            set({ name: 'still-opening' })
        }
        // An account was started: the sheet shows where it stopped.
        return
      }
      const support = services.support()
      // A signed-in start makes no passkey: support does not matter.
      if (support !== 'yes' && !signedInStart) {
        set({ name: 'unsupported', why: support })
        return
      }
      if (prepared) {
        showStart(view.name === 'start' && !left ? view.note : null)
        return
      }
      set({ name: 'preparing' })
      prepare().then(() => preparedFor(null), notPrepared)
    },

    /**
     * The page's sign-in state changed while the sheet may show: a
     * refusal's signed-in start whose session has gone shows the passkey
     * start again, with nothing sent.
     */
    sessionChanged() {
      // A sign-out beginning in another tab: a press under way sends
      // nothing (`createPasskey`'s check).
      lookSigningOut()
      // Also with the sheet closed: the wallet help may still show it.
      if (view.name === 'start' && sessionLeft()) showStart(null)
      // Its press was refused as well: that sheet has nothing else to offer.
      if (
        view.name === 'refused' &&
        view.reason === 'sign-in-again' &&
        !closed &&
        sessionLeft()
      )
        startOver()
    },

    /** The most a first tip can be: the smaller of the per-tip limit and
     * the gift, both from the server's answer. Null until it answers, or
     * with no practice money. */
    firstTipLimit: (): Prepared['gift'] | null => {
      const offer = offered()
      if (!offer || offer.mode === 'none') return null
      return offer.perTip.cents < offer.gift.cents ? offer.perTip : offer.gift
    },

    /**
     * A signed-out reader chose a line: the offer's plain reads are asked
     * for (`services.warm`). They go out once the live services have joined
     * this tab (a sheet opened here before, or a signed-in session); in a
     * tab where none has, they go out with the press's own, and nothing is
     * gained. No challenge is asked for here: that spends a rate budget
     * and keeps a row on the server, so only an open asks. Never while a
     * sheet has its offer or asks for it, with a tip under way, or with no
     * passkey support.
     */
    warm() {
      if (prepared || preparing || passkey || run) return
      if (signedInStart || view.name !== 'preparing') return
      if (services.support() !== 'yes') return
      services.warm?.()
    },

    /**
     * The offer and its challenge, asked for with no sheet open, so a press
     * on the bar can go straight to the system's passkey sheet
     * (`pressNow`). For a signed-out reader who chose a line and stayed on
     * it: the first line asks for a challenge, and the next ones use it
     * while it lasts. Silent: whatever is not ready at the press is the
     * sheet's to say. Resolves when there is nothing more to wait for.
     */
    arm(who: unknown = 'bar'): Promise<void> {
      wants.add(who)
      return makeReady()
    },

    /** The line was let go, the page is out of sight, or the press that
     * waited has ended: only for the one that asked (`arm`). */
    disarm(who: unknown = 'bar') {
      wants.delete(who)
      if (!wants.size) unready()
    },

    /**
     * A press on the bar itself: the system's passkey sheet at once, with
     * no sheet of ours first. Call it from the tap handler, directly. False
     * when anything the reader must read or choose comes first (not armed
     * yet, no practice money, an amount above a first tip, another tab):
     * the caller opens the sheet. `done` runs once when the passkey
     * step ends: 'made', the note a press that made none leaves for the bar
     * to say (its press is ready again), or null when the sheet says the
     * rest or the page let it go. A prompt nobody answers opens the sheet,
     * which says where to look and has the way out; a press meanwhile is
     * the same press, and the first one's `done` alone runs.
     */
    pressNow(
      next: TipIntent,
      options: {
        articleTitle?: string
        anchor?: string
        payTo?: string | null
        done?: (end: PressEnd) => void
      } = {}
    ): boolean {
      if (ui.shown?.()) return false
      // Its passkey is asked for already: the same press. With no answer to
      // it for a while, the sheet has the way out. Another tip's press is
      // not the same: the sheet says which one the passkey is for.
      if (view.name === 'prompting') {
        if (intent && !sameTip(intent, next)) return false
        // Asked for by a sheet closed since: the bar's from here.
        if (!followed) follow(options.done)
        // No answer for a while, from the reader or from Quilltip: this press
        // has the sheet, which says which of the two is awaited.
        if (view.slow && intent) ui.open(intent)
        return true
      }
      if (!armed || !sendsNow(prepared)) return false
      if (aged() || nextChallenge()) return false
      // Not known yet whether this tab has the lock: the sheet's press
      // waits for that answer, and no press is held with no sheet.
      if (lock.asking?.()) return false
      if (
        next.amount.cents > Math.min(prepared.gift.cents, prepared.perTip.cents)
      )
        return false
      const before = view
      asked = {
        tip: next,
        title: options.articleTitle ?? null,
        anchor: options.anchor ?? null,
        payTo: options.payTo ?? null,
      }
      view = { name: 'start', note: null }
      api.create()
      const after = current()
      if (after.name !== 'prompting') {
        // Refused by site storage: the sheet that opens for this press says
        // why. Everything else it finds out for itself.
        if (after.name !== 'start' || after.note !== 'storage') view = before
        return false
      }
      follow(options.done)
      return true
    },

    /** How the press began whose click comes next (`watchPresses`), or null
     * for one with no beginning of its own. */
    pressBegan(from: PressMoment | null) {
      began = from
    },

    /** Whether the primary can create a passkey now. */
    canCreate: () => Boolean(prepared) && view.name === 'start',

    /**
     * The primary on the start sheet. Call it from the tap handler,
     * directly: it calls the system prompt before anything is awaited.
     */
    create() {
      // Pressed before the answer came: taken now, and acted on when it
      // comes (preparedFor). A second press while held adds nothing. A
      // signed-in start is not held: its press sends the gift and the tip
      // with no prompt, so it waits for the label its offer gives.
      if (view.name === 'preparing') {
        if (heldAt !== null || closed || signedInStart) return
        holdPress(now(), ui.shown?.() ?? null)
        set({ name: 'preparing', held: true })
        return
      }
      if (view.name !== 'start') return
      // The tip its button names at this press.
      takeAsked()
      // The session that refused a passkey has gone (signed out
      // elsewhere): the passkey start again, and nothing sent this press.
      if (sessionLeft()) {
        showStart(null)
        return
      }
      // Aged past what the server keeps: ask again; no prompt this press.
      const old = Boolean(prepared) && !signedInStart && aged()
      if (old) disposePrepared()
      if (!prepared) {
        // The one before aged, and the button still names the passkey: this
        // press is held for the answer, as while the sheet prepares.
        const held = !old && !asksAgain()
        const again = signedInStart
        if (held) holdThisPress()
        // Offline at open: this press asks again; no prompt without it.
        set({
          name: 'preparing',
          ...(held ? { held } : {}),
          ...(again ? { again } : {}),
        })
        prepare().then(
          // This tap's permission went on the new challenge: one more tap.
          () => preparedFor(old ? 'tap-again' : null),
          notPrepared
        )
        return
      }
      // Never send more than a first tip can be (the sheet says so and
      // offers no primary; this is the guard behind it).
      if (
        intent &&
        prepared.mode !== 'none' &&
        intent.amount.cents >
          Math.min(prepared.gift.cents, prepared.perTip.cents)
      )
        return
      // No practice money now, or no key this browser can hold: the sheet
      // offers the other ways in, and no passkey.
      if (prepared.mode === 'none' || prepared.keys === 'no') return
      // The last prompt's challenge is used, and the next is on its way: this
      // press is held for it, as while the sheet prepares.
      const coming = signedInStart ? null : nextChallenge()
      if (coming) {
        holdThisPress()
        set({ name: 'preparing', held: true })
        coming.then(() => preparedFor(null), notPrepared)
        return
      }
      if (
        !signedInStart &&
        !(
          deps.canSaveStorage?.() ??
          (typeof window === 'undefined' ? true : canSaveSignInStorage())
        )
      ) {
        showStart('storage')
        return
      }
      // The ask for the lock that was out before this press, if any: read
      // before `take`, which asks again by itself. So a press held for an
      // answer is never held for a second one (a lock manager that fails
      // each time would hold it for ever).
      const placing = lock.asking?.()
      if (!lock.take()) {
        // That answer is not here: no tab is known to have the lock. This
        // press is held for it, as for the challenge above, and goes on,
        // once, when it comes: the prompt if the lock is this tab's,
        // "another tab" if it is not.
        if (!placing) {
          otherTab()
          return
        }
        // Never held on a signed-in start: no button until the answer.
        if (signedInStart) {
          showStart(view.note)
          return
        }
        holdThisPress()
        set({ name: 'preparing', held: true })
        void placing.then(() => preparedFor(null))
        return
      }
      const { mode, gift, perTip, days } = prepared
      const chosen: Offer = { mode, gift, perTip, ...(days ? { days } : {}) }
      mark('qt:first-tip:press')
      if (signedInStart) {
        // Signed in already: no passkey, only the gift, then the tip, for
        // the reader this sheet was opened for, at the price of this press.
        // Another one here by now: nothing is asked for either. A sheet that
        // opened before the page knew its own account takes that one.
        openedFor ??= services.pageReader?.() ?? null
        const here = [deps.sessionUser?.(), services.pageReader?.()]
        if (openedFor && here.some((user) => user && user !== openedFor)) {
          otherAccount(openedFor, 'reader-changed')
          return
        }
        notePress()
        accountUser = openedFor
        run = chosen
        cheaper = signInCredential?.afterSaved === true
        startRun()
        return
      }
      const stopsAtPress = stops
      // A sign-out under way at the press (or a mark it left unfinished)
      // stops nothing of it; one that begins after it does.
      lookSigningOut()
      const begunAtPress = signOutsBegun
      // The system prompt: first, with nothing awaited before it. Let go
      // (a sign-out) before its answer is sent: nothing is sent, so no
      // account and no session come of it (lib/passkey/ceremony.ts).
      // Also when a sign-out began in this browser, here or in another
      // tab, before this flow was let go: read as the device answers, and
      // heard on each change to storage meanwhile.
      const making = services.createPasskey(
        prepared.create,
        () =>
          stops !== stopsAtPress ||
          (lookSigningOut(), signOutsBegun !== begunAtPress)
      )
      // This press's time and price, right after its prompt started.
      notePress()
      promptUp(true)
      // The bar's press was this one, or waits behind it.
      armed = false
      // The bar's account slot and figures wait from this press.
      firstTipWriter.pressing(true)
      making.then(
        (created) => {
          // Let go meanwhile (a sign-out): no account opens, nothing is sent.
          if (stops !== stopsAtPress) return
          passkey = created
          resent = false
          run = chosen
          // Its challenge is used: the next account needs a new one.
          stopRefresh?.()
          stopRefresh = null
          prepared = null
          mark('qt:first-tip:passkey')
          startRun()
          firstTipWriter.pressing(false)
        },
        (error) => {
          if (stops !== stopsAtPress) return
          lock.release()
          firstTipWriter.pressing(false)
          // Answered on a page that loads afresh as the new account
          // (lib/auth/accountMove.ts): no key step, grant or tip here, and
          // no failure to show; the load shows the account.
          if (isMoved(error)) return
          const kind = failureOf(error)
          if (kind === 'stopped') {
            // A sign-out began before the answer was sent: nothing was
            // sent, and nothing is said. The sheet starts over, with no
            // note; the sign-out lets the flow go once it ends.
            againAt = null
            showStart(null)
            return
          }
          const again = againAt
          againAt = null
          if (again && kind === 'cancelled' && !closed) {
            // Try again: a new challenge, then the same press's prompt.
            prepared = null
            repeating = true
            holdPress(again.at, again.sheet, mode)
            set({ name: 'preparing', held: true })
            prepare().then(() => preparedFor(null), notPrepared)
            return
          }
          // No passkey: a sheet opened while the prompt was up now holds
          // the tip, as an open after it would.
          takeAsked()
          const sup = supersededOf(error)
          if (sup) {
            barRefused()
            dropRun(null)
            set({
              name: 'superseded',
              reason: sup.reason,
              created: sup.created,
            })
            return
          }
          if (kind === 'unsupported') {
            set({ name: 'unsupported', why: 'no' })
            return
          }
          if (kind === 'second-tab') {
            otherTab()
            return
          }
          if (kind === 'signed-in') {
            // Signed in by now (the page's session, read at the press, or
            // the server's answer): no account is made, so no new passkey
            // is offered. The same tip goes on as the signed-in reader's,
            // with its own press.
            startSignedIn(true)
            showStart('signed-in')
            return
          }
          if (kind === 'network-full') {
            // A passkey was saved and no account made: a new challenge for
            // a later press, and the sheet says so.
            prepared = null
            set({ name: 'network-full' })
            return
          }
          if (kind === 'expired') {
            // The challenge ran out while the sheet stood open: a new one,
            // and the reader presses again. The practice money may be gone
            // by then: the sheet says so. With no answer the next press asks.
            prepared = null
            void prepare().then(startAgain, () => {})
          }
          const note: StartNote =
            kind === 'cancelled' || kind === 'expired'
              ? 'cancelled'
              : kind === 'exists'
                ? 'exists'
                : kind === 'network'
                  ? 'offline'
                  : kind === 'page-retired'
                    ? 'page-retired'
                    : kind === 'storage'
                      ? 'storage'
                      : 'failed'
          showStart(note)
        }
      )
    },

    /** "Cancel" while the prompt stands unanswered: it closes, and its call
     * ends as when the person closes it. */
    cancelPrompt() {
      againAt = null
      if (view.name === 'prompting') services.passkeyPrompt?.cancel()
    },

    /** "Try again" there: the prompt closes and opens once more. */
    promptAgain() {
      if (view.name !== 'prompting' || !view.again) return
      againAt = { at: now(), sheet: ui.shown?.() ?? null }
      services.passkeyPrompt?.cancel()
    },

    /**
     * A signed-in press whose practice money's key was refused here (spent,
     * or today's is out): the same refusal as a first tip's, with its way
     * on. Nothing of a first tip under way is touched.
     */
    refusedHere(
      next: TipIntent,
      reason: Exclude<Refusal, 'network'>,
      /** The reader who pressed, as the press read them. */
      pressedBy?: string | null
    ) {
      if (inFlight()) return
      intent = next
      if (reason === 'sign-in-again') {
        const mine: Renewal = {
          reader:
            pressedBy === undefined
              ? (deps.sessionUser?.() ?? null)
              : pressedBy,
          credential: null,
          looked: false,
          busy: false,
        }
        renewal = mine
        set({ name: 'refused', reason, why: 'renewal' })
        // The account's own passkey, and its challenge asked for now, so
        // the sheet's sign-in opens in its tap. Only the pressing reader's:
        // with another session here now, none is named.
        const found = (credential: string | null) => {
          if (renewal !== mine) return
          // Another reader signed in before the answer (another tab): the
          // press was theirs no longer.
          const now = deps.sessionUser?.() ?? null
          if (now && mine.reader && now !== mine.reader) {
            renewal = null
            set({ name: 'refused', reason: 'reader-changed' })
            return
          }
          const theirs =
            credential && (deps.sessionUser?.() ?? null) === mine.reader
          mine.credential = theirs ? credential : null
          mine.looked = true
          if (theirs) services.readySignIn?.(credential)
          set({ name: 'refused', reason, why: 'renewal' })
        }
        if (!services.accountPasskey) found(null)
        else
          void services
            .accountPasskey()
            .then(found)
            .catch(() => found(null))
        return
      }
      renewal = null
      set({ name: 'refused', reason })
    },

    /**
     * "Try again" after the account or the gift did not come through. Call
     * it from the tap handler, directly: after an unknown outcome it may
     * call the system prompt (a passkey sign-in), first. It never makes a
     * second passkey for the same try.
     */
    retry() {
      // A renewal's sign-in: the account's own passkey, then the key.
      if (
        renewal &&
        view.name === 'refused' &&
        view.reason === 'sign-in-again' &&
        view.why === 'renewal'
      ) {
        confirmRenewal()
        return
      }
      // Signed in as another account: that screen offers nothing to retry.
      if (
        view.name === 'refused' &&
        (view.reason === 'other-account' || view.reason === 'reader-changed')
      )
        return
      // No one is left to try it for: the passkey start, and nothing sent.
      if (view.name === 'refused' && sessionLeft()) {
        startOver()
        return
      }
      // Another reader signed in since this tip's reader pressed (another
      // tab): Try again asks nothing under their session. Signed out (no
      // one is): it goes on to the sign-in with this run's own passkey, and
      // the run's checks judge whoever that signs in.
      const nowReader = deps.sessionUser?.() ?? null
      if (
        deps.sessionUser &&
        (run || passkey || signedInStart) &&
        accountUser &&
        nowReader !== accountUser
      ) {
        if (nowReader) {
          otherAccount(accountUser, 'reader-changed')
          return
        }
        set({ name: 'refused', reason: 'sign-in-again', why: 'signed-out' })
      }
      // Try again is a press of its own: its run is judged by it.
      notePress()
      if (
        view.name !== 'account-failed' &&
        view.name !== 'refused' &&
        view.name !== 'account-wait' &&
        // The system sheet was closed (or found no passkey) while the
        // account is known: the same sign-in, with the same passkey.
        view.name !== 'account-elsewhere'
      )
        return
      if (view.name === 'account-failed' && view.reason === 'paused') return
      // Not yet: the same sign-in, once its time has come.
      if (view.name === 'account-wait' && now() < view.retryAt) return
      if (!passkey && !signedInStart) return
      if (!lock.take()) {
        otherTab()
        return
      }
      // Before a sign-in is asked for as well as after it (`startRun`).
      if (!mayStart()) return dropPress()
      // The tip is the press that made the passkey (`shown`), which was
      // checked against the first tip's limit at that press.
      const go = startRun
      // The account is there; the grant needs a fresh session: a sign-in
      // with this passkey (one prompt), then the gift once more. On a
      // signed-in start there is no passkey here: a passkey sign-in that
      // names none (one prompt), then the gift for whoever signed in.
      if (view.name === 'refused' && view.reason === 'sign-in-again') {
        // On a signed-in start, the passkey that made this account (the
        // reload record's): never another account's.
        const own = ownCredential()
        const signing = !services.signInWithPasskey
          ? null
          : passkey
            ? services.signInWithPasskey(passkey)
            : signedInStart && own
              ? services.signInWithPasskey({ passkey: { lost: own } })
              : null
        // No way to sign in here: asking the same grant again would get the
        // same answer, so nothing is tried.
        if (!signing) {
          lock.release()
          return
        }
        const before = view
        const repeated = repeatedTap
        promptUp()
        const ownStart = !passkey
        const startUser = accountUser
        forThisPress(
          signing,
          (opened) => {
            if (ownStart) {
              // Signed in as someone other than the reader who pressed: no
              // grant is asked and nothing is sent, and what this browser
              // kept for that reader goes, as at a sign-out.
              // The session could not be read yet right after the sign-in:
              // nothing is known, nothing was asked or sent, and the same
              // screen offers the sign-in again.
              if (!opened.user) {
                lock.release()
                set(before)
                return
              }
              // Strict: a start with no reader, or another reader, counts
              // as another account.
              if (!startUser || opened.user !== startUser) {
                otherAccount(startUser)
                return
              }
              accountOpened(opened)
            } else if (
              !accountUser &&
              account &&
              typeof opened.user === 'string'
            ) {
              // The passkey step named no one: the user is this run's own
              // passkey sign-in's, never the session's.
              accountOpened({ ...account, user: opened.user })
            }
            go()
          },
          (error) => {
            const sup = supersededOf(error)
            if (sup) {
              barRefused()
              dropRun(null)
              set({
                name: 'superseded',
                reason: sup.reason,
                created: sup.created,
              })
              return
            }
            lock.release()
            // No prompt opened yet: the view the reader was on, unchanged.
            if (failureOf(error) === 'not-ready') {
              set(before)
              onceReady(error, repeated, () => api.retry())
            }
            // The cause the sheet said before the prompt still holds.
            else
              set({
                name: 'refused',
                reason: 'sign-in-again',
                ...(before.name === 'refused' && before.why
                  ? { why: before.why }
                  : {}),
              })
          }
        )
        return
      }
      // The account did not open: the server tries its deploy once more,
      // then the gift. A second failure offers no further try.
      // (A tip that is now to be saved needs no open account.)
      if (
        view.name === 'refused' &&
        run?.mode !== 'save' &&
        (view.reason === 'account-failed' || view.reason === 'account-fee')
      ) {
        const { reason } = view
        const sheet = ui.shown?.() ?? null
        if (
          accountRetried ||
          !services.retryAccount ||
          closed ||
          (ui.shown && sheet === null)
        ) {
          lock.release()
          return
        }
        accountRetried = retrying = true
        const id = runId
        const resume = (scheduled: boolean) => {
          if (ended || id !== runId) return
          retrying = false
          // Keep reading closes the entry before the sheet unmounts.
          // A reopened sheet cannot inherit the old press either.
          if (closed || (ui.shown && ui.shown() !== sheet)) {
            lock.release()
            return
          }
          if (scheduled) {
            // The server read it as not open, and opens it again.
            notOpen = true
            return go()
          }
          lock.release()
          set({ name: 'refused', reason })
        }
        services.retryAccount().then(resume, () => resume(false))
        return
      }
      // The first call is still in flight: this try waits for it, and never
      // signs in while it may still land.
      if (accountOpening) {
        go()
        return
      }
      // A new passkey, with a new prompt, said so: the one before cannot
      // open an account.
      const startAgain = (note: StartNote) => {
        passkey = null
        resent = false
        run = null
        accountUnknown = false
        accountExpired = false
        disposePrepared()
        set({ name: 'preparing' })
        prepare().then(() => preparedFor(note), notPrepared)
      }
      // An expired, used or twice unanswered registration may still have
      // opened the account: only a sign-in with this passkey can tell.
      // Without a sign-in in the services nothing is tried, and never a new
      // passkey, which could make a second account for one person. The
      // services that reach readers must define signInWithPasskey.
      if (
        !account &&
        (accountExpired || (accountUnknown && resent)) &&
        !services.signInWithPasskey
      ) {
        lock.release()
        return
      }
      // The last try had no answer while the registration still lasts:
      // it is sent once more, with no prompt. If it never reached the
      // server, this opens the account; if it did, the answer is unknown
      // again and the next try signs in.
      if (!account && accountUnknown && !accountExpired && passkey && !resent) {
        resent = true
        accountUnknown = false
        go()
        return
      }
      // The account may exist. A passkey sign-in with that passkey finds
      // out (one prompt).
      if (!account && accountUnknown && passkey && services.signInWithPasskey) {
        const expired = accountExpired
        const signing = services.signInWithPasskey(passkey)
        const before = view
        const repeated = repeatedTap
        promptUp()
        forThisPress(
          signing,
          (opened) => {
            accountOpened(opened)
            go()
          },
          (error) => {
            const sup = supersededOf(error)
            if (sup) {
              barRefused()
              dropRun(null)
              set({
                name: 'superseded',
                reason: sup.reason,
                created: sup.created,
              })
              return
            }
            lock.release()
            const kind = failureOf(error)
            // No prompt opened yet (its challenge was on its way): the view
            // the reader was on, with its words, unchanged.
            if (kind === 'not-ready') {
              set(before)
              onceReady(error, repeated, () => api.retry())
              return
            }
            if (kind === 'not-recognized') {
              // It never opened: a new passkey, with a new prompt, said so.
              startAgain(expired ? 'timed-out' : 'lost')
              return
            }
            if (kind === 'not-yet' && error instanceof NewcomerError) {
              // A late answer may still make the account: the same sign-in
              // later, never a new passkey.
              set({
                name: 'account-wait',
                retryAt: error.detail.retryAt ?? now() + 60_000,
              })
              return
            }
            if (kind === 'account-elsewhere') {
              set({ name: 'account-elsewhere' })
              return
            }
            // Cancelled or no answer: nothing changed.
            set({
              name: 'account-failed',
              reason: expired ? 'expired' : 'unknown',
            })
          }
        )
        return
      }
      go()
    },

    /**
     * "Sign in with a passkey" where the account is known to be elsewhere:
     * the system's passkey prompt at once, inside this tap, with no
     * passkey named, so it may offer a nearby phone. Signed in, the gift
     * and the tip go on as after Try again. Closed, or its challenge not
     * here yet: the same view, nothing changed.
     */
    signInHere() {
      if (view.name !== 'account-elsewhere' || !services.signInAnyPasskey)
        return
      if (!lock.take()) {
        otherTab()
        return
      }
      // The system prompt: first, with nothing awaited before it.
      const signing = services.signInAnyPasskey()
      // A press of its own, as Try again is.
      notePress()
      const before = view
      const repeated = repeatedTap
      promptUp()
      forThisPress(
        signing,
        (opened) => {
          accountOpened(opened)
          startRun()
        },
        (error) => {
          const sup = supersededOf(error)
          if (sup) {
            barRefused()
            dropRun(null)
            set({
              name: 'superseded',
              reason: sup.reason,
              created: sup.created,
            })
            return
          }
          lock.release()
          set(before)
          onceReady(error, repeated, () => api.signInHere())
        }
      )
    },

    /**
     * The page's flow is let go (sign-out): its run, its timers and its
     * lock end here, and nothing of it reaches the next person.
     */
    stop() {
      // This flow's tip in the shared store ends with it: the next person's
      // bar reads idle, with no "not sent" and no sheet for this tip.
      const shared = firstTip.get()
      if ('id' in shared && shared.id === tipId())
        firstTipWriter.set({ phase: 'idle' })
      stopEndWatch()
      end()
    },

    /**
     * The page was put away, or came back (lib/payments/pageLoad.ts): a
     * press made before then sends nothing any more. What is under way ends
     * as it does at a reload, with nothing told to the server, and the store
     * reads the tip's record when the page is back. What it answers: whether
     * anything was under way, and whether a sheet or the system's prompt
     * stood over the page for it. A start with nothing pressed stays.
     */
    leave(): 'sheet' | 'bar' | null {
      const over = view.name !== 'away'
      if (
        !inFlight() &&
        heldAt === null &&
        !repeating &&
        !retrying &&
        !barWaiting &&
        !accountOpening &&
        !running.size
      )
        return null
      end(LEFT)
      return over ? 'sheet' : 'bar'
    },

    /** This sheet is the one showing the flow now. */
    sheetShown(sheet: object) {
      shownSheet = sheet
    },

    /** "Not now", or the sheet closed by the reader. A sheet that is no
     * longer the one showing (a sheet closed and opened again, whose old
     * body unmounts after the new one opened) closes nothing: the open
     * sheet keeps its lock, its view and its tip. */
    dismiss(sheet?: object) {
      if (sheet && shownSheet && sheet !== shownSheet) return
      // Back on the bar already, its press ready again (`pressNow`).
      if (armed) return
      // Nothing under way here (no prompt, no run): the lock goes, so
      // another tab is not told a first tip is being set up in this one.
      // Not at once: a remount opens the sheet again straight away.
      const underWay =
        view.name === 'prompting' ||
        view.name === 'away' ||
        view.name === 'still-opening'
      if (!underWay) {
        stopLetGo?.()
        stopLetGo = after(DISPOSE_AFTER_MS, () => {
          stopLetGo = null
          lock.release()
          lock.drop?.()
        })
      }
      if (view.name === 'still-opening') set({ name: 'away' })
      // The bar's refusal goes with the sheet; a press made while the
      // sheet closes (its own "Sending") stays.
      if (
        (view.name === 'refused' || view.name === 'account-failed') &&
        firstTip.get().phase === 'refused'
      ) {
        firstTipWriter.set({ phase: 'idle' })
      }
      // A renewal that finished: reset with no redraw, so this sheet closes
      // on its view and the next one never draws it.
      if (renewal?.done) {
        renewal = null
        view = { name: 'preparing' }
      }
      // Paused: no account was made. The next press starts fresh (and the
      // readiness answer says whether a first tip is available then).
      if (view.name === 'account-failed' && view.reason === 'paused') {
        passkey = null
        resent = false
        account = null
        accountUser = null
        run = null
        accountUnknown = false
        accountExpired = false
        nextRun()
        set({ name: 'preparing' })
      }
      if (view.name !== 'prompting' && view.name !== 'away') closed = true
      closedOver = view.name === 'prompting'
      // Closed while a press waited for the answer: that press is let go.
      if (closed && heldAt !== null) {
        heldAt = null
        repeating = false
        if (view.name === 'preparing') set({ name: 'preparing' })
      }
      // Closed before the press: an unused challenge is kept for the next
      // one, and what stopped this press is over, unless the sheet opens
      // again at once (a remount).
      if (!passkey && closed) {
        stopDispose?.()
        if (!closedOver) giveBack()
        stopDispose = after(DISPOSE_AFTER_MS, () => {
          stopDispose = null
          // Not while the bar has its press back.
          if (closed) keepUnused()
          if (view.name === 'start' && view.note)
            set({ name: 'start', note: null })
        })
      }
    },
  }
  createNow = () => api.create()
  /**
   * The flow is let go: its run, its timers and its lock end here, for good.
   * A late answer finds nothing to go on with, and a later press starts
   * afresh.
   */
  const end = (why?: symbol) => {
    stops += 1
    underOtherTab = null
    firstTipWriter.pressing(false)
    nextRun()
    for (const calls of running) endCalls(calls, why)
    stopTimer?.()
    stopLimit?.()
    stopRefresh?.()
    stopDispose?.()
    stopLetGo?.()
    stopPrompt?.()
    stopTimer = stopLimit = stopRefresh = stopDispose = stopLetGo = null
    stopPrompt = againAt = early = null
    notOpen = false
    barWaiting = false
    if (prepared) services.dispose?.(prepared.create)
    prepared = null
    passkey = null
    resent = false
    account = null
    accountUser = null
    opening = null
    accountOpening = retrying = false
    run = signInCredential = null
    signedInStart = false
    accountUnknown = false
    accountExpired = accountRetried = false
    closed = ended = true
    armed = kept = closedOver = followed = false
    wants.clear()
    asked = resumed = null
    heldAt = saving = null
    cheaper = repeating = false
    lock.release()
    lock.drop?.()
    set({ name: 'preparing' })
  }
  return api
}

export type Flow = ReturnType<typeof createFlow>
