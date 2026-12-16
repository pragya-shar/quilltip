'use client'

import { lazyPart } from '@/system/lazyPart'
import { useRouter } from 'next/navigation'
import { createPortal } from 'react-dom'
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { Button } from '@/system/components/Button'
import { KeepButton } from '@/system/components/KeepButton'
import { TipButtonFace } from '@/system/components/TipButtonFace'
import { TipControl } from '@/system/components/TipControl'
import { watchFocusSlot } from '@/system/focusSlot'
import { TipIcon } from '@/system/icons'
import { Dock } from '@/shell/Dock'
import { sheetFor } from '@/shell/sheetRegistry'
import { declaredSheet } from '@/shell/sheets'
import { sheetStack } from '@/shell/sheetStack'
import { openSignIn, signInHref } from '@/shell/signIn'
import { warmSheet } from '@/shell/sheets/preload'
import { useBalanceReading } from '@/shell/balance'
import type { FirstTipBar, UseFirstTipBar } from './firstTipKit'
import { EARLY_PRESS_LIMIT_MS, useEarlyPress } from '@/hooks/read/useEarlyPress'
import { takeEarlyTip } from '@/shell/earlyTip'
// The store only (a first load may hold it): the session a press is made in.
import { labelAmount, TIP_FINAL_REFUSAL_SHORT } from '@/system/money/tip'
import { paymentsStore } from '@/lib/payments/store'
// The target key alone (no runtime): which target a controller sends for.
import { targetsShown } from './targetsShown'
// Types only: the money layer's code is in `LiveTip`, loaded after the page.
import type { Money, TipController, TipPhase } from '@/hooks/read/payments'
import { BalanceCaption } from './BalanceCaption'
import type { SentReceipt } from './receipt'
import { loadReceipt } from './receiptLoader'
import { readToday, tipStops } from './tipStops'
import { READ_ACTS_ID, READ_FINE_ID } from './readIds'
import type { SelectionActivation } from '@/hooks/read/usePassageSelection'
import type { ChosenLine } from './LineEngine'
import type { BandHold } from './bandHold'
import type { WalletHold } from './WalletTipAction'
import type { LiveTipValue } from './LiveTip'
import { NO_KEY_TIP_SHEET, type NoKeyTipProps } from './noKeyTip'
import type { IslandArticle } from './readModel'
import type { TipFirstPaint } from './tipFirstPaint'
import { amountWithin } from './amountWithin'
import { TESTNET_SENTENCE } from './testnet'

/** The arrival after a first publish: loaded only when it is armed. */
const LiveArrivalSlot = lazyPart(() =>
  import('./LiveArrivalSlot').then((module) => module.LiveArrivalSlot)
).Part
/** The sent state: it rises from the bar (`DockReceipt`). Loaded once a line
 * is chosen or the tip is on its way, never with the page. */
const Receipt = lazyPart(loadReceipt)
/** A build with the first-tip path on (NEXT_PUBLIC_FIRST_TIP=passkey): a
 * build constant, so a build with it off drops every use of the kit below. */
const FIRST_TIP = process.env.NEXT_PUBLIC_FIRST_TIP === 'passkey'
/** A build with Tip from wallet on (NEXT_PUBLIC_WALLET_TIP=on): a build
 * constant, so a build with it off drops the action and its code. With it
 * on, the action loads after the page, in a row kept for it. */
const WALLET_TIP = process.env.NEXT_PUBLIC_WALLET_TIP === 'on'
const WalletTipSlot = WALLET_TIP
  ? lazyPart(() =>
      import('./WalletTipAction').then((module) => module.WalletTipAction)
    ).Part
  : null
/** No first tip on this bar: every page but the article. */
const useNoFirstTip = (_signedOut: boolean): FirstTipBar | null => null

/** The sign-in intent builders and store: loaded on a signed-out press. */
const intents = () => import('./signInPress')

/** What a tip that the server accepted was for. */
export type SentTip = {
  requestId: string
  amount: Money
  passage: ChosenLine | null
}

type TipBarProps = {
  article: IslandArticle
  /** What the server knows: the amount the button states first. */
  firstPaint: TipFirstPaint
  /** The money layer, once its code has loaded (`LiveTip`); else null. */
  live: LiveTipValue | null
  /** Its code did not load: the bar offers to try again. */
  liveFailed?: boolean
  /**
   * A tip that was on its way when the money layer's code threw: the bar
   * says it is checking it, takes no press, and Try again reloads only the
   * code, until the layer reports a phase for it again.
   */
  heldPhase?: TipPhase | null
  onRetryLive?: () => void
  passage: ChosenLine | null
  selectionMatches?: (
    line: ChosenLine | null,
    activation: SelectionActivation
  ) => boolean
  /** Whether the chosen line is kept, and a save is under way. */
  kept: boolean
  keepPending: boolean
  /** Keeps the chosen line, or lets it go. */
  onKeepChange: (keep: boolean) => void
  /** True while a tip is held, queued or sending: lines must not change. */
  onLockChange: (locked: boolean) => void
  /**
   * The line a tip is in flight for (taken, held, sending, being checked,
   * or Sent until the bar has shown it), else null: the island keeps it as
   * the bar's target when the chosen line goes (a tipped mark redrawn over
   * it, a clear), so the bar never swaps to the article mid-tip.
   */
  onHoldLine?: (line: ChosenLine | null) => void
  /** Once per accepted tip, with the line captured at the press. */
  onSent: (tip: SentTip) => void
  /** The arrival after a first publish is armed (`liveArrival.ts`). */
  arrivalArmed?: boolean
  /** The arrival is over. */
  onArrivalDone?: () => void
  /** The receipt is on screen: the page makes room above it for the line. */
  onReceipt?: (line: ChosenLine | null) => void
  /** A resumed tip intent's ceiling, in cents, after sign-in. */
  resumeCeiling?: number | null
  /** Holds the band under a drawn line (the engine's `holdBand`); `ms`
   * is the expected wait. */
  holdBand?: (span: ChosenLine, options?: { ms?: number }) => BandHold | null
  /** One fine line under the dock's row (the writer page: where the tip
   * goes). */
  note?: ReactNode
  /** What a signed-out press is and agrees to (`ColdFine`), given by a page
   * whose bar takes a newcomer's first tip: that reader's bar is then one
   * button, this sentence under it, and two quiet ways in. */
  fine?: ReactNode
  /** Beside Keep for a chosen line (the article: Share). */
  lineAction?: ReactNode
  /**
   * The bar is away from its article (the writer page's dock): no line
   * engine runs here to resume a signed-out tip, so sign-in carries no
   * intent, and the note carries the testnet line in place of the bar's
   * own.
   */
  away?: boolean
  /** A newcomer's first tip (components/read/firstTipKit.tsx): passed by the
   * article view only, so no other page loads any of it. */
  newcomerKit?: { useBar: UseFirstTipBar } | null
  /**
   * The article's state is not known now (its live read failed): no new
   * tip is offered. A tip already on its way keeps its own phase.
   */
  closed?: boolean
}

/** The Pocket's quick-tips sheet (shell/sheets/pocket.ts): set up or
 * renew quick tips on this device, `{ need, verb }`. */
const QUICK_TIPS_SHEET = 'quick-tips'

/** A press held before the page scripts and older than this is let go
 * without words: "Nothing sent" is for a press the reader just made. */
export const EARLY_PRESS_WORDS_MS = 10_000

/** No pending tips (a stable empty list for the store read). */
const NO_PENDING: readonly (readonly string[])[] = []

/** What the status region says for a press that was not sent. */
const MISSED_SAID = 'Nothing was sent. Tap to tip again.'
/** The pair this browser's sign-in token names now, read again (a render
 * can carry an older one). */
const pairNow = () => {
  paymentsStore.readSession()
  return paymentsStore.get().session
}

/** How long a press has to become a tip before its ink lifts. */
const INK_WAIT_MS = 400

/** The longest a press on the set-up waits for the key check. */
export const KEY_WAIT_MS = 5000

/** Presses this close together are one. A press just after a sheet or
 * dialog closes is the shell's to hold (its press guard). */
const PRESS_GUARD_MS = 400

/** How long the bar itself says "Sent $1" when the receipt's code does not
 * come: then the tip is let go, and the bar is ready for another. */
export const SENT_HOLD_MS = 3000

/** How long the pressed button says "Sent $1" in its own place, while the
 * line floods, before the receipt rises over it. */
export const SENT_IN_PLACE_MS = 450

/** How long the receipt takes to cover the bar (`--qt-dur-sheet`): until
 * then the button under it still says Sent. */
const COVERED_MS = 400

/** How long the bar says the price pause a press met, and takes no press:
 * both end together. A pause that lasts is then the layer's own. */
export const PAUSE_MET_MS = 10_000

/** How long an accepted tip waits for the receipt to say it first. */
const SAY_AFTER_MS = 600

/** A tip still sending after this long offers Balance, one tap away. */
export const SENDING_LONG_MS = 4000

/** A tip whose outcome is not known yet (the system's words for it). */
const CHECKING_WORDS = 'Checking this tip'

/** The signer's stop for a press whose price moved out of bounds: the
 * price pause, met only at the press. */
const PRICE_STOP = 'STOPPED_price_out_of_bounds'
/** The server's refusal of a tip over today's limit. */
const DAILY_LIMIT = 'TAB_DAILY_LIMIT'
/** A press refused at its price before anything was signed: the price
 * pause met at the press, or a prepare outside the most or the least that
 * press allows (lib/payments/signBounds.ts). */
const PRICE_REFUSALS = new Set([
  PRICE_STOP,
  'STOPPED_below_limit',
  'STOPPED_above_limit',
])

/** The words after a press that waited too long for the money layer. */
const MISSED_WORDS = 'Nothing sent. Tap to tip'

/**
 * The controller the bar draws before the money layer has loaded: the
 * server's amount, nothing to choose and nothing sent. A press is recorded
 * and handed to the real controller once it is ready (`useEarlyPress`).
 * `missed`, as in the layer: a press recorded early and dropped, so nothing
 * was sent (the early press's own record).
 */
function firstPaintTip(
  firstPaint: TipFirstPaint,
  missed: boolean
): TipController {
  const offer = firstPaint.offer?.amount ?? null
  return {
    state: { phase: 'idle' },
    amount: offer,
    // Terms read and no amount fits: no price, so tipping is paused.
    blocked: firstPaint.known && !offer ? 'price' : null,
    amounts: firstPaint.picks ?? [],
    setAmount: () => {},
    tip: async () => {},
    reset: () => {},
    ready: false,
    warming: false,
    queued: false,
    missed,
    unavailable: null,
    signedOut: null,
  }
}

/** A button with no amount yet: the public terms were not read in time. */
const NO_AMOUNT: Money = { cents: 0, display: '' }

/** A line's place in the text. */
type Place = { startOffset: number; endOffset: number } | null

/** What a press's button stated: its amount and its line. */
type Stated = { cents?: number | null; line: Place }

/** Whether two lines (or none) are the same line of the text. */
function sameLine(a: Place, b: Place) {
  if (!a || !b) return a === b
  return a.startOffset === b.startOffset && a.endOffset === b.endOffset
}

/** The Pocket's add-money sheet (`ADD_MONEY_SHEET`), with the tip it is
 * for; the balance until the Pocket has registered it. */
function openAddMoney(need: Money | null) {
  // Registered or declared lazily (shell/sheets/pocket.ts): either opens.
  if (sheetFor('add-money') || declaredSheet('add-money'))
    sheetStack.open('add-money', need ? { need } : {})
  else sheetStack.open('pocket')
}

/**
 * The tip bar under the article: the balance as a button that opens it,
 * Keep and Share for a chosen line, and the system's tip control ("Tip $1",
 * or "Tip this line $1" while a line is chosen) with its amounts in view.
 * One press sends, and pale ink runs over the line at once; an accepted tip
 * floods it, and the receipt rises from the bar (`DockReceipt`).
 * Amounts, limits and sending come from the money layer (`useTip`,
 * `useBalance`); this bar writes the button's amounts in the layer's short
 * form and adds nothing. A tip does nothing else: it never keeps, follows
 * or shares, and never names the reader.
 */

export function TipBar({
  article,
  firstPaint,
  live,
  liveFailed = false,
  heldPhase = null,
  onRetryLive = () => {},
  passage,
  selectionMatches,
  kept,
  keepPending,
  onKeepChange,
  onLockChange,
  onHoldLine = () => {},
  onSent,
  arrivalArmed = false,
  onArrivalDone = () => {},
  onReceipt = () => {},
  resumeCeiling = null,
  holdBand = () => null,
  note = null,
  fine,
  lineAction,
  away = false,
  newcomerKit,
  closed = false,
}: TipBarProps) {
  // A press before the controller is ready is recorded and shown as taken,
  // then handed to it once (`early.take`), or dropped (`useEarlyPress`).
  const early = useEarlyPress<ChosenLine | null>()
  const router = useRouter()
  // Mounted: a press held before the page scripts ran has been taken.
  const [wired, setWired] = useState(false)
  // Until the money layer's code has loaded, the server's first paint.
  const firstTip = useMemo(
    () => firstPaintTip(firstPaint, early.missed),
    [firstPaint, early.missed]
  )
  // Before the payments shell has attached, the live controller reads
  // 'absent' for a moment: that is not "no tipping here", so the bar keeps
  // its first-paint face, and a press in that moment is taken early.
  const tip = live && live.tip.unavailable !== 'absent' ? live.tip : firstTip
  // The controller sends for its own target (`tip.target`), which follows
  // the chosen line a moment after the bar shows it: a press waits until the
  // two agree, so a tip is never sent for a target other than the line the
  // button names, and the mark and the receipt name what was sent.
  // A controller that names no target is trusted only for the article: a
  // shown line waits for a controller made for it.
  const aligned = tip.target
    ? targetsShown(tip.target, article.id, passage)
    : passage === null
  const balance = live?.balance ?? null
  // Before the layer loads the one amount is the server's, in short form.
  const short =
    live?.short ?? ((amount: Money) => firstPaint.offer?.short ?? amount)
  const amounts = live ? tip.amounts.map(live.short) : (firstPaint.picks ?? [])
  const state = tip.state
  // A failure is drawn by its outcome (`tipOutcome`, worked out by the
  // lazy code, `live.outcome`): only a confirmed refusal says nothing was
  // charged and offers Try again (a new tip).
  // Anything else is not known yet: the control says it is checking and
  // takes no press (no new tip for that press, nothing promised either
  // way), and the reader goes on reading, choosing and keeping lines.
  const checking = state.phase === 'failed' && live?.outcome !== 'refused'
  // A refusal no retry can change (`final`): from when it is first shown,
  // tipping stays off on this article for this reader for the page session
  // (`tipStops`), on every line and bar, so the same refusal is never met
  // again. Its own face (Keep reading) still draws.
  const stopped = useSyncExternalStore(
    tipStops.subscribe,
    () => tipStops.has(article.id),
    () => false
  )
  const finalShown = state.phase === 'failed' && Boolean(state.final)
  useEffect(() => {
    if (finalShown) tipStops.stop(paymentsStore.get().session, article.id)
  }, [finalShown, article.id])
  // Tips from the balance paused on this device (the price moved sharply):
  // the button says so and takes no press while it lasts. Met only at a
  // press, it is a refusal of that press (PRICE_STOP); the bar says the
  // pause, not a refusal with Try again, until the pause ends or a moment
  // has gone by.
  const paused = tip.unavailable === 'price-paused'
  const [pauseMet, setPauseMet] = useState(false)
  // Today's limit reached: no tip from the balance until tomorrow, on any
  // article, so the same refusal is not met again.
  const spent = useSyncExternalStore(
    tipStops.subscribe,
    () => tipStops.has(readToday()),
    () => false
  )
  const limitMet =
    state.phase === 'failed' && !checking && state.code === DAILY_LIMIT
  useEffect(() => {
    if (limitMet) tipStops.stop(paymentsStore.get().session, readToday())
  }, [limitMet])
  const newTipsOff = stopped || paused || pauseMet || spent
  const showDisabledTip =
    (stopped || paused || pauseMet) &&
    (state.phase === 'idle' ||
      state.phase === 'needs-funds' ||
      state.phase === 'offline' ||
      (state.phase === 'failed' && !checking && !state.final))
  const pausedAtPress = state.phase === 'failed' && state.code === PRICE_STOP
  const priceRefused =
    state.phase === 'failed' && PRICE_REFUSALS.has(state.code ?? '')
  useEffect(() => {
    if (!pauseMet) return
    const over = setTimeout(() => {
      setPauseMet(false)
      setSaid('')
    }, PAUSE_MET_MS)
    return () => clearTimeout(over)
  }, [pauseMet])
  // The shell's store knows the session and the balance before the layer
  // loads, so the balance row does not wait for it.
  const reading = useBalanceReading()
  const auth = reading.auth
  // A newcomer's first tip on this article: taken at a signed-out press,
  // its account and practice money opening, then handed to this bar.
  // The store's state arrives through the hand-off, mounted from the press,
  // so none of the first tip is in this page's first load.
  // What the bar says once, in a region mounted empty (its own tips, and a
  // first tip's end).
  const [said, setSaid] = useState('')

  // Set while a handed-over press waits for the controller's first phase,
  // so the bar does not flash idle between the two.
  const [handedOver, setHandedOver] = useState(false)
  useEffect(() => {
    if (handedOver && state.phase !== 'idle') setHandedOver(false)
  }, [handedOver, state.phase])
  useEffect(() => {
    if (!handedOver) return
    const stop = setTimeout(() => setHandedOver(false), 1000)
    return () => clearTimeout(stop)
  }, [handedOver])
  const taken = early.pending || handedOver

  // A press on the set-up while the key check runs: acted on once the
  // check answers (the set-up, or the choices if this browser cannot).
  const [waitingKey, setWaitingKey] = useState(false)
  // The session that press was made in (read when it began to wait).
  const waitSession = useRef<string | null | undefined>(undefined)
  // The amount and the line that press stated: the key step sends only
  // those, never what the bar shows when the check answers.
  const waitPress = useRef<Stated | undefined>(undefined)
  const waitForKey = (stated: Stated) => {
    waitSession.current = pairNow()
    waitPress.current = stated
    setWaitingKey(true)
  }
  // A check that never answers does not hold the press: past the limit
  // the press goes on as not known (the set-up).
  const [keyWaitOver, setKeyWaitOver] = useState(false)
  useEffect(() => {
    if (!waitingKey) return setKeyWaitOver(false)
    const stop = setTimeout(() => setKeyWaitOver(true), KEY_WAIT_MS)
    return () => clearTimeout(stop)
  }, [waitingKey])

  // A signed-out visitor sees the default amount from public data.
  const offer = tip.signedOut
  const signedOut =
    offer !== null ||
    tip.unavailable === 'signed-out' ||
    balance?.status === 'signed-out' ||
    auth === 'signed-out'
  // The same hook on every draw: the kit is a page's own, never swapped
  // (it is a module constant, components/read/firstTipKit.tsx: never build
  // one per render). Signed out, it loads the first tip's code before any
  // press.
  const useNewcomer = (FIRST_TIP && newcomerKit?.useBar) || useNoFirstTip
  // With a line chosen, the kit asks for the first tip's offer early.
  const newcomer = useNewcomer(signedOut, !!passage)
  const newcomerHeld = FIRST_TIP && !!newcomer?.held
  // A tip from the reader's wallet is under way, for this line: the line and
  // the balance tip wait for it.
  const [walletHeld, setWalletHeld] = useState<WalletHold>(null)
  // A tip just accepted, said in the place it was pressed until its receipt
  // has covered the bar.
  const [accepted, setAccepted] = useState<SentReceipt | null>(null)
  // A signed-out reader's tip is the default amount: $1.
  const coldAmount =
    offer?.amount || (tip.ready ? null : firstPaint.offer?.amount) || null
  /** That amount as the button states it; none, and it states none. */
  const shownCold = coldAmount && short(coldAmount)

  // While a tip is taken, held, queued, sending or checked by the money
  // layer (its answer is late; the check ends as sent, found or refused),
  // the line cannot change: the press captured it, and the mark, the band
  // and the receipt use that capture. A failure that proves nothing (the
  // bar's "Checking your tip", with no end of its own) leaves the lines
  // free; the bar still keeps its line as the target (below) until the
  // reader chooses another.
  const busy =
    newcomerHeld ||
    taken ||
    state.phase === 'sending' ||
    state.phase === 'checking' ||
    state.phase === 'sent' ||
    tip.queued
  const [receipt, setReceipt] = useState<SentReceipt | null>(null)
  const [folded, setFolded] = useState(false)
  // The tip under way, or on the receipt, was a press that waited for the
  // page: a line chosen again after sign-in then waits for its receipt too,
  // and does not take its place unseen.
  const waited = useRef(false)
  // Signed out, no tip of this reader is on its way: a phase left from an
  // account that signed out in another tab locks nothing.
  // A first tip opening for a signed-out reader keeps its line too.
  const locks =
    (busy && (!signedOut || newcomerHeld)) ||
    !!walletHeld ||
    !!accepted ||
    (waited.current && !!receipt && !folded)
  useEffect(() => onLockChange(locks), [locks, onLockChange])

  // The amount the first paint's button carries for the shell's hold of a
  // press made before the page scripts ran: only in the server and the
  // hydration render (before the live code and before mount, so both
  // renders agree), only on the idle face of a reader not signed out, and
  // only a positive whole number of cents, the amount the bar would send.
  const firstCents = tip.amount?.cents
  // Away from the article (the writer page's dock) the press would be
  // recorded for another path and let go: the button carries no amount.
  const earlyCents =
    !wired &&
    !live &&
    !away &&
    !signedOut &&
    state.phase === 'idle' &&
    typeof firstCents === 'number' &&
    Number.isInteger(firstCents) &&
    firstCents > 0
      ? firstCents
      : undefined

  const pressed = useRef<{ passage: ChosenLine | null; at: number } | null>(
    null
  )
  // The line its tip is in flight for, through Sent and through a check;
  // an end that is not known here ('unconfirmed') releases it, with its
  // words.
  // A signed-out reader's first tip holds its line too, while the account
  // opens: a redraw that unchooses the line never turns it into a tip for
  // the article.
  const holdsTarget =
    ((busy || checking) && (!signedOut || newcomerHeld)) ||
    !!walletHeld ||
    !!accepted
  // A first tip's own line, from its press, while it is under way.
  const firstTipShown = FIRST_TIP && newcomer ? newcomer.line(passage) : passage
  const heldLine = walletHeld
    ? walletHeld.line
    : accepted
      ? accepted.line
      : holdsTarget
        ? pressed.current
          ? pressed.current.passage
          : firstTipShown
        : null
  useEffect(() => onHoldLine(heldLine), [heldLine, onHoldLine])
  // The bar's own tip, by its request id. A failed or unconfirmed phase
  // may carry none; the last id the bar saw then stands for it. A new
  // press starts a new tip: until it has an id, no earlier one stands in.
  const lastRequest = useRef<string | null>(null)
  /** Sends through the controller, for the line captured at the press. */
  const send = (line: ChosenLine | null, pressPriceUsd?: number) => {
    if (newTipsOff) return
    pressed.current = { passage: line, at: Date.now() }
    lastRequest.current = null
    waited.current = false
    // A new tip: the last one's receipt is over.
    setReceipt(null)
    setAccepted(null)
    Receipt.preload()
    void tip.tip(pressPriceUsd === undefined ? undefined : { pressPriceUsd })
  }
  /** A press on the tip button, with the amount the button stated. */
  const press = (stated: { cents: number }) => {
    const now = Date.now()
    // A press already taken waits; a second one does nothing.
    if (early.pending) return
    // Nothing new while the article's state is unknown (a "Try again"
    // after a refusal included).
    if (closed || newTipsOff) return
    // A double press is not two tips. (The second tap of a double tap that
    // closed a sheet above the bar is held by the shell's press guard.)
    if (pressed.current && now - pressed.current.at < PRESS_GUARD_MS) return
    if (!live || !tip.ready || !aligned) {
      // Taken now, for this line and this amount; sent once the controller
      // is ready for this target, and only if it would send the same.
      const pair = pairNow()
      if (early.record(passage, stated.cents, pair))
        pressed.current = { passage, at: now }
      return
    }
    early.clearMissed()
    send(passage)
  }

  // The line each request was sent for, kept from its first "sending": a
  // tip being checked can still be accepted later, after the reader has
  // chosen and pressed on another line.
  const lineOf = useRef(new Map<string, ChosenLine | null>())
  useEffect(() => {
    if (state.phase === 'sending' && !lineOf.current.has(state.requestId))
      lineOf.current.set(state.requestId, pressed.current?.passage ?? null)
  }, [state])
  // The ink on the line while its tip is pressed, taken or sending: one
  // hold for the whole wait, flooded when the tip is accepted, released
  // when it is not. Before the report below, so the flood starts on the
  // marks the reader saw, before the line is redrawn as tipped.
  const band = useRef<BandHold | null>(null)
  const bandLine = walletHeld
    ? walletHeld.line
    : holdsTarget
      ? pressed.current
        ? pressed.current.passage
        : passage
      : null
  useEffect(() => {
    // Accepted: `onReceived` floods it.
    if (state.phase === 'sent' || accepted) return
    if (!bandLine) {
      band.current?.release()
      band.current = null
      return
    }
    // Null when the line has no mark drawn. A press is made on a chosen
    // line, which is drawn before it can be pressed, so it is not tried
    // again: the tip goes on, with the bar's own words, without a band.
    band.current ??= holdBand(bandLine)
  }, [state.phase, accepted, bandLine, holdBand])
  useEffect(() => () => band.current?.release(), [])
  // The ink answers the finger: it starts when the button goes down, and
  // lifts if that press sends nothing (the finger slid off, a refusal).
  const holdsNow = useRef(holdsTarget)
  useEffect(() => {
    holdsNow.current = holdsTarget
  })
  const ink = (event: { target: EventTarget; button: number }) => {
    const line = passage
    const button = (event.target as Element).closest(
      '.qt-tip__button, .qt-read__signin'
    )
    const sends =
      (WALLET_TIP &&
        button?.matches('[data-wallet-tip-action]:not([aria-disabled])')) ||
      sendable ||
      (signedOut
        ? FIRST_TIP
        : !live || (state.phase === 'failed' && !live.refusal?.leave))
    if (!line || !sends || event.button || band.current || !button) return
    const drawn = (band.current = holdBand(line))
    if (!drawn) return
    const lift = () => {
      if (holdsNow.current || band.current !== drawn) return
      drawn.release()
      band.current = null
    }
    const end = new AbortController()
    const up = (over: Event) => {
      end.abort()
      setTimeout(lift, over.type === 'pointerup' ? INK_WAIT_MS : 0)
    }
    addEventListener('pointerup', up, { signal: end.signal })
    addEventListener('pointercancel', up, { signal: end.signal })
  }

  // A tip still sending after a few seconds: Balance is offered, one tap
  // away, while it is not known.
  const [sendingLong, setSendingLong] = useState(false)
  useEffect(() => {
    if (state.phase !== 'sending') return setSendingLong(false)
    const long = setTimeout(() => setSendingLong(true), SENDING_LONG_MS)
    return () => clearTimeout(long)
  }, [state.phase])

  // The pair signed in when a line came to stand in the button's place
  // (`lineHere`).
  const lineFor = useRef<string | null | undefined>(undefined)
  // The session pair now (a refresh keeps it): a press that waits is
  // dropped when it changes (below), and a receipt shown for another goes.
  const session = useSyncExternalStore(
    paymentsStore.subscribe,
    () => paymentsStore.get().session,
    () => null
  )
  // Report each accepted tip once, with the line captured at the press.
  const reported = useRef<string | null>(null)
  /** A tip was accepted. In one frame the button that sent it says Sent and
   * the marker floods the marks the reader saw; the line is redrawn as
   * tipped once the flood is full; then the receipt rises over the bar. */
  const onReceived = (sent: SentTip, payer: SentReceipt['payer']) => {
    const full = band.current?.flood()
    band.current = null
    if (full) setTimeout(onSent, full, sent)
    else onSent(sent)
    setAccepted({
      requestId: sent.requestId,
      amount: short(sent.amount),
      payer,
      article,
      line: sent.passage,
    })
  }
  useEffect(() => {
    if (!accepted) return
    // With reduced motion nothing is waited for: the receipt fades in.
    const rise = setTimeout(
      () => {
        setFolded(false)
        setReceipt(accepted)
      },
      matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 0
        : SENT_IN_PLACE_MS
    )
    return () => clearTimeout(rise)
  }, [accepted])
  useEffect(() => {
    if (state.phase !== 'sent' || reported.current === state.requestId) return
    reported.current = state.requestId
    const line = lineOf.current.has(state.requestId)
      ? (lineOf.current.get(state.requestId) ?? null)
      : (pressed.current?.passage ?? null)
    onReceived(
      { requestId: state.requestId, amount: state.amount, passage: line },
      'balance'
    )
    // One report per request id; the callbacks are stable enough.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state])
  // The tip is let go once its receipt is on screen, or, if that code does
  // not come, after a while, timed from the tip (its request id).
  const latestTip = useRef(tip)
  latestTip.current = tip
  const sentRequest = state.phase === 'sent' ? state.requestId : null
  useEffect(() => {
    if (!sentRequest && !accepted) return
    const over = setTimeout(letGo, SENT_HOLD_MS)
    return () => clearTimeout(over)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sentRequest, accepted])
  const covering = useRef<ReturnType<typeof setTimeout>>(undefined)
  /** The receipt has covered the bar, or was put away, or did not come: the
   * bar is ready for another tip. */
  const letGo = () => {
    clearTimeout(covering.current)
    setAccepted(null)
    if (latestTip.current.state.phase === 'sent') latestTip.current.reset()
  }
  // The receipt is for the line it names and the reader who sent it: the
  // next line chosen, or another reader, ends it. The tipped line itself is
  // let go first (the page clears it), so choosing it again ends it too.
  const tippedLineGone = useRef(false)
  const receiptFor = receipt?.requestId
  useEffect(() => {
    tippedLineGone.current = false
  }, [receiptFor])
  useEffect(() => {
    if (!passage) tippedLineGone.current = true
    else if (tippedLineGone.current)
      // Never a receipt that came with this same draw.
      setReceipt((now) => (now?.requestId === receiptFor ? null : now))
  }, [passage, receiptFor])
  useEffect(
    () => () => {
      setReceipt(null)
      setAccepted(null)
    },
    [session]
  )
  // The code is here before a press needs it.
  useEffect(() => {
    if (passage) Receipt.preload()
  }, [passage])
  // The chosen line's actions, and the balance beside them.
  const lineRow = !!passage && !locks
  // The wallet's action calls these from its effects: the same two for the
  // life of the bar.
  const walletSent = useRef<(sent: SentTip) => void>(() => {})
  walletSent.current = (sent) => onReceived(sent, 'wallet')
  const [onWalletSent] = useState(
    () => (sent: SentTip) => walletSent.current(sent)
  )
  const [onWalletHold] = useState(() => (hold: WalletHold) => {
    setWalletHeld(hold)
    if (!hold) return
    // A new tip: the last one's receipt is over.
    setReceipt(null)
    Receipt.preload()
  })
  // Where sign-in returns: the article, at the chosen line. A line is only
  // chosen in the browser, so this never differs from the server HTML.
  const returnTo = useMemo(
    () =>
      passage?.anchor ? `${article.href}#${passage.anchor}` : article.href,
    [article.href, passage]
  )
  // A signed-out reader may press: the intent code loads now, after the
  // page, so a press never waits for it.
  useEffect(() => {
    if (!signedOut) return
    void intents().catch(() => {})
  }, [signedOut])
  const linePassage = passage
    ? {
        text: passage.text,
        startOffset: passage.startOffset,
        endOffset: passage.endOffset,
      }
    : null
  /** What a signed-out press is for, as the sign-in contract's builders
   * take it. */
  const askedFor = (
    kind: 'tip' | 'keep',
    href: string,
    unasked: (() => void) | null = null,
    here?: Money
  ) => ({
    kind,
    article,
    passage: linePassage,
    ceiling: here ?? coldAmount ?? firstPaint.offer?.amount ?? null,
    short,
    away,
    next: unasked ?? (() => router.push(href)),
    unasked: !!unasked,
  })
  /**
   * Opens sign-in with what the reader meant to do, built by the sign-in
   * contract's builders: over the page when a sheet is registered, else on
   * the sign-in page, with the intent kept for this tab.
   */
  const signInWith = (
    kind: 'tip' | 'keep',
    href: string,
    opener: Element | null = null,
    /** Signed in, with an account whose first grant was never asked (a
     * reload while it opened): the first tip starts signed in, and if its
     * code does not load, Add money answers instead of sign-in. */
    unasked: (() => void) | null = null,
    /** Signed in, practice money covers this press and this phone has no
     * key for it (`LiveTip`'s `devicePress`): this amount, exactly,
     * through the key step; `unasked` answers if its code does not load. */
    here?: Money
  ) => {
    const asked = askedFor(kind, href, unasked, here)
    // A press that is ready goes straight to the system's passkey sheet,
    // with nothing awaited first.
    if (
      FIRST_TIP &&
      kind === 'tip' &&
      // Only with its amount and what it agrees to on screen.
      shownCold &&
      // A press from a sheet over the bar does not have them in view.
      opener &&
      cold === 'on' &&
      newcomer?.now(asked, passage, opener)
    )
      return
    // A first tip's press: drawn as pressed from the tap until its sheet
    // (or, if its code does not load, sign-in) answers.
    const release =
      (FIRST_TIP && kind === 'tip' && newcomer?.hold(opener)) || (() => {})
    // The reader at the press: the key step starts only for them.
    const pair = pairNow()
    void intents().then(
      ({ prepareReadSignIn }) => {
        const { tip, toSignIn } = prepareReadSignIn(asked)
        // A newcomer's tip: the first-tip sheet (a passkey, then this
        // tip), with that path on; else sign-in, as before. Also away from
        // the article (the writer page's dock): the sheet hands the tip to
        // this bar, for the article it names, so nothing needs resuming.
        if (
          FIRST_TIP &&
          tip &&
          newcomer?.open(
            tip,
            passage,
            article.title,
            toSignIn,
            release,
            here ? { pair } : Boolean(unasked)
          )
        )
          return
        release()
        toSignIn()
      },
      () => {
        // The sign-in code did not load: the press is not left pressed, and
        // the sign-in page answers it.
        release()
        if (unasked) unasked()
        else router.push(href)
      }
    )
  }

  /** A tip made with no account: the reader may make one now, by email where
   * the receipt's passkey cannot. Nothing about the tip changes. */
  const saveAccount = (mode: 'create' | 'sign-in') => {
    if (!openSignIn(null, { mode })) router.push(signInHref(returnTo))
  }

  /**
   * Set up quick tips on this device, in place: the Pocket's quick-tips
   * sheet over the same line, with the tip it is for. It sends nothing;
   * when quick tips are on, the sheet closes by itself and the bar offers
   * the tip again: the next press tips. An approval that ended is renewed
   * instead.
   */
  const setUpToTip = (
    amount: Money | null,
    opener: Element | null = null,
    /** A press that waited (for the money layer or the key check): what
     * its button stated. */
    stated?: Stated
  ) => {
    const sheet = () =>
      sheetStack.open(QUICK_TIPS_SHEET, {
        ...(amount ? { need: amount } : {}),
        verb: live?.setUp?.verb,
      })
    // A passkey account (`devicePress`), which no wallet sets up: practice
    // money that covers it, with no key here, sends it through this phone's
    // key step (no sheet); else its line shows in the button's place, and
    // the press does nothing more. If the step's code does not load,
    // nothing is sent, and the bar says so. A press that waited sends
    // only the amount and the line it stated: else nothing is sent, and
    // the bar says so.
    const way = deviceWay
    if (
      stated &&
      (way === '' ||
        (way === true &&
          (amount?.cents !== stated.cents ||
            !sameLine(stated.line, linePassage))))
    )
      early.miss()
    else if (way === true) {
      // A new press: an earlier one's "not sent" is not this one's.
      early.clearMissed()
      signInWith(
        'tip',
        article.href,
        opener,
        () => setSaid(MISSED_SAID),
        amount!
      )
    } else if (typeof way != 'string') sheet()
  }

  // After sign-in, once: the resumed tip's amount, within its ceiling.
  // Nothing is sent; the island chose the line.
  const ceilingSet = useRef(false)
  useEffect(() => {
    if (ceilingSet.current || resumeCeiling == null) return
    if (!tip.ready || signedOut || tip.amounts.length === 0) return
    ceilingSet.current = true
    const cents = amountWithin(
      resumeCeiling,
      tip.amounts.map((a) => a.cents)
    )
    // No choice fits under the ceiling: the ceiling itself, which the money
    // layer never raises, so none is chosen and the amounts ask. The
    // button never states more than the reader meant.
    tip.setAmount(cents ?? resumeCeiling)
    // Once, when the controller has its amounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumeCeiling, tip.ready, signedOut, tip.amounts.length])

  // How this account can add money, by the balance page's own rule,
  // worked out in the lazy layer (`dockAddMoney`): absent, a wallet account.
  const addMoney = !balance
    ? null
    : live?.addMoney === undefined
      ? 'add'
      : live.addMoney

  // What a tip at the default would need, when the balance is short.
  // A reader with no balance has no amounts yet: the amount the button
  // stated before (the server's offer) is what they were about to tip.
  const need =
    tip.amount ??
    balance?.limits?.defaultTip ??
    firstPaint.offer?.amount ??
    null

  // An article that cannot take a tip offers none, to anyone: known from
  // the server render, or from the money layer once it has loaded.
  const notTippable =
    article.tippable === false || tip.unavailable === 'not-tippable'
  // Tip from wallet (a build with it on): offered beside the balance tip,
  // and on an article whose balance tips are not on but whose writer has a
  // verified payout address registered. Never on the reader's own article,
  // away from the article, or while the article's state is not known.
  const walletTip =
    WALLET_TIP &&
    !away &&
    !closed &&
    article.walletTippable !== false &&
    !(notTippable && article.walletTippable !== true) &&
    tip.unavailable !== 'own-article'
  const notTippableLine = (
    <p className="qt-read__dock-line" role="status">
      {walletTip
        ? 'Tips from a balance are not on for this article.'
        : 'Tips are not on for this article.'}
    </p>
  )
  // A newcomer's bar: who wrote it, one button, what its press is and
  // agrees to, and two quiet ways in. It stays through their first tip, until
  // the receipt covers it, so nothing beside the pressed button moves. Not
  // known yet who is here: the shell's marker on <html> decides (read.css).
  const coldStays = useRef(false)
  if (signedOut) coldStays.current = true
  else if (!newcomerHeld && !accepted && state.phase !== 'sent')
    coldStays.current = false
  const cold =
    !FIRST_TIP || !fine || away || notTippable || closed
      ? undefined
      : coldStays.current
        ? 'on'
        : reading.auth === 'loading'
          ? 'auto'
          : undefined
  // The last press made no passkey: said in the first row, for its line.
  const unmade = newcomer?.stopped
  const notMade = unmade && unmade.line === passage ? unmade.words : null
  useEffect(() => {
    if (!notMade) return
    setSaid(notMade)
    return () => setSaid((now) => (now === notMade ? '' : now))
  }, [notMade])
  const label =
    passage && cold !== 'on'
      ? 'Tip this line'
      : `Tip ${article.writer.firstName}`
  /** For a reader who has an account: sign-in, with this tip kept. */
  const toAccount = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return
    event.preventDefault()
    const { href } = event.currentTarget
    const asked = askedFor('tip', href)
    void intents().then(
      ({ prepareReadSignIn }) => prepareReadSignIn(asked).toSignIn(),
      () => router.push(href)
    )
  }
  const signInLink = (
    <a
      className="qt-tip__button qt-read__signin"
      aria-describedby={cold ? READ_FINE_ID : undefined}
      href={signInHref(returnTo)}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return
        // With a script: the sheet, or the sign-in page with the intent
        // kept. Without one, the link itself goes to the sign-in page.
        event.preventDefault()
        signInWith('tip', event.currentTarget.href, event.currentTarget)
      }}
    >
      <TipButtonFace words={label} amount={shownCold?.display} />
    </a>
  )

  // The signed-in control. A taken press keeps the same button, with the
  // words it stated; one that waited too long says nothing was sent.
  // A handed first tip refused at its press's price: its own note says the
  // end. The refusal stays hidden until the control leaves it, also once
  // the first tip's state has moved on (the reset may come a draw later).
  const priceEndHidden = useRef(false)
  if (state.phase !== 'failed') priceEndHidden.current = false
  else if (FIRST_TIP && newcomer?.held && priceRefused)
    priceEndHidden.current = true
  const hidePriceEnd = priceRefused && priceEndHidden.current
  const shownAmount = tip.amount
    ? short(tip.amount)
    : (firstPaint.offer?.short ?? NO_AMOUNT)
  const shownState:
    | TipController['state']
    | {
        phase: 'other'
        words: string
        amount: Money
        busy: boolean
        detail?: string
      } =
    // A handed first tip refused at its press's price: its own note says
    // the end, and nothing offers to try again at another price.
    hidePriceEnd
      ? { phase: 'idle' }
      : // Taken: the control as it was, amount button included, so nothing
        // moves under the finger; the pressed look and aria-busy say it.
        taken && (live || firstPaint.known)
        ? state
        : taken
          ? { phase: 'other', words: label, amount: NO_AMOUNT, busy: false }
          : (early.missed || tip.missed) && state.phase === 'idle'
            ? {
                phase: 'other',
                words: MISSED_WORDS,
                amount: shownAmount,
                busy: false,
              }
            : !live && !firstPaint.known
              ? // No amount known yet: the words alone.
                { phase: 'other', words: label, amount: NO_AMOUNT, busy: false }
              : checking && state.phase === 'failed'
                ? // Not known yet: a status, not a button.
                  {
                    phase: 'other',
                    words: CHECKING_WORDS,
                    amount: state.amount,
                    busy: true,
                  }
                : pausedAtPress
                  ? // The pause, said in the first row; nothing to try again.
                    { phase: 'idle' }
                  : // A first tip keeps its pending words until it is sent.
                    (FIRST_TIP && newcomer?.sending(state)) || state
  // While a first tip opens, the bar shows it as taken, not sent: its
  // amount, "Sending", and the wait's words, in both of the bar's places.
  // The view loads with the first tip (the sheet opens long before).
  const newcomerOpening = FIRST_TIP ? newcomer?.opening(article) : null
  // The device state's amount: the tip's, else the default, else the
  // server's offer (`need`).
  const deviceAmount = need
  // What a press on the device's button does (`devicePressOf`): true, the
  // key step; a line in the button's place ('' while the kind is not
  // known); null, the set-up.
  const deviceWay =
    FIRST_TIP &&
    tip.unavailable === 'device' &&
    live?.devicePress?.(deviceAmount)
  /** The choices for a browser that cannot hold a protected key. */
  const openNoKeyChoices = () => {
    // A balance above $0, or one whose figure is not read: the balance
    // words ("Your balance stays as it is"); a $0 balance: add money.
    const available = balance?.available?.cents ?? null
    const props: NoKeyTipProps = {
      amount: deviceAmount ? short(deviceAmount) : null,
      writerName: article.writer.name,
      writerFirstName: article.writer.firstName,
      line: passage?.text ?? null,
      articleHref: article.href,
      anchor: passage?.anchor ?? null,
      funded: available === null || available > 0,
      cause: live?.keyCause ?? null,
    }
    sheetStack.open(NO_KEY_TIP_SHEET, props)
  }
  const keyHold = live?.keyHold
  /** The device button's one end for a press (`stated`, if it waited): a
   * wait for the key check, the choices, or the set-up. */
  const deviceEnd = (stated?: Stated, opener: Element | null = null) =>
    keyHold === 'checking'
      ? waitForKey(stated ?? { cents: deviceAmount?.cents, line: linePassage })
      : keyHold === 'no'
        ? openNoKeyChoices()
        : setUpToTip(deviceAmount, opener, stated)
  useEffect(() => {
    if (!waitingKey || (keyHold === 'checking' && !keyWaitOver)) return
    setWaitingKey(false)
    // Only for the reader who pressed: another one signed in since opens
    // nothing.
    if (pairNow() !== waitSession.current) return
    // Only while the bar still offers it: the reader may have moved on (a
    // key made in another tab, say). Nothing is sent for that press, and
    // the bar says so.
    if (tip.unavailable !== 'device') return early.miss()
    if (keyHold === 'no') openNoKeyChoices()
    else setUpToTip(deviceAmount, null, waitPress.current)
    // Once, when the answer comes (or the wait ends).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitingKey, keyHold, keyWaitOver])

  let held: React.ReactNode
  if (newcomerOpening) {
    held = newcomerOpening
  } else if (tip.unavailable === 'own-article') {
    // In the bar's place, so the bar keeps its size.
    held = <p className="qt-read__dock-line">This is your article.</p>
  } else if (notTippable) {
    held = notTippableLine
  } else if (closed && !busy) {
    // Not on its way (`busy` covers sending and sent): idle, or a refusal
    // or a stop that would offer Try again.
    // Fail closed: nothing that moves money while the article is unknown.
    held = (
      <p className="qt-read__dock-line" role="status">
        Tipping is not available now.
      </p>
    )
  } else if (signedOut) {
    held = signInLink
  } else if (heldPhase && heldPhase.phase !== 'idle' && 'amount' in heldPhase) {
    held = (
      <p className="qt-read__dock-line qt-read__dock-retry" aria-busy="true">
        {CHECKING_WORDS} {labelAmount(heldPhase.amount)}.{' '}
        {liveFailed && !live ? (
          // Reloads the bar's code only: never a second tip.
          <button type="button" className="qt-read__chip" onClick={onRetryLive}>
            Reload tip details
          </button>
        ) : null}
      </p>
    )
  } else if (liveFailed && !live) {
    // The money layer's code did not load: nothing can be sent until it
    // does, and a press taken before is dropped.
    held = (
      <p className="qt-read__dock-line qt-read__dock-retry">
        Tipping did not load.{' '}
        <button type="button" className="qt-read__chip" onClick={onRetryLive}>
          Try again
        </button>
      </p>
    )
  } else if (!showDisabledTip && tip.unavailable === 'device') {
    // A balance, and this device is not set up to tip from it: one press,
    // never a control that cannot be pressed. A passkey account's practice
    // money that covers it sends it, under the usual words, through this
    // phone's key step; else that account sees its line here, never the
    // wallet's set-up (`setUpToTip`). Else it leads to the set-up, or,
    // on a browser that cannot hold a protected key (`keyHold` 'no'), to
    // the choices (the line's address, Keep reading): a set-up cannot
    // finish there. Neither sends. A press while the check runs waits for
    // its answer (`waitingKey`), so it never goes to a set-up that cannot
    // finish; the words change only when the answer is "no".
    const amount = deviceAmount
    const cannot = live?.keyHold === 'no'
    const way = deviceWay
    held =
      typeof way == 'string' ? (
        // While the account's kind is not known (''), an empty line, as
        // the add-money line does: no set-up that a passkey account may
        // not have, and the control's box keeps its height.
        <p className="qt-read__dock-line" aria-busy={!way}>
          {way}
        </p>
      ) : (
        <Button
          variant="primary"
          icon={TipIcon}
          block
          loading={waitingKey}
          {...warmSheet(QUICK_TIPS_SHEET)}
          onClick={(event) => deviceEnd(undefined, event.currentTarget)}
        >
          {cannot || way
            ? amount
              ? `${label} ${short(amount).display}`
              : label
            : `${live?.setUp?.words ?? 'Set up to tip'}${amount ? ` ${short(amount).display}` : ''}`}
        </Button>
      )
  } else if (
    !showDisabledTip &&
    (tip.unavailable === 'no-balance' || tip.blocked === 'balance')
  ) {
    // Not enough balance, before any press: a way forward, with the need.
    // Practice money from a first tip left opening (a reload) may still
    // land: no "Add money" while it may.
    held =
      FIRST_TIP && newcomer?.giftUnasked ? (
        // The account a reload left without its grant: this press asks for
        // it and tips, signed in, with no passkey.
        <Button
          variant="primary"
          icon={TipIcon}
          block
          onClick={(event) =>
            signInWith('tip', article.href, event.currentTarget, () =>
              openAddMoney(need)
            )
          }
        >
          {need ? `Tip ${short(need).display}` : 'Tip'}
        </Button>
      ) : FIRST_TIP && newcomer?.giftOnWay ? (
        <p className="qt-read__dock-line">Your practice money is on its way.</p>
      ) : addMoney === 'add' ? (
        <Button
          variant="primary"
          icon={TipIcon}
          block
          onClick={() => openAddMoney(need)}
        >
          {need ? `Add money to tip ${short(need).display}` : 'Add money'}
        </Button>
      ) : (
        // An account that cannot add money: no way to add money that would
        // lead nowhere, one line that is true for it. While the account
        // kind is not known, an empty line: nothing that may turn into
        // another control, and the control's box keeps its height.
        <p className="qt-read__dock-line" aria-busy={!addMoney}>
          {addMoney?.line}
        </p>
      )
  } else if (tip.blocked === 'price') {
    // No price known: no button to offer, stopped or paused or not.
    held = (
      <p className="qt-read__dock-line">
        Dollar amounts are not available right now, so tipping is paused.
      </p>
    )
  } else {
    // The words come with the money layer (`LiveTip`), the only source of
    // a reason or a limit.
    // Today's limit: the refusal says it first, with Keep reading.
    const limit = spent && state.phase !== 'failed' ? 'daily' : tip.blocked
    const words =
      tip.unavailable && !paused
        ? (live?.words?.[tip.unavailable] ?? 'Tipping is not available now')
        : (limit && live?.words?.[limit]) || null
    held = (
      <TipControl
        refusal={live?.refusal}
        onLeave={() => {
          tip.reset()
          const way = state.phase === 'failed' ? live?.refusal?.way : null
          if (way === 'add-money') openAddMoney(need)
          else if (way) sheetStack.open(QUICK_TIPS_SHEET, {})
        }}
        state={showDisabledTip ? { phase: 'idle' } : shownState}
        // After Keep reading: the usual button, which takes no press.
        taken={taken}
        disabled={showDisabledTip || (newTipsOff && state.phase === 'found')}
        amount={tip.amount ? short(tip.amount) : null}
        // A first tip's bar has none, to its end.
        amounts={cold === 'on' ? [] : amounts}
        // Before the layer has loaded they show, and take no press.
        choosing={live !== null}
        onAmountChange={tip.setAmount}
        onTip={press}
        // Until the bar is mounted, a press before the page scripts is held
        // by the shell for the amount the first paint states.
        earlyPress={earlyCents}
        // After a tip that could not be confirmed here: Balance lists it if
        // it went through. No second tip is offered beside one not known.
        onShowBalance={() => sheetStack.open('pocket')}
        onAddMoney={() => openAddMoney(need)}
        recipient={article.writer.name}
        recipientFirstName={article.writer.firstName}
        target={passage ? 'passage' : 'article'}
        // A pause names no amount: no tip is for sale while it lasts.
        unavailable={
          !showDisabledTip ? words : stopped ? null : 'Tipping is paused'
        }
      />
    )
  }
  // Always both, in every state, and the session marker on <html> shows
  // one (shell/shell.css): the signed-out link, or the signed-in control.
  // Neither is replaced when the session answers, so a press that went
  // down before it answered still clicks. Before it answers the shell's
  // pre-paint marker chose; with no script it is the link.
  const control = (
    <div className="qt-read__switch" data-session-switch="">
      <div className="qt-read__when" data-when="signed-out">
        {notTippable ? notTippableLine : (newcomerOpening ?? signInLink)}
      </div>
      <div className="qt-read__when" data-when="held">
        {held}
      </div>
    </div>
  )

  // The press taken before the controller was ready, handed over once it
  // is: through the same path as a press now, if the bar would send one,
  // and only for the amount and the line the button stated at the press.
  const sendable =
    !newTipsOff &&
    !signedOut &&
    !notTippable &&
    !closed &&
    tip.unavailable === null &&
    tip.blocked === null &&
    tip.amount !== null &&
    state.phase === 'idle'
  useEffect(() => {
    if (!live || !tip.ready || !aligned) return
    // This device is not set up: the press was the device button's, so it
    // gets that button's one end (a wait for the key check, the choices, or
    // the set-up), never a silent drop.
    if (tip.unavailable === 'device' && !newTipsOff && !signedOut && !closed) {
      // The account's kind not known yet: the press keeps waiting (up to
      // the early-press limit), never the set-up of another kind.
      if (deviceWay === '') return
      const recorded = early.take(pairNow())
      if (!recorded) return
      // Sent, if at all, only for the amount and the line it stated.
      deviceEnd(recorded)
      return
    }
    // Not sendable yet (an answer still settling, or no balance, signed
    // out, paused): the press keeps waiting, never taken in silence. If it
    // stays so past the early-press limit, it is dropped and the bar says
    // nothing was sent, or shows why.
    if (!sendable) return
    // Only in the session the press was made in (the token is read again).
    const recorded = early.take(pairNow())
    if (!recorded) return
    // Another amount or another line by now: nothing is sent, and the bar
    // says so with the amount it states now.
    if (
      tip.amount?.cents !== recorded.cents ||
      !sameLine(recorded.line, passage)
    ) {
      early.miss()
      return
    }
    setHandedOver(true)
    send(recorded.line)
    waited.current = true
    // Once per readiness; `send` reads the current controller.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, tip.ready, aligned, sendable])
  // Another user or session in this browser while a press waits: dropped
  // (`session`, read above).
  useEffect(() => {
    // The store's session now, not this render's (a render can carry a
    // value from before the press: the server's snapshot while hydrating,
    // or a draw made before the press first read the token), against the
    // session the waiting press itself was made in.
    const now = paymentsStore.get().session
    // Stops and a pause met at a press were another reader's.
    tipStops.follow(now)
    setPauseMet(false)
    const waiting = early.waitingPair()
    if (waiting !== undefined && waiting !== now) early.drop(true)
    // A press waiting on the key check was another reader's: it opens
    // nothing for this one.
    if (waitSession.current !== undefined && waitSession.current !== now)
      setWaitingKey(false)
    // `drop` is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session])
  // A press the shell held before the page scripts ran (shell/earlyTip.ts):
  // taken once, on mount, through the early-press path, so every guard of
  // a press applies, with its limit counted from the real press. From here
  // the button is the bar's own (`wired`). A press on the first paint is
  // an article tip: it is recorded with no line, so a line chosen by the
  // hand-over (a restored selection) ends it in words, never a line tip.
  useEffect(() => {
    // On every mount, whatever the bar shows: the shell's hold is taken,
    // and the first paint's button stops carrying the amount.
    const held = takeEarlyTip()
    setWired(true)
    if (!held) return
    const now = Date.now()
    // Only a press on this article's page, made in this document (not
    // before it began, not in the future): anything else is not this
    // press, and is let go without a word.
    if (
      held.path !== window.location.pathname ||
      held.path !== article.href ||
      held.at > now ||
      held.at < performance.timeOrigin
    )
      return
    // Made here, but long ago (a reader back on the page after a while):
    // no words about a press they no longer think of.
    if (now - held.at > EARLY_PRESS_WORDS_MS) return
    // Made here, but past the early-press limit: nothing is sent, and the
    // bar says so.
    if (now - held.at > EARLY_PRESS_LIMIT_MS) {
      early.miss()
      return
    }
    // The session as it is now, at the take.
    const pair = pairNow()
    if (early.record(null, held.cents, pair, held.at))
      pressed.current = { passage: null, at: held.at }
    // Once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The money layer did not load: a taken press is dropped.
  useEffect(() => {
    if (liveFailed) early.drop()
    // `drop` is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveFailed])

  const controlBox = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const box = controlBox.current
    return box ? watchFocusSlot(box) : undefined
  }, [])
  // A press that was not sent is said once, in a region mounted empty,
  // when a button can take the next tap: while a line stands in its place
  // (`deviceWay`), it waits for the button.
  const lineHere = FIRST_TIP && typeof deviceWay == 'string'
  useEffect(
    () => {
      // A miss while a line stands is said once the button shows, and only
      // if the pair signed in when the line came is still: another
      // reader's "not sent" is not theirs.
      let other = false
      if (FIRST_TIP) {
        if (lineHere) return void (lineFor.current ??= pairNow())
        other = lineFor.current !== undefined && lineFor.current !== pairNow()
        lineFor.current = undefined
        if (other) early.clearMissed()
      }
      setSaid(early.missed && !other ? MISSED_SAID : '')
    },
    // A build without the first-tip path has no such line.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    FIRST_TIP ? [early.missed, lineHere] : [early.missed]
  )
  // The price pause met at a press: that press's refusal gives way to the
  // pause's own words (nothing sent, not charged), said once.
  const pauseWords = live?.pause
  useEffect(() => {
    if (!priceRefused) return
    // A handed first tip refused at its press's price: its own end says
    // so ("not sent, not charged"), with no retry at another price; this
    // reader is not paused, and the next press is an ordinary one.
    if (FIRST_TIP && newcomer?.held) {
      latestTip.current.reset()
      return
    }
    if (!pausedAtPress) return
    setPauseMet(true)
    if (pauseWords) setSaid(pauseWords.atPress)
    latestTip.current.reset()
  }, [priceRefused, pausedAtPress, pauseWords])
  // The pause is said once when it begins here; nothing when it ends: the
  // button simply comes back, and words met at a press go with it.
  const wasPaused = useRef(paused)
  useEffect(() => {
    const before = wasPaused.current
    wasPaused.current = paused
    if (paused && !before && pauseWords) setSaid(pauseWords.before)
    if (!paused && before) {
      setPauseMet(false)
      setSaid((message) =>
        message === pauseWords?.before || message === pauseWords?.atPress
          ? ''
          : message
      )
    }
  }, [paused, pauseWords])
  // An accepted tip is said once: by its receipt's title, which takes focus,
  // or, when the reader is elsewhere or the receipt's code has not come, in
  // the same region: "Sent $1. You tipped Tomás."
  // Which tip's receipt is on screen: it has said it, or asked `say` to.
  const onScreen = useRef<string | null>(null)
  const sayNow = () => {
    if (receipt)
      setSaid(live?.sent?.(receipt.amount, article.writer.firstName) ?? '')
  }
  useEffect(() => {
    const late = setTimeout(() => {
      if (receiptFor && onScreen.current !== receiptFor) sayNow()
    }, SAY_AFTER_MS)
    return () => {
      clearTimeout(late)
      // Its words go with it, so the next accepted tip (the same words, the
      // same amount) changes the region again and is said. A press here
      // that was not sent is still not sent: its words return.
      setSaid((now) =>
        now.startsWith('Sent ') ? (early.missed ? MISSED_SAID : '') : now
      )
    }
    // Once per accepted tip.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receiptFor])

  // A first tip under way: no balance figure until its tip is accepted
  // (the practice money arrives before the tip does).
  const showsMoney =
    !signedOut &&
    reading.auth === 'signed-in' &&
    reading.status === 'ready' &&
    !newcomerHeld
  // While a tip is not known (being checked, or sending past a few
  // seconds), Balance is one tap away.
  // Why tipping is off here for now, in the first row: a refusal no retry
  // can change (after Keep reading), or the price pause.
  const pauseSaid = signedOut
    ? null
    : stopped && (showDisabledTip || state.phase === 'found')
      ? null
      : pauseMet
        ? (pauseWords?.atPress ?? null)
        : paused && (showDisabledTip || state.phase === 'found')
          ? (pauseWords?.before ?? null)
          : null
  const offSaid = signedOut
    ? null
    : stopped && (showDisabledTip || state.phase === 'found')
      ? TIP_FINAL_REFUSAL_SHORT
      : // While the pause holds, the bar's balance figure is drawn at the
        // last price this device accepted: said in Balance's words.
        pauseSaid && paused && showsMoney && pauseWords
        ? `${pauseSaid} ${pauseWords.figure}`
        : pauseSaid
  // The off row describes the tip button while it shows: the button keeps
  // its words and takes no press. A stop's sentence is said once when it
  // comes (the pause's words are said by the effects above).
  const offId = useId()
  useEffect(() => {
    const button = controlBox.current?.querySelector<HTMLButtonElement>(
      'button.qt-tip__button'
    )
    if (!button) return
    if (offSaid) button.setAttribute('aria-describedby', offId)
    else button.removeAttribute('aria-describedby')
  })
  const stopShown = offSaid === TIP_FINAL_REFUSAL_SHORT
  useEffect(() => {
    if (stopShown) setSaid(TIP_FINAL_REFUSAL_SHORT)
    else
      setSaid((message) => (message === TIP_FINAL_REFUSAL_SHORT ? '' : message))
  }, [stopShown])
  const balanceOffered =
    (checking || state.phase === 'checking' || sendingLong) && !signedOut
  const inBalance = (
    <button
      type="button"
      className="qt-read__note-act"
      onClick={() => sheetStack.open('pocket')}
    >
      In Balance
    </button>
  )
  // This reader's other tips on this article with no outcome yet (the
  // money layer's own list, one entry per tip with every id it has had),
  // less the tip the bar shows now.
  const pending = useSyncExternalStore(
    paymentsStore.subscribe,
    () => paymentsStore.get().pending[article.id] ?? NO_PENDING,
    () => NO_PENDING
  )
  const phaseRequest = 'requestId' in state ? (state.requestId ?? null) : null
  if (phaseRequest !== null) lastRequest.current = phaseRequest
  const ownRequest =
    phaseRequest ??
    (state.phase === 'failed' || state.phase === 'unconfirmed'
      ? lastRequest.current
      : null)
  const earlierNow = signedOut
    ? 0
    : pending.filter((ids) => ownRequest === null || !ids.includes(ownRequest))
        .length
  // Away from the article the bar draws no testnet line of its own: with
  // no note given, the note is the testnet line, so amounts never show
  // without it.
  const dockNote = note ?? (away ? TESTNET_SENTENCE : null)
  const guardSelection = (
    event: SelectionActivation & {
      preventDefault(): void
      stopPropagation(): void
    }
  ) => {
    if (holdsTarget || selectionMatches?.(passage, event) !== false) return
    event.preventDefault()
    event.stopPropagation()
  }
  // A newcomer's bar keeps to its one button: their Keep and Share are at
  // the end of the page's header.
  const headerActs =
    cold === 'on' && wired ? document.getElementById(READ_ACTS_ID) : null
  const acts = (
    <div className="qt-read__acts">
      <KeepButton
        kept={kept}
        pending={keepPending}
        onChange={(next) => {
          if (!signedOut) return onKeepChange(next)
          // Signed out: sign in first, carrying the line; nothing is
          // kept by signing in alone.
          signInWith('keep', signInHref(returnTo))
        }}
      />
      {lineAction}
    </div>
  )
  const available = reading.available
  // The balance left, on a receipt: not while the pause draws it at an
  // older price, and not for a tip the wallet paid.
  const left =
    showsMoney && available && !paused && receipt?.payer === 'balance'
      ? available.display
      : null
  // A tip is listed a moment before the bar shows it as its own: the list
  // counts once it has stood, so a press never draws it for one frame. An
  // empty list (another reader's, say) clears it at once.
  const listed = earlierNow > 0
  const [stood, setStood] = useState(false)
  useEffect(() => {
    if (!listed) return setStood(false)
    const timer = setTimeout(setStood, 400, true)
    return () => clearTimeout(timer)
  }, [listed])
  const earlier = stood ? earlierNow : 0

  return (
    // The shell's dock: it reports its height, so toasts sit above the
    // bar and never cover a control the reader needs next.
    <Dock className="qt-read__dock" data-cold={cold}>
      {arrivalArmed ? (
        <LiveArrivalSlot
          article={article}
          armed={arrivalArmed}
          own={tip.unavailable === 'own-article'}
          onDone={onArrivalDone}
        />
      ) : null}
      {/* The hand-off draws nothing; the unsent note shows here. */}
      {FIRST_TIP
        ? newcomer?.handoff(
            article,
            passage,
            state.phase,
            checking,
            !signedOut && !!live && tip.ready,
            tip,
            sendable,
            send,
            () => setHandedOver(true),
            setSaid,
            receipt !== null,
            newTipsOff,
            priceRefused
          )
        : null}
      {offSaid ? (
        // Why tipping is off here for now (a stop, or the price pause): its
        // own row above the first row, with a line chosen or not, so the
        // dock changes height only when tipping goes off or comes back.
        <p id={offId} className="qt-read__off" data-row="stopped">
          {offSaid}
        </p>
      ) : null}
      {receipt ? (
        <Receipt.Part
          receipt={receipt}
          folded={folded}
          onFold={(away) => {
            setFolded(away)
            letGo()
          }}
          onShown={() => {
            onScreen.current = receipt.requestId
            covering.current = setTimeout(letGo, COVERED_MS)
            onReceipt(receipt.line)
          }}
          say={sayNow}
          left={left}
          onSave={signedOut ? saveAccount : null}
        />
      ) : null}
      {/* The bar's note: what there is to tip with, then the testnet fact,
          and the chosen line's actions. One height whatever it holds, so
          nothing that comes into it moves the bar. */}
      <div className="qt-read__top">
        <div className="qt-read__note">
          {cold ? (
            <p className="qt-read__who" data-said={notMade ? '' : undefined}>
              {notMade ?? (
                <>
                  <bdi>{article.writer.name}</bdi> wrote this{' '}
                  {passage ? 'line' : 'article'}.
                </>
              )}
            </p>
          ) : null}
          {signedOut ? null : (
            // The signed-in reader's line: the balance, or what is not known
            // yet of a tip, with Balance one tap away.
            <div
              className="qt-read__note-line"
              data-row={
                earlier > 0 ? 'earlier' : balanceOffered ? 'in-balance' : null
              }
            >
              {earlier > 0 || balanceOffered ? (
                <>
                  {earlier > 0 ? <span>{live?.earlier?.(earlier)}</span> : null}
                  {inBalance}
                </>
              ) : showsMoney ? (
                <BalanceCaption available={available} />
              ) : null}
            </div>
          )}
          {/* For every reader who can tip here, signed in or not: in the
              server HTML (so with no script too), on every visit. On the
              reader's own article too, where the balance still shows. Once
              tips prove off it keeps its room unseen. Away from the article
              (the writer page) the dock's own note carries it. */}
          {(article.tippable !== false || walletTip) && !away ? (
            <p
              className="qt-testnet qt-read__testnet-first"
              {...(notTippable && !walletTip
                ? { 'data-unseen': '', 'aria-hidden': true }
                : {})}
            >
              {TESTNET_SENTENCE}
            </p>
          ) : null}
        </div>
        {lineRow ? (headerActs ? createPortal(acts, headerActs) : acts) : null}
      </div>
      {/* data-live: the money layer has reported (tests read it). */}
      <div
        className="qt-read__dock-row"
        // One tip at a time: the wallet has this one.
        inert={!!walletHeld || accepted?.payer === 'wallet'}
        data-live={live ? '' : undefined}
        // The key check's answer, for tests: checking, yes, no or unknown.
        data-key-hold={live?.keyHold}
      >
        <div
          ref={controlBox}
          onPointerDownCapture={(event) => {
            guardSelection(event)
            if (!event.defaultPrevented) ink(event)
          }}
          onClickCapture={guardSelection}
          className="qt-read__control"
          data-taken={taken || undefined}
          // One place whose button a state change replaces ("Add money to
          // tip" becomes "Tip this line"): focus follows into it.
          data-focus-slot=""
        >
          {control}
        </div>
      </div>
      {cold ? (
        <>
          {fine}
          <a
            className="qt-read__cold-act"
            href={signInHref(returnTo)}
            // Away while a press is under way; its room stays.
            data-away={locks || undefined}
            onClick={toAccount}
          >
            I have an account
          </a>
        </>
      ) : null}
      {walletTip && WalletTipSlot ? (
        // Not known yet who is here: its row alone.
        <div
          className="qt-read__wallet"
          onPointerDownCapture={(event) => {
            guardSelection(event)
            if (!event.defaultPrevented) ink(event)
          }}
          onClickCapture={guardSelection}
        >
          {cold === 'auto' ? null : (
            <WalletTipSlot
              article={article}
              passage={passage}
              off={locks && !walletHeld}
              quiet={!!cold}
              sent={accepted?.payer === 'wallet' ? accepted.amount : null}
              // A newcomer with no wallet: the same first tip as the bar's
              // own press, offered in the wallet sheet's help.
              withoutWallet={
                cold && signedOut && coldAmount
                  ? {
                      amountDisplay: short(coldAmount).display,
                      start: () => signInWith('tip', signInHref(returnTo)),
                    }
                  : null
              }
              onHold={onWalletHold}
              onSent={onWalletSent}
            />
          )}
        </div>
      ) : null}
      {dockNote ? <p className="qt-read__dock-note">{dockNote}</p> : null}
      <p className="qt-visually-hidden qt-read__said" role="status">
        {said}
      </p>
    </Dock>
  )
}
