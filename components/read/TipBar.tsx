'use client'

import { lazyPart } from '@/system/lazyPart'
import { useRouter } from 'next/navigation'
import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { LineActsPart } from './lineActsPart'
import { TipButtonFace } from '@/system/components/TipButtonFace'
import { TipControl } from '@/system/components/TipControl'
import {
  SELF_CLOSE_HOLD_MS,
  isPointerClick,
  pressedAt,
} from '@/system/pressGuard'
import { Dock } from '@/shell/Dock'
import { sheetStack } from '@/shell/sheetStack'
import { openSignIn } from '@/shell/openSignIn'
import { signInAddress } from '@/shell/signInAddress'
import { SESSION_ATTR } from '@/shell/prePaint'
import { useBalanceReading, type BalanceReading } from '@/shell/balance'
import type { FirstTipBar, UseFirstTipBar } from './firstTipKit'
import {
  EARLY_PRESS_LIMIT_MS,
  tipsStood,
  type EarlyPress,
  useEarlyPress,
} from '@/hooks/read/useEarlyPress'
import { takeEarlyDown, takeEarlyTip } from '@/shell/earlyTip'
import { cameWithPage, showingArticle } from './pageShown'
// The store only (a first load may hold it): the session a press is made in.
import { labelAmount, pressHoldAfter, quickPicks } from '@/system/money/tip'
import { paymentsStore } from '@/lib/payments/store'
import { VisiblePair } from '@/lib/auth/privateView'
// The target key alone (no runtime): which target a controller sends for.
import { targetsShown } from './targetsShown'
// Types only: the money layer's code is in `LiveTip`, loaded after the page.
import type { Money, TipController, TipPhase } from '@/hooks/read/payments'
import type { PressFacts } from '@/lib/payments/types'
import type { LineKeep } from './LineActs'
import type { SentReceipt } from './receipt'
import { loadReceipt } from './receiptLoader'
import { tipStops } from './tipStops'
import { READ_CHOSEN_ID, READ_FINE_ID, READ_WHO_ID } from './readIds'
import type { SelectionActivation } from '@/hooks/read/usePassageSelection'
import type { ChosenLine } from './LineEngine'
import type { BandHold } from './bandHold'
import type { WalletHold } from './WalletTipAction'
import type { LiveTipValue } from './LiveTip'
import type { IslandArticle } from './readModel'
import type { TipFirstPaint } from './tipFirstPaint'
import { TESTNET_SENTENCE } from './testnet'
import { WhoWrote } from './WhoWrote'
import { ByWriter } from './ByWriter'

/** The arrival after a first publish: loaded only when it is armed. */
const LiveArrivalSlot = lazyPart(() =>
  import('./LiveArrivalSlot').then((module) => module.LiveArrivalSlot)
).Part
/** The sent state: it rises from the bar (`DockReceipt`). Loaded once a line
 * is chosen or the tip is on its way, never with the page. */
const Receipt = lazyPart(loadReceipt)
/** The balance in the note, with its figure: only a signed-in reader with a
 * balance draws it, so it loads once the reader is signed in, never with
 * the page. Until it is here the note keeps its height, empty. */
const BalanceCaption = lazyPart(() =>
  import('./BalanceCaption').then((module) => module.BalanceCaption)
)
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
  /** The island's Keep state, for the chosen line's Keep (`LineActs`). */
  keep: LineKeep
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
  /** The page opens on a line of its own (a shared line): a newcomer's bar
   * is open from the first paint, not at rest. */
  startOpen?: boolean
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

/** A press held before the page scripts and older than this is let go
 * without words: "Nothing sent" is for a press the reader just made. */
export const EARLY_PRESS_WORDS_MS = 10_000

/** No pending tips (a stable empty list for the store read). */
const NO_PENDING: readonly (readonly string[])[] = []

/** What the status region says for a press that was not sent; and for one
 * that a tip of this reader with no result yet stopped. */
const MISSED_SAID = 'Nothing was sent. Tap to tip again.'
const EARLIER_SAID =
  'No new tip was sent. An earlier tip may have gone through. Tap to tip again.'
const saidFor = (missed: TipController['missed']) =>
  missed === 'wallet'
    ? 'Your linked wallet changed. This press sent nothing.'
    : missed === 'earlier'
      ? EARLIER_SAID
      : missed
        ? MISSED_SAID
        : ''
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

/** How far a reader scrolls on before a bar they opened rests again. */
export const REST_AFTER_PX = 96

/** How long an accepted tip waits for the receipt to say it first. */
const SAY_AFTER_MS = 600

/** A tip still sending after this long offers Balance, one tap away. */
export const SENDING_LONG_MS = 4000

/** A tip whose outcome is not known yet (the system's words for it). */
const CHECKING_WORDS = 'Checking this tip'

/** The signer's stop for a press whose price moved out of bounds: the
 * price pause, met only at the press. */
const PRICE_STOP = 'STOPPED_price_out_of_bounds'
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
/** And after a press that an earlier tip stopped: that one may have gone
 * through, so the button does not say that nothing was sent. */
const EARLIER_WORDS = 'No new tip. Tap to tip'
const wordsFor = (missed: TipController['missed']) =>
  missed === 'wallet'
    ? 'Wallet changed. Tip'
    : missed === 'earlier'
      ? EARLIER_WORDS
      : MISSED_WORDS

/**
 * The controller the bar draws before the money layer has loaded: the
 * server's amount, nothing to choose and nothing sent. A press is recorded
 * and handed to the real controller once it is ready (`useEarlyPress`).
 * `missed`, as in the layer: a press recorded early and dropped, so nothing
 * was sent (the early press's own record).
 */
function firstPaintTip(
  firstPaint: TipFirstPaint,
  missed: TipController['missed']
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

/** What the bar reads of the balance while the page asks again about the
 * session it was drawn for: the reader's rows, and no figure. */
const ASKING_AGAIN: BalanceReading = {
  auth: 'signed-in',
  available: null,
  status: 'loading',
}

const IDLE: TipPhase = { phase: 'idle' }
/** A tip with no result yet, or just sent: its button takes no press. */
const onItsWay = ({ phase }: TipPhase) =>
  phase === 'sending' || phase === 'checking' || phase === 'sent'

/** A button with no amount yet: the public terms were not read in time. */
const NO_AMOUNT: Money = { cents: 0, display: '' }

/** The shell's mark that this browser holds a session token. It is set
 * before hydration and stands while auth is still loading, so a render
 * reads it and nothing subscribes. */
const sessionHeld = () =>
  document.documentElement.getAttribute(SESSION_ATTR) === 'held'
const noStore = () => () => {}

/** A line's place in the text. */
type Place = Pick<ChosenLine, 'startOffset' | 'endOffset' | 'text'> | null

/** A press on the device's button as it was at the tap: the amount and the
 * line its button stated, with what stood at both of its ends, and when and
 * where it was made. */
type Stated = {
  kept: EarlyPress<Place>
  /** When it was made, on the page's clock; null: not known. */
  made: number | null
  /** The load of the page it was made on (`LiveTipValue.load`). */
  load: string | undefined
} & PressFacts

/** Whether a press came with the page (pageShown.ts), by the time it was
 * made; one with no time counts as such. */
const withPage = (made: number | null) => made === null || cameWithPage(made)

/** Whether two lines (or none) are the same line of the text. */
function sameLine(a: Place, b: Place) {
  if (!a || !b) return a === b
  return (
    a.text === b.text &&
    a.startOffset === b.startOffset &&
    a.endOffset === b.endOffset
  )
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
  keep,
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
  away = false,
  newcomerKit,
  closed = false,
  startOpen = false,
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
  // What a balance that cannot pay here offers: the layer's own, with it.
  const ways = live?.ways
  // Before the layer loads the one amount is the server's, in short form.
  const short =
    live?.short ?? ((amount: Money) => firstPaint.offer?.short ?? amount)
  // While the page asks who is here the layer's controller has nothing to
  // say (lib/payments/runtime.ts, `shellController`): it is not ready, and
  // has no reason and no amounts. That is so on every load of a signed-in
  // reader, and when a session is checked a second time. The amounts and
  // the amount on the button are then the ones the bar showed last, in
  // their places, and take no press: a tap meant for an amount must not
  // find the button there. The first paint's are anybody's; the layer's
  // only stay for the session they were shown in.
  const asking =
    live !== null &&
    tip === live.tip &&
    !tip.ready &&
    tip.unavailable === null &&
    tip.amounts.length === 0
  const layerAmounts = live
    ? tip.amounts.map(live.short)
    : (firstPaint.picks ?? [])
  // The session pair now (a refresh keeps it): a press that waits is
  // dropped when it changes (below), and a receipt shown for another goes.
  const session = useSyncExternalStore(
    paymentsStore.subscribe,
    () => paymentsStore.get().session,
    () => null
  )
  // The pair this bar may keep something for: the one the page shows and
  // the store holds. The page hears of another token a render before the
  // store does, so while the two differ it is nobody's.
  const shownPair = useContext(VisiblePair)
  const pairHere =
    shownPair === undefined || shownPair === session ? session : null
  // Both are written when the bar is drawn (the layout effect below), not
  // in a render: a render that is thrown away showed nobody anything.
  const shownLast = useRef<{
    pair: string | undefined
    amounts: Money[]
    amount: Money | null
    state: TipPhase
  } | null>(null)
  // The layer's amounts are one session's; with no session there is none to
  // keep them for, so they are not kept.
  const shownNow =
    asking || (live && pairHere === null)
      ? null
      : {
          pair: live ? (pairHere ?? undefined) : undefined,
          amounts: layerAmounts,
          amount: tip.amount,
          state: tip.state,
        }
  const keptAmounts =
    asking &&
    shownLast.current &&
    (shownLast.current.pair === undefined ||
      shownLast.current.pair === pairHere)
      ? shownLast.current
      : null
  const amounts = keptAmounts ? keptAmounts.amounts : layerAmounts
  /** The amount the button states. */
  const stating = keptAmounts?.amount ?? tip.amount
  // A tip of this bar that was on its way, or just sent, when the page began
  // to ask: the layer has nothing to say of it until the answer, so the bar
  // keeps that tip's own words in the button, which takes no press. A press
  // made while a tip has no result is never a tip, kept or not.
  const keptState = keptAmounts?.state
  const layerState = keptState && onItsWay(keptState) ? keptState : tip.state
  // The request of a sent tip the bar has let go (`letGo`): its "Sent" is
  // over, also where the layer could not be told (it had nothing to say),
  // or says it again when it is back.
  const [letGone, setLetGone] = useState<string | null>(null)
  const state: TipPhase =
    layerState.phase === 'sent' && layerState.requestId === letGone
      ? IDLE
      : layerState
  useEffect(() => {
    if (tip.state.phase === 'sent' && tip.state.requestId === letGone)
      tip.reset()
    // The controller's own calls are read when it runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tip.state, letGone])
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
  const newTipsOff = stopped || paused || pauseMet
  // No tip of this bar is on its way, and none ended in a way that is not
  // known, or was found: a refusal, too, sent nothing.
  const still =
    state.phase === 'idle' ||
    state.phase === 'needs-funds' ||
    state.phase === 'offline' ||
    (state.phase === 'failed' && !checking)
  // Its tip has no outcome yet, or was just sent: the control keeps the
  // tip's own words to its end. What stops the next tip (tipping paused, no
  // money left for it, a limit reached, this phone's key) is said after it.
  const underWay = !still && state.phase !== 'found'
  // The amounts stay as they were at the press too: a tip on its way counts
  // as spent, and the bar must not move under the finger.
  const atPress = useRef(amounts)
  if (!underWay) atPress.current = amounts
  const showDisabledTip = newTipsOff && still && !finalShown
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
  const readingNow = useBalanceReading()
  // A second check of the session this bar was drawn for: the bar keeps a
  // signed-in reader's rows in their places until the answer, with no
  // figure in them: who is here is not known while the page asks. Another
  // session, or none, by the token: nothing is kept.
  const drawnFor = useRef<string | null>(null)
  const drawnNow =
    readingNow.auth === 'signed-in'
      ? pairHere
      : readingNow.auth === 'signed-out'
        ? null
        : drawnFor.current
  const reading =
    readingNow.auth === 'loading' && drawnNow !== null && drawnNow === pairHere
      ? ASKING_AGAIN
      : readingNow
  useLayoutEffect(() => {
    if (shownNow) shownLast.current = shownNow
    drawnFor.current = drawnNow
  })
  const auth = reading.auth
  // Signed in: the balance caption loads now, before the reading arrives,
  // so it is normally here with the first amount.
  useEffect(() => {
    if (auth === 'signed-in') BalanceCaption.preload()
  }, [auth])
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
  // The account's tips are stopped, by a passkey of it that is being removed
  // or changed outside Quilltip: a line stands in the button's place, with
  // where the reason is. A tip on its way, or an earlier one with no outcome
  // yet, keeps its own words to its end.
  const stopLine =
    tip.unavailable === 'passkey-change' &&
    still &&
    !handedOver &&
    !live?.heldChoice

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
    early.clearMissed()
    setWaitingKey(true)
  }
  // A check that never answers does not hold the press: past the limit
  // the press goes on as not known (the set-up).
  const [keyWaitOver, setKeyWaitOver] = useState(false)
  useEffect(() => {
    if (!waitingKey) return setKeyWaitOver(false)
    const over = () => setKeyWaitOver(true)
    const stop = setTimeout(over, KEY_WAIT_MS)
    // The page put away ends it too, and Back does not take it up again.
    window.addEventListener('pagehide', over)
    return () => {
      clearTimeout(stop)
      window.removeEventListener('pagehide', over)
    }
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
  // A signed-out reader's tip is the default amount: $1. The server's stands
  // until the money layer's engine has said what it is, or that there is none.
  const coldAmount =
    offer?.amount ||
    (tip.ready && tip.unavailable !== 'absent'
      ? null
      : firstPaint.offer?.amount) ||
    null
  /** That amount as the button states it; none, and it states none. */
  const shownCold = coldAmount && short(coldAmount)
  // Until when a tap was not made on that amount: it came, or changed, by
  // itself, or the page itself just came (`signInWith`). The sheet states it
  // then, before a passkey is asked for.
  const coldCents = coldAmount?.cents
  const coldStood = useRef(coldCents)
  const coldFrom = useRef(0)
  useLayoutEffect(() => {
    if (coldStood.current !== coldCents)
      coldFrom.current = performance.now() + SELF_CLOSE_HOLD_MS
    coldStood.current = coldCents
  }, [coldCents])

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

  /** `told`: the bar has shown a state of its tip since. */
  const pressed = useRef<{
    passage: ChosenLine | null
    at: number
    told?: true
  } | null>(null)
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
  const send = (
    line: ChosenLine | null,
    options: Parameters<TipController['tip']>[0]
  ) => {
    if (newTipsOff) return
    pressed.current = { passage: line, at: Date.now() }
    lastRequest.current = null
    waited.current = false
    // A new tip: the last one's receipt is over.
    setReceipt(null)
    setAccepted(null)
    Receipt.preload()
    void tip.tip(options)
  }
  // When the click now being handled was made, on the page's clock (the
  // bar's capture, below): a busy page can get to a click late.
  const madeAt = useRef<number | null>(null)
  // When a kept press was made, on the page's clock.
  const keptMadeAt = useRef<number | null>(null)
  // When a kept press began, on the page's clock, and the reader's tip
  // number as the page knew it then.
  const keptDown = useRef<{ steady: number | null; seen: string | null }>({
    steady: null,
    seen: null,
  })
  /** The kept press, which began at `at` on the wall clock, as it is sent. */
  const keptFacts = (at: number): PressFacts => ({
    at,
    steady: keptDown.current.steady,
    seenRevision: keptDown.current.seen,
    waited: true,
  })
  // When the finger or the key of the click now being handled went down, on
  // the page's clock: a press is as old as its beginning.
  const downAt = useRef<number | null>(null)
  // The reader's tip number as this page knew it at a moment on its clock;
  // null when it was not read then (`LiveTipValue.revision`). Asked by the
  // time a press was made (`pressedAt`), never by now: a busy page can get
  // to a finger after a new number came, and that number was not under
  // the finger.
  const seenAt = (at: number) => live?.revision?.(at) ?? null
  // The number for the click now being handled: of its beginning, or of
  // the click itself where the bar saw none.
  const clickSeen = useRef<string | null>(null)
  // A finger's or a key's beginning: when, on both clocks (the page's can
  // stand still while the computer sleeps, the wall clock can be set
  // back), on what, and what the reader could not know of yet as it went
  // down: the tips with no answer (`tipsStood`), the session, and the
  // reader's tip number (`seen`). A press is sent with the number of its
  // beginning, never with a later one.
  type Began = {
    at: number
    wall: number
    on: EventTarget
    stood: string | null
    pair: string | null
    seen: string | null
  }
  const begins = (event: React.SyntheticEvent): Began => {
    const at = pressedAt(event)
    return {
      at,
      wall: Date.now() - (performance.now() - at),
      on: event.target,
      stood: tipsStood(),
      pair: pairNow(),
      seen: seenAt(at),
    }
  }
  const pointerDown = useRef<Began | null>(null)
  const keyDown = useRef<Began | null>(null)
  // The beginning of the click now being handled, where the bar saw one.
  const began = useRef<Began | null>(null)
  // Until when the bar showed a tip of its own (on its way, or sent; no
  // end while it stands), and when the last press that waited or was
  // stopped went down. A press that is not sent while the bar shows a tip
  // has that tip's end as its answer: "Nothing sent" beside "Sent" would
  // read as if the tip had failed, and would ask for a second one.
  const tipSeen = useRef(0)
  const lastPress = useRef<number | null>(null)
  const seenSince = (at: number) => tipSeen.current >= at
  // Which words a dropped press gets: whether a tip of its reader had no
  // result at either of its ends. The payments code's answer; before that
  // code is here, whether either text names the reader of either end (each
  // entry is stored with its `"userId"`, a first tip with its `"user"`), or
  // names anybody while a reader is not known. And a first tip that stands in
  // the button's place. That match can be too careful, never too bold, and it
  // decides words only: whether a press may tip is the payments code's
  // alone. Not where the browser refused a read: then nobody knows of an
  // earlier tip, and none leaves a browser that cannot keep it.
  early.earlier.current = (kept) => {
    const { pair, was = pair, stood, down } = kept
    if (stood === null || down === null) return false
    if (newcomerOpening) return true
    const names = (who: string | null) =>
      !who || (stood + down).includes(`:"${who.split('|')[0]}"`)
    const stopped = live?.mayTip
      ? !mayStill(kept)
      : !!(stood || down) && (names(pair) || names(was))
    if (stopped) newcomer?.look()
    if (
      stopped &&
      pair &&
      pair === was &&
      pair === pairNow() &&
      live?.changedWallet?.(kept.at, down, stood)
    )
      return 'wallet'
    return stopped
  }
  /** Whether a kept press may still become a tip, by what stood at both of
   * its ends (`LiveTipValue.mayTip`). */
  const mayStill = ({ at, stood, down }: EarlyPress<unknown>) =>
    live?.mayTip?.(at, down) !== false && live?.mayTip?.(at, stood) !== false
  // The article's edition, and the one a kept press was made on.
  const edition = article.version.contentVersion
  const keptEdition = useRef(edition)
  /** The click now being handled, taken once: its two ends, for a button
   * whose press is a tip, with the amount the button stated. */
  const ends = (cents: number) => {
    const now = Date.now()
    const made = madeAt.current ?? performance.now()
    madeAt.current = null
    const start = began.current
    began.current = null
    // How long ago the finger or the key went down for it: the larger of
    // what the two clocks say (`Began`), and that one moment on each.
    const page = performance.now()
    const age = Math.max(
      0,
      page - (downAt.current ?? made),
      now - (start?.wall ?? now)
    )
    const down = now - age
    const steady = page - age
    downAt.current = null
    // The tips with no answer at both ends of the press, each as it was
    // read: as the finger or the key went down, and now. One read for both
    // where the bar saw no beginning (an assistive press).
    const stood = tipsStood()
    const seen = clickSeen.current
    clickSeen.current = null
    const kept = {
      at: down,
      line: passage,
      cents,
      pair: pairNow(),
      stood,
      down: start ? start.stood : stood,
      was: start ? start.pair : undefined,
    }
    // Another reader, or another session, since it went down: the press
    // was made for the first one.
    const moved = !!start && start.pair !== kept.pair
    return { now, made, down, steady, seen, stood, kept, moved }
  }
  /** A press on the tip button, with the amount the button stated. */
  const press = (stated: { cents: number }) => {
    const { now, made, down, steady, seen, stood, kept, moved } = ends(
      stated.cents
    )
    lastPress.current = null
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
      // An earlier tip of this reader has no result yet, or got it after
      // this press began: the press is not kept (`LiveTipValue.mayTip`).
      lastPress.current = down
      if (moved || !mayStill(kept)) {
        // Said only where the bar has shown no tip since the press.
        if (!seenSince(down)) early.miss(kept)
        return
      }
      // With the time it was made: the hand-over judges it by that, on the
      // page's clock (`keptMadeAt`). The early-press limit has it by its
      // age, so that the two clocks are never added: the page's clock can
      // stand still while the computer sleeps, the wall clock does not.
      if (
        early.record(passage, stated.cents, kept.pair, down, stood, kept.down)
      ) {
        pressed.current = { passage, at: now }
        keptMadeAt.current = made
        keptEdition.current = edition
        keptDown.current = { steady, seen }
      }
      return
    }
    // One press sends from here. A press that came with the page
    // (pageShown.ts) is not a tip: nothing is sent or kept for later, and
    // the bar says so, as for any press it did not send.
    if (cameWithPage(made)) {
      early.miss()
      return
    }
    // A ready button's press is a tip of its own beside an earlier one
    // that still stands. One that ended while the button was held, in this
    // tab or in another, is not known to the reader yet: no tip
    // (`LiveTipValue.endedUnder`).
    if (moved || live.endedUnder?.(down, kept.down, stood)) {
      lastPress.current = down
      if (!seenSince(down)) early.miss(kept)
      return
    }
    early.clearMissed()
    send(passage, { at: down, steady, seenRevision: seen, waited: false })
  }

  // The line each request was sent for, kept from its first "sending", or
  // from the first state that this press has: a tip being checked can still
  // be accepted later, after the reader has chosen and pressed on another
  // line.
  const lineOf = useRef(new Map<string, ChosenLine | null>())
  useEffect(() => {
    if (state.phase === 'idle') return
    const press = pressed.current
    const id = 'requestId' in state ? state.requestId : undefined
    if (
      id &&
      !lineOf.current.has(id) &&
      (state.phase === 'sending' || (press && !press.told))
    )
      lineOf.current.set(id, press?.passage ?? null)
    if (press) press.told = true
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
    // One that this bar offered again and that went out in another tab
    // belongs to no press of this bar: it is the tip of the line that
    // stands here.
    const line = lineOf.current.has(state.requestId)
      ? (lineOf.current.get(state.requestId) ?? null)
      : aligned
        ? passage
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
  const sentShown = useRef(sentRequest)
  sentShown.current = sentRequest
  useEffect(() => {
    if (!sentRequest && !accepted) return
    const over = setTimeout(letGo, SENT_HOLD_MS)
    return () => clearTimeout(over)
  }, [sentRequest, accepted])
  const covering = useRef<ReturnType<typeof setTimeout>>(undefined)
  /** The receipt has covered the bar, or was put away, or did not come: the
   * bar is ready for another tip. */
  const letGo = () => {
    clearTimeout(covering.current)
    setAccepted(null)
    if (latestTip.current.state.phase === 'sent') latestTip.current.reset()
    else if (sentShown.current) setLetGone(sentShown.current)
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
     * through the key step, on the load of the page it was pressed on;
     * `unasked` answers if its code does not load. */
    here?: { amount: Money; load: Stated['load']; press: PressFacts },
    /** For a reader who has an account: sign-in, with this tip kept. */
    hasAccount = false,
    /** When the button was pressed (`pressedAt`). */
    at = Infinity
  ) => {
    // One that came with the page (pageShown.ts) was not made on the amount
    // and what the press agrees to: no passkey is asked for, nor for the
    // rest of its gesture.
    if (withPage(at)) coldFrom.current = at + SELF_CLOSE_HOLD_MS
    // What the press is for, as the sign-in contract's builders take it.
    const asked = {
      kind,
      madeAt: at,
      article,
      passage: linePassage,
      ceiling: here?.amount ?? coldAmount ?? firstPaint.offer?.amount ?? null,
      short,
      away,
      next: unasked ?? (() => router.push(href)),
      unasked: !!unasked,
    }
    const firstTip = FIRST_TIP && kind === 'tip' && !hasAccount && newcomer
    // A press that is ready goes straight to the system's passkey sheet,
    // with nothing awaited first.
    if (
      firstTip &&
      // Only with its amount and what it agrees to on screen, at the tap.
      shownCold &&
      at >= coldFrom.current &&
      // A press from a sheet over the bar does not have them in view.
      opener &&
      cold === 'on' &&
      firstTip.now(asked, passage, opener)
    )
      return
    // A first tip's press: drawn as pressed from the tap until its sheet
    // (or, if its code does not load, sign-in) answers.
    const release = firstTip ? firstTip.hold(opener) : () => {}
    // The reader at the press: the key step starts only for them.
    const pair = pairNow()
    void intents().then(
      ({ answerPress }) =>
        answerPress(
          asked,
          firstTip || null,
          passage,
          release,
          here ? { pair, load: here.load, press: here.press } : !!unasked
        ),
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
    if (!openSignIn(null, { mode })) router.push(signInAddress(returnTo))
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
    /** The press as it was at the tap, also one that waited since (for the
     * money layer or the key check). */
    {
      kept: { cents, line },
      made,
      load,
      at,
      steady,
      seenRevision,
      waited,
    }: Stated,
    opener: Element | null = null
  ) => {
    // A passkey account (`devicePress`), which no wallet sets up: practice
    // money that covers it, with no key here, sends it through this phone's
    // key step (no sheet); else its line shows in the button's place, and
    // the press does nothing more. If the step's code does not load,
    // nothing is sent, and the bar says so. A press that waited sends
    // only the amount and the line it stated, and one that came with the
    // page (pageShown.ts) sends nothing: no sheet and no passkey stands
    // between this press and the tip. The bar says so.
    const way = deviceWay
    if (
      way === '' ||
      (way === true &&
        (amount?.cents !== cents ||
          !sameLine(line, linePassage) ||
          withPage(made)))
    )
      early.miss()
    else if (way === true) {
      // A new press: an earlier one's "not sent" is not this one's.
      early.clearMissed()
      signInWith('tip', article.href, opener, () => early.miss(), {
        amount: amount!,
        load,
        press: { at, steady, seenRevision, waited },
      })
    } else if (typeof way != 'string')
      ways?.openQuickTips(amount, live?.setUp?.verb)
  }

  // After sign-in, once: the resumed tip's amount, within its ceiling.
  // Nothing is sent; the island chose the line.
  const ceilingSet = useRef(false)
  useEffect(() => {
    if (ceilingSet.current || resumeCeiling == null || !ways) return
    if (!tip.ready || signedOut || tip.amounts.length === 0) return
    ceilingSet.current = true
    const cents = ways.amountWithin(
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
  // A press waiting for its passkey's challenge: said there, with its way out.
  const firstRow = notMade ?? newcomer?.waiting
  // A newcomer's bar rests as one quiet row until the reader reaches for
  // it: a chosen line, or the row's own button. The first tip's button,
  // its amount and what it agrees to come only then, so the page opens on
  // the article. `landing`: the page opened on a line (a shared line), and
  // the bar stays open until that line has been here and gone.
  const [opened, setOpened] = useState<false | 'landing' | 'press'>(
    startOpen ? 'landing' : false
  )
  const restRow = useRef<HTMLDivElement>(null)
  const hadLine = useRef(false)
  useEffect(() => {
    if (passage) hadLine.current = true
    else if (hadLine.current) {
      hadLine.current = false
      setOpened(false)
    }
  }, [passage])
  // Where read.css lets the bar rest: not while a held session's account
  // is still being read (the shell's mark on <html>, set before hydration).
  const tokenHeld = useSyncExternalStore(noStore, sessionHeld, () => false)
  const resting =
    !!cold &&
    !passage &&
    !opened &&
    !locks &&
    !receipt &&
    !firstRow &&
    state.phase === 'idle'
  // Opened by its button with no line: it rests again once the reader
  // reads on, unless a press is under way or the keyboard is in the bar.
  const restable =
    !!cold && opened === 'press' && !passage && !locks && !receipt && !firstRow
  // Focus the bar held when it went to rest goes to the row's own link.
  const focusRest = useRef(false)
  useEffect(() => {
    if (!restable) return
    const from = window.scrollY
    const onScroll = () => {
      if (window.scrollY - from < REST_AFTER_PX) return
      const bar = restRow.current?.parentElement
      // A keyboard reader's focus in the bar keeps it; a press's focus (the
      // row's own link put it on the tip button) does not, and is not
      // dropped: it goes back to that link.
      if (bar?.querySelector(':focus-visible')) return
      focusRest.current = !!bar?.contains(document.activeElement)
      setOpened(false)
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [restable])
  // The mark is spent in the render that closed the bar, at rest or not
  // (a press under way keeps the bar open): it never waits for a later rest.
  useEffect(() => {
    if (!focusRest.current) return
    focusRest.current = false
    if (!resting) return
    restRow.current
      ?.querySelector<HTMLElement>('.qt-read__chip')
      ?.focus({ preventScroll: true })
  }, [resting, opened])
  const openBar = () => {
    setOpened('press')
    // Focus goes to the tip button the row made way for.
    requestAnimationFrame(() =>
      restRow.current?.parentElement
        ?.querySelector<HTMLElement>('.qt-read__control .qt-tip__button')
        ?.focus({ preventScroll: true })
    )
  }
  // Who takes the tip is on the button where it is not who wrote the text.
  const target = passage && !article.credit ? 'passage' : 'article'
  const label =
    target === 'passage' ? 'Tip this line' : `Tip ${article.writer.firstName}`
  const toAccount = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return
    event.preventDefault()
    signInWith('tip', event.currentTarget.href, null, null, undefined, true)
  }
  const signInLink = (
    <a
      className="qt-tip__button qt-read__signin"
      // Safari's Tab passes over a link that does not say it is a stop.
      tabIndex={0}
      aria-describedby={
        cold
          ? `${READ_WHO_ID} ${READ_FINE_ID}${passage ? ` ${READ_CHOSEN_ID}` : ''}`
          : undefined
      }
      href={signInAddress(returnTo)}
      data-target={target === 'passage' ? target : undefined}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return
        // With a script: the sheet, or the sign-in page with the intent
        // kept. Without one, the link itself goes to the sign-in page.
        event.preventDefault()
        const { currentTarget: link, nativeEvent } = event
        signInWith(
          'tip',
          link.href,
          link,
          null,
          undefined,
          false,
          pressedAt(nativeEvent)
        )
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
  const shownAmount = stating
    ? short(stating)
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
        ? // A handed first tip keeps its own words, also before the
          // controller says it is sending.
          (FIRST_TIP &&
            newcomer?.sending(
              handedOver && state.phase === 'idle' && tip.amount
                ? { phase: 'sending', amount: tip.amount }
                : state
            )) ||
          state
        : taken
          ? { phase: 'other', words: label, amount: NO_AMOUNT, busy: false }
          : (early.missed || tip.missed) && state.phase === 'idle'
            ? {
                phase: 'other',
                words: wordsFor(early.missed || tip.missed),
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
  const newcomerOpening = FIRST_TIP
    ? newcomer?.opening(
        article,
        notTippable || tip.unavailable === 'own-article'
      )
    : null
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
  const openNoKeyChoices = () =>
    ways?.openNoKeyChoices(
      article,
      passage,
      deviceAmount && short(deviceAmount),
      balance,
      live?.keyCause ?? null
    )
  const keyHold = live?.keyHold
  /** The device button's one end for a press (`kept`, as it was made): a
   * wait for the key check, the choices, or the set-up. One that is refused
   * for coming with the page waits for nothing. */
  const deviceEnd = (
    made: number | null,
    opener: Element | null,
    kept: Stated['kept'],
    pressFacts: PressFacts
  ) => {
    const tap = { kept, made, load: live?.load?.(), ...pressFacts }
    if (keyHold === 'checking' && !(deviceWay === true && withPage(made)))
      waitForKey(tap)
    else if (keyHold === 'no') openNoKeyChoices()
    else setUpToTip(deviceAmount, tap, opener)
  }
  useEffect(() => {
    if (!waitingKey || (keyHold === 'checking' && !keyWaitOver)) return
    setWaitingKey(false)
    // Only for the reader who pressed: another one signed in since opens
    // nothing.
    if (pairNow() !== waitSession.current) return
    // Only while the bar still offers it: the reader may have moved on (a
    // key made in another tab, say). And only on the load of the page it was
    // made on: one put away since does nothing by itself. Nothing is sent
    // for that press, and the bar says so.
    // A tip of this reader that ended while it waited, or a first tip that
    // is saved, or was as it began: where the key step sends, it is no tip
    // either.
    const tap = waitPress.current!
    if (
      tip.unavailable !== 'device' ||
      tap.load !== live?.load?.() ||
      (deviceWay === true && (newcomerOpening || !mayStill(tap.kept)))
    )
      return early.miss(tap.kept)
    if (keyHold === 'no') openNoKeyChoices()
    // It waited for the check: sent, if at all, as a press that waited.
    else setUpToTip(deviceAmount, { ...tap, waited: true })
    // Once, when the answer comes (or the wait ends).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitingKey, keyHold, keyWaitOver])

  // Fail closed: nothing that moves money, or leads to it, while the article
  // is unknown. Signed out too: the link to sign in gives way to the line.
  const closedLine = (
    <p className="qt-read__dock-line" role="status">
      Tipping is not available now.
    </p>
  )
  /** The line the button read as an earlier tip for; null once the reader
   * chose an amount since, which is ready at once. */
  const readFor = useRef<string | null>(null)
  /** What the usual button last stated, and the amount the reader picked
   * since, until the button states it. */
  const stated = useRef<{ line: string; cents: number } | null>(null)
  const picked = useRef<number | null>(null)
  // A press the stop met, refused or still waiting, sent nothing: said so.
  const stopWords =
    stopLine &&
    live?.stop?.(
      walletTip,
      !!early.missed || early.pending || state.phase === 'failed'
    )
  let held: React.ReactNode
  /** The tip button itself stands in the slot, and tipping is on. */
  let tipDrawn = false
  // The control's button only leaves a refusal ("Keep reading", "Choose
  // another amount"): a press on it sends nothing and opens nothing.
  let leavesOnly = false
  /** What a reader short of money has in the slot: a way to more, or a line. */
  let shortDrawn = false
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
    held = closedLine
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
  } else if (stopLine) {
    // It takes the focus the button had (`useSlotWatch`), and gives it to
    // the button that comes back.
    held = (
      <p className="qt-read__dock-line" tabIndex={-1} data-focus-main="">
        {stopWords}
      </p>
    )
  } else if (!underWay && !showDisabledTip && tip.unavailable === 'device') {
    held = ways?.device({
      // A press that sent nothing is said on the button that would send.
      label:
        deviceWay === true && early.missed ? wordsFor(early.missed) : label,
      amount: deviceAmount ? short(deviceAmount).display : undefined,
      way: deviceWay,
      addMoney: live?.addMoney,
      cannot: keyHold === 'no',
      waiting: waitingKey,
      setUp: live?.setUp?.words,
      onPress: (opener) => {
        const made = madeAt.current
        const { down, steady, seen, stood, kept, moved } = ends(
          deviceAmount?.cents ?? 0
        )
        // Where its press sends, it is a ready tip button: a tip of its
        // reader that ended while it was held is no tip here either, and no
        // key is asked for (`press`).
        if (
          deviceWay === true &&
          (moved || live?.endedUnder?.(down, kept.down, stood))
        ) {
          lastPress.current = down
          if (!seenSince(down)) early.miss(kept)
          return
        }
        deviceEnd(made, opener, kept, {
          at: down,
          steady,
          seenRevision: seen,
          waited: false,
        })
      },
    })
    shortDrawn = !!deviceWay && deviceWay !== true
  } else if (
    !underWay &&
    !showDisabledTip &&
    (tip.unavailable === 'no-balance' || tip.blocked === 'balance')
  ) {
    shortDrawn = true
    const practice = balance?.practice
    // The server's word goes before the page's mark: money that came, or is
    // coming, is not asked for again.
    const gift = !FIRST_TIP
      ? null
      : newcomer?.giftUnasked && !practice?.started
        ? practice?.grantWaiting
          ? 'on-way'
          : 'unasked'
        : newcomer?.giftOnWay &&
            (!practice?.opening || practice.opening === 'soon')
          ? 'on-way'
          : null
    // The first tip offered again is a tip button: it takes no press for a
    // moment when it comes by itself.
    tipDrawn = !!ways && gift === 'unasked'
    held = ways?.funds({
      need,
      amount: need ? short(need).display : undefined,
      addMoney: live?.addMoney,
      gift,
      onGift: (opener) =>
        signInWith('tip', article.href, opener, () => ways?.openAddMoney(need)),
    })
  } else if (!underWay && tip.blocked === 'price') {
    // No price known: no button to offer, stopped or paused or not.
    held = (
      <p className="qt-read__dock-line">
        Dollar amounts are not available right now, so tipping is paused.
      </p>
    )
  } else {
    // The words come with the money layer (`LiveTip`), the only source of
    // a reason or a limit.
    const words =
      underWay ||
      // Here only over an earlier tip with no outcome yet, or over one that
      // was found, whose button takes no press.
      (tip.unavailable === 'passkey-change' && state.phase !== 'found')
        ? null
        : tip.unavailable && !paused
          ? (live?.words?.[tip.unavailable] ?? 'Tipping is not available now')
          : (tip.blocked && live?.words?.[tip.blocked]) || null
    // Off for a reason of its own (paused, not available, today's limit):
    // there is no tip button to press until that ends.
    tipDrawn = !words
    // By the state the control is drawn with: the button's own meaning.
    leavesOnly =
      shownState.phase === 'failed' &&
      !live?.refusal?.way &&
      (!!shownState.final || !!live?.refusal?.leave)
    held = (
      <TipControl
        refusal={live?.refusal}
        // The same choice, sent before, has no outcome yet, or was just
        // accepted: the button reads as that tip, since a press would only
        // be refused for it. Another amount or another line is another tip.
        earlier={live?.heldChoice}
        onLeave={() => {
          // The button that tips comes back under the same finger: it takes
          // no press for a moment, as after anything that comes by itself.
          tipFrom.current = performance.now() + SELF_CLOSE_HOLD_MS
          tip.reset()
          ways?.followWay(live?.refusal?.way, need)
        }}
        state={showDisabledTip ? { phase: 'idle' } : shownState}
        // After Keep reading: the usual button, which takes no press.
        taken={taken}
        disabled={showDisabledTip || (newTipsOff && state.phase === 'found')}
        amount={stating ? short(stating) : null}
        // A first tip's bar has none, to its end.
        amounts={cold === 'on' ? [] : atPress.current}
        // Before the layer has loaded, and while it has nothing to say,
        // they show and take no press.
        choosing={live !== null && !asking}
        onAmountChange={(cents) => {
          readFor.current = null
          picked.current = cents
          tip.setAmount(cents)
        }}
        onTip={press}
        // Until the bar is mounted, a press before the page scripts is held
        // by the shell for the amount the first paint states.
        earlyPress={earlyCents}
        // After a tip that could not be confirmed here: Balance lists it if
        // it went through. No second tip is offered beside one not known.
        onShowBalance={() => sheetStack.open('pocket')}
        onAddMoney={() => ways?.openAddMoney(need)}
        recipient={article.writer.name}
        recipientFirstName={article.writer.firstName}
        target={target}
        // A pause names no amount: no tip is for sale while it lasts.
        unavailable={
          !showDisabledTip ? words : stopped ? null : 'Tipping is paused'
        }
      />
    )
  }
  // The tip button came by itself, where another control or a line stood
  // (money landed, say), or tipping came back on: a tap or a key meant for
  // what stood there must not tip.
  // From that commit the button takes no press for a moment, as after a
  // sheet that closes by itself (the press guard's rule 6); the rest of the
  // page does. Not on the first draw: there the button stands in nothing's
  // place, and what guards it is the page's own age (pageShown.ts): a press
  // that comes with the page sends nothing, and the bar says so; after
  // that, a first tap is a tip.
  // So does each tip button, the wallet's too, when a price pause ends by
  // itself: its sentence goes, and the buttons move to where it was.
  // And so does the tip button that read as an earlier tip ("Checking this
  // tip", "Sent"), when that ends by itself. And so does the usual button
  // when its amount changes by itself (money landed, a tip left less to
  // spend, or the layer's own amount is not the first paint's): a press
  // meant for one amount never sends another. An amount the reader picks, or
  // another line, is their own choice, and its tip is ready at once. (A new
  // line and what is known of it can come in two commits: `aligned`.)
  // And so does the usual button when fewer amounts stand beside it than
  // before (less is left to spend, say): it grows to where an amount stood.
  // Not when as many or more stand there: the button only gives room.
  // And so does the button that says nothing was sent, when a press waited
  // too long: it takes the amounts' places by itself. Not when those words
  // answer a press at once: there they ask for the next tap.
  // And so does the device's button that sends (`deviceWay`), where money
  // that landed takes away the way to more, also when something else stood
  // there for a moment in between: it is not `tipDrawn`, since it also comes
  // back by itself after a key step that sent nothing.
  const pausing = paused || pauseMet
  const reads = checking || state.phase === 'checking' || !!live?.heldChoice
  const line = `${passage?.startOffset} ${passage?.endOffset}`
  // The same place keeps every existing hold, even after an edit.
  // A press that began on other words cannot pay for the replacement.
  const shownWords = passage?.text
  const lastLine = useRef({ line, shownWords })
  // Where a press sends the present amount (`buttonAmount`): the usual
  // button, also over a found receipt, and Try again.
  const sends =
    !reads &&
    (state.phase === 'idle' ||
      state.phase === 'found' ||
      state.phase === 'failed')
  const cents = (sends && stating?.cents) || null
  // How many amounts stand beside the button of a reader whose session
  // this browser holds, as the control draws them. Null where none can
  // show: a newcomer's bar. With fewer, the button reaches over a place
  // where an amount stood. With more it only gives room: a press on it
  // still finds the button it was meant for, so nothing is held.
  const beside =
    cold === 'on' || !tokenHeld ? null : quickPicks(atPress.current).length
  // The first paint's amount stands for the line it is shown with.
  const painted = tip === firstTip
  const tipStood = useRef(tipDrawn)
  const besideStood = useRef(beside)
  const pendingStood = useRef(early.pending)
  // The button said a tip of its own was on its way, or sent.
  const underWayNow = onItsWay(state)
  const underWayStood = useRef(underWayNow)
  const resultFrom = useRef({ line: '', until: 0 })
  // Until when what stood there counts: no end while it stands.
  const shortUntil = useRef(shortDrawn ? Infinity : 0)
  const pauseStood = useRef(pausing)
  const tipFrom = useRef(0)
  const walletFrom = useRef(0)
  useLayoutEffect(() => {
    const now = performance.now()
    const from = now + SELF_CLOSE_HOLD_MS
    const over = pauseStood.current && !pausing
    const sendsHere = deviceWay === true
    const previous = lastLine.current
    const edited = previous.line === line && previous.shownWords !== shownWords
    lastLine.current = { line, shownWords }
    if (over || edited) walletFrom.current = from
    const was = stated.current
    const states = (aligned || painted) && cents !== null
    if (
      over ||
      edited ||
      (states &&
        was?.line === line &&
        was.cents !== cents &&
        picked.current !== cents) ||
      (tipDrawn && !tipStood.current) ||
      // The first tip offered again stood here: a tip button too, but its
      // press opens a sheet, and this one sends.
      (tipDrawn && !shortDrawn && shortUntil.current === Infinity) ||
      (tipDrawn &&
        beside !== null &&
        besideStood.current !== null &&
        beside < besideStood.current) ||
      (early.missed && pendingStood.current) ||
      (sendsHere && now < shortUntil.current) ||
      (!reads && readFor.current === line)
    )
      tipFrom.current = from
    // And after its own tip has its result: the reader presses anew. A
    // line they choose after that is their own choice; the same line, or
    // none (the page let the tipped line go), came by itself.
    if (underWayStood.current && !underWayNow)
      resultFrom.current = { line, until: from }
    tipStood.current = tipDrawn
    besideStood.current = beside
    pendingStood.current = early.pending
    underWayStood.current = underWayNow
    if (shortDrawn) shortUntil.current = Infinity
    else if (sendsHere) shortUntil.current = 0
    else if (shortUntil.current === Infinity) shortUntil.current = from
    pauseStood.current = pausing
    if (aligned) readFor.current = reads ? line : null
    if (!states) return
    stated.current = { line, cents }
    if (picked.current === cents) picked.current = null
    // `tip.amount` too: a pick of an amount that is itself being checked.
  }, [
    tipDrawn,
    shortDrawn,
    deviceWay,
    pausing,
    reads,
    line,
    shownWords,
    cents,
    tip.amount?.cents,
    aligned,
    painted,
    beside,
    early.pending,
    early.missed,
    underWayNow,
  ])
  // The amounts beside the button, as they are drawn, and until when they
  // take no press: they came, or others stand at their places, by
  // themselves. A press meant for what stood there would choose an amount,
  // and the next press on the button would send it. A choice of the reader
  // changes none of them, and holds nothing. Nor is a key held, or an
  // assistive tool's click: neither is aimed at a place.
  const picksStood = useRef<string | null>(null)
  const picksFrom = useRef(0)
  const picksDrawn = () => {
    const drawn =
      controlBox.current?.querySelector('.qt-tip__picks')?.textContent ?? ''
    if (drawn && drawn !== (picksStood.current ?? drawn))
      picksFrom.current = performance.now() + SELF_CLOSE_HOLD_MS
    picksStood.current = drawn
  }
  // With each draw of a tip of its own: a press that was not sent has its
  // answer now, and its "Nothing sent" goes.
  useLayoutEffect(() => {
    picksDrawn()
    if (underWayNow) tipSeen.current = Infinity
    else if (tipSeen.current === Infinity) tipSeen.current = Date.now()
    if (early.missed && lastPress.current && seenSince(lastPress.current))
      early.clearMissed()
  })
  // When the hold last took a tap on the tip button, on the page's clock.
  // The second tap of a double tap is the same gesture: it is no tip
  // either, also for a line that came between the two. The second is
  // judged by when it went down: a finger or a key that stays down past
  // the guard's end began inside it.
  const heldTap = useRef(-Infinity)
  /** For a slot of the bar: a press on its tip button that waits (`from`)
   * goes no further; any other goes on. */
  const slotPresses = (from: { current: number }) => {
    const waits = (
      event: React.SyntheticEvent<HTMLElement>,
      at = pressedAt(event)
    ) => {
      // Another control was here a moment ago (holdTips.ts).
      const dock = event.currentTarget.closest<HTMLElement>('.qt-read__dock')
      const after = resultFrom.current
      // After its own tip's result the button waits a full second: it may
      // send again, or open a way to money. One that only leaves the
      // refusal waits as long as the control itself holds it.
      const result = leavesOnly
        ? after.until - SELF_CLOSE_HOLD_MS + pressHoldAfter('failed')
        : after.until
      const until = Math.max(
        from.current,
        +(dock?.dataset.tipsFrom ?? 0),
        from === tipFrom && (!passage || after.line === line) ? result : 0
      )
      const on = event.target as Element
      // An amount: the control can draw them anew without the bar.
      if (on.closest('.qt-tip__picks')) {
        picksDrawn()
        return (
          at < picksFrom.current &&
          isPointerClick(event.nativeEvent as PointerEvent, at)
        )
      }
      return at < until && !!on.closest('.qt-tip__button, [data-tips]')
    }
    return {
      onPointerDownCapture: (event: React.PointerEvent<HTMLElement>) => {
        pointerDown.current = begins(event)
        guardSelection(event)
        if (!event.defaultPrevented && !waits(event)) ink(event)
      },
      // A press the browser took back is no beginning of a later click.
      onPointerCancelCapture: () => {
        pointerDown.current = null
      },
      // A key's press begins when it first goes down: a held Enter repeats,
      // and Space presses when it comes up.
      onKeyDownCapture: (event: React.KeyboardEvent<HTMLElement>) => {
        if (!event.repeat) keyDown.current = begins(event)
      },
      onKeyUpCapture: () => {
        // After the click that Space makes as it comes up.
        setTimeout(() => (keyDown.current = null))
      },
      onBlurCapture: () => {
        keyDown.current = null
      },
      onClickCapture: (event: React.MouseEvent<HTMLElement>) => {
        const made = pressedAt(event)
        madeAt.current = made
        // A press is judged by when it began: a finger or a key that went
        // down before the button changed was not for what it says now.
        // A click with no pointer and no key of its own (a screen reader's)
        // began when it was made; a key on another control is not its key.
        let start = event.detail
          ? pointerDown.current
          : keyDown.current?.on === event.target
            ? keyDown.current
            : null
        if (!start) {
          // It went down before the bar's code was here: the shell's script
          // kept what stood then, and when, on both clocks
          // (shell/earlyTip.ts). The earlier of the two counts: the wall
          // clock's time is put on the page's clock, as far back from now.
          // The reader's tip number was not read then.
          const early = takeEarlyDown(
            (event.target as Element).closest('button'),
            !!event.detail
          )
          if (early)
            start = {
              at: Math.min(
                made,
                early.steady ?? made,
                early.at === null
                  ? made
                  : performance.now() - (Date.now() - early.at)
              ),
              wall: early.at ?? Infinity,
              on: event.target,
              stood: early.stood,
              pair: pairNow(),
              seen: null,
            }
        }
        const down = Math.min(made, start?.at ?? made)
        // One pointer press is one click: a later click with no pointer of
        // its own (some assistive tools) is not judged by this one.
        pointerDown.current = null
        downAt.current = down
        began.current = start
        clickSeen.current = start ? start.seen : seenAt(made)
        const held = waits(event, down)
        const onTip =
          from === tipFrom &&
          !!(event.target as Element).closest('.qt-tip__button')
        // Only a tap the hold took starts the guard: one that the guard
        // drops does not start it again.
        const second = !held && onTip && down - heldTap.current < PRESS_GUARD_MS
        if (held && onTip) heldTap.current = made
        if (held || second) {
          // Signed out it is a link: not followed either.
          event.preventDefault()
          event.stopPropagation()
        } else guardSelection(event)
      },
    }
  }
  // Always both, in every state, and the session marker on <html> shows
  // one (shell/shell.css): the signed-out link, or the signed-in control.
  // Neither is replaced when the session answers, so a press that went
  // down before it answered still clicks. Before it answers the shell's
  // pre-paint marker chose; with no script it is the link.
  const control = (
    <div className="qt-read__switch" data-session-switch="">
      <div className="qt-read__when" data-when="signed-out">
        {notTippable
          ? notTippableLine
          : (newcomerOpening ?? (closed ? closedLine : signInLink))}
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
    !live?.heldChoice &&
    state.phase === 'idle' &&
    tip.state.phase === 'idle'
  // A first tip stands in the button's place now: saved, not sent, or asked
  // about after a reload. A press that waits was made before the page said so:
  // it ends here, before the hand-over below, and is not sent when that tip
  // has its end.
  const firstTipHere = !!newcomerOpening
  useEffect(() => {
    if (firstTipHere) early.drop(true)
    // `drop` is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstTipHere, early.pending])
  useEffect(() => {
    if (!live || !tip.ready || !aligned) return
    // Whether a kept press is still for what the bar shows: the same line
    // with the same words, the same edition of the article, and no tip of
    // this reader that had no result when it was made.
    const holds = (kept: NonNullable<ReturnType<typeof early.take>>) =>
      sameLine(kept.line, passage) &&
      keptEdition.current === edition &&
      mayStill(kept)
    // A kept press that is not sent: said only where the bar has shown no
    // tip of its own since the press.
    const notSent = (kept: Parameters<typeof holds>[0]) => {
      if (!seenSince(kept.at)) early.miss(kept)
    }
    // This device is not set up: the press was the device button's, so it
    // gets that button's one end (a wait for the key check, the choices, or
    // the set-up), never a silent drop.
    if (tip.unavailable === 'device' && !newTipsOff && !signedOut && !closed) {
      // The account's kind not known yet: the press keeps waiting (up to
      // the early-press limit), never the set-up of another kind.
      if (deviceWay === '') return
      const recorded = early.take(pairNow())
      if (!recorded) return
      lastPress.current = null
      if (!holds(recorded)) {
        notSent(recorded)
        return
      }
      // Sent, if at all, only for the amount and the line it stated, and
      // judged by the time it was made: with the time and the number of its
      // beginning, as a press that waited.
      deviceEnd(keptMadeAt.current, null, recorded, keptFacts(recorded.at))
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
    // Taken: what it comes to from here is its own end (a tip that fails
    // says so).
    lastPress.current = null
    // Another amount, another line, other words or another edition of the
    // article by now, or a tip of this reader that had no result when the
    // press was made: nothing is sent, and the bar says so with the amount
    // it states now.
    if (tip.amount?.cents !== recorded.cents || !holds(recorded)) {
      notSent(recorded)
      return
    }
    // A kept press that came with the page, by the time it was made and not
    // by now: it is not sent later either (pageShown.ts). That time is on
    // the page's clock, for the bar's own press and for one the shell held:
    // no wall clock decides here.
    if (withPage(keptMadeAt.current)) {
      early.miss()
      return
    }
    setHandedOver(true)
    // With the time and the number of its beginning, and as a press that
    // waited: a tip of this reader since then is the server's to find.
    send(recorded.line, keptFacts(recorded.at))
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
  // The app shows this article, on the bar's mount and when another article
  // takes its place: a press that comes with it is not a tip (pageShown.ts).
  useLayoutEffect(() => showingArticle(), [article.href])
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
    // Made here, but past the early-press limit, or with no time on the
    // page's clock (the rule of a press that comes with the page cannot
    // judge it): nothing is sent, and the bar says so.
    if (now - held.at > EARLY_PRESS_LIMIT_MS || held.made === null) {
      early.miss()
      return
    }
    // The session as it is now, at the take.
    const pair = pairNow()
    if (early.record(null, held.cents, pair, held.at, held.stood, held.down)) {
      pressed.current = { passage: null, at: held.at }
      lastPress.current = held.at
      keptMadeAt.current = held.made
      keptEdition.current = edition
      keptDown.current = { steady: held.steady, seen: null }
    }
    // Once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The account's tips stopped with a press waiting, or refused for it:
  // nothing is sent for it, now or when they are back. The line says so,
  // and then the button that comes back does.
  useEffect(() => {
    if (!stopLine) return
    early.drop(true)
    if (state.phase === 'failed') early.miss()
    if (state.phase !== 'idle') latestTip.current.reset()
    // The early press's own calls are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stopLine, early.pending, state.phase])

  // The money layer did not load: a taken press is dropped.
  useEffect(() => {
    if (liveFailed) early.drop()
    // `drop` is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveFailed])

  const controlBox = useRef<HTMLDivElement>(null)
  // Focus on a control in the slot that this draw replaces goes to the one
  // now there, never to the page. Here only while the money layer is not: it
  // brings the slot's watch with it (`useSlotWatch`), which this page's first
  // load has no room for. A control that is not shown takes no focus, so the
  // first shown one gets it.
  const hadFocus = !live && controlBox.current?.contains(document.activeElement)
  useLayoutEffect(() => {
    if (!hadFocus) return
    for (const el of controlBox.current!.querySelectorAll<HTMLElement>(
      'a, button'
    ))
      if (document.activeElement === document.body)
        el.focus({ preventScroll: true })
  })
  // A press that was not sent is said once, in a region mounted empty,
  // when a button can take the next tap: while a line stands in its place
  // (`deviceWay`, `stopLine`), or a first tip, it waits for the button.
  const lineHere =
    FIRST_TIP &&
    (typeof deviceWay == 'string' ||
      stopLine ||
      (firstTipHere && early.missed === 'earlier'))
  const missedHere = early.missed || (tip.missed === 'wallet' && 'wallet')
  useEffect(
    () => {
      // A miss while a line stands is said once the button shows, and only
      // if the pair signed in when the line came is still: another
      // reader's "not sent" is not theirs.
      let other = false
      let stoodHere = false
      if (FIRST_TIP) {
        if (lineHere) {
          lineFor.current ??= pairNow()
          // Said before a first tip took the button's place: there is nothing
          // to tap now, and that tip has its own words.
          if (firstTipHere) setSaid((now) => (now === EARLIER_SAID ? '' : now))
          return
        }
        stoodHere = lineFor.current !== undefined
        other = stoodHere && lineFor.current !== pairNow()
        lineFor.current = undefined
        if (other) early.clearMissed()
      }
      // A first tip that ended unsent has said so in the same draw: its own
      // words stay.
      setSaid((now) =>
        other
          ? ''
          : (stoodHere && early.missed === 'earlier' && now) ||
            saidFor(missedHere)
      )
    },
    // A build without the first-tip path has no such line.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    FIRST_TIP ? [missedHere, lineHere] : [missedHere]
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
    // Once for a refusal: whether a first tip holds the bar is read as it is
    // then, and its end alone is no reason to say the pause.
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
      setSaid((now) => (now.startsWith('Sent ') ? saidFor(early.missed) : now))
    }
    // Once per accepted tip.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receiptFor])

  // A first tip under way: no balance figure until its tip is accepted
  // (the practice money arrives before the tip does).
  const showsBalance =
    !signedOut && reading.auth === 'signed-in' && !newcomerHeld
  const showsMoney = showsBalance && reading.status === 'ready'
  // The account's tips are stopped: the figure is not "ready to tip", and
  // the way to the reason stands with no figure too.
  const accountStopped = !!balance?.backupClosed
  // The balance figure says "ready to tip": drawn only where a balance can
  // tip this article (not with a wallet tip alone). Its line keeps its room.
  const balanceShown =
    (showsMoney || (showsBalance && accountStopped)) && !notTippable
  // While a tip is not known (being checked, or sending past a few
  // seconds), Balance is one tap away.
  // Why tipping is off here for now, in the first row: a refusal no retry
  // can change (after Keep reading), or the price pause.
  const shut = !signedOut && (showDisabledTip || state.phase === 'found')
  const stopShown = stopped && shut
  const offSaid =
    (!signedOut &&
      !stopLine &&
      ways?.offSaid(
        stopShown,
        pauseMet,
        paused && shut,
        paused && balanceShown,
        pauseWords
      )) ||
    null
  // How an earlier tip for the present choice ended, in the same row.
  const endSaid = (!offSaid && !signedOut && live?.heldEnd) || null
  // The off row describes the tip button while it shows: the button keeps
  // its words and takes no press. A stop's sentence is said once when it
  // comes (the pause's words are said by the effects above).
  const offId = useId()
  useEffect(() => {
    const button = controlBox.current?.querySelector<HTMLButtonElement>(
      'button.qt-tip__button'
    )
    if (!button) return
    if (offSaid || endSaid) button.setAttribute('aria-describedby', offId)
    else button.removeAttribute('aria-describedby')
  })
  // So is a press that made no passkey.
  const once = (stopShown && offSaid) || firstRow || endSaid || stopWords
  useEffect(() => {
    if (!once) return
    setSaid(once)
    return () => setSaid((now) => (now === once ? '' : now))
  }, [once])
  const balanceOffered =
    (checking || state.phase === 'checking' || sendingLong) && !signedOut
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
    : pending.filter(
        (ids) =>
          !ids.some((id) => id === ownRequest || id === live?.firstRequest)
      ).length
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
  // Keep and Share for the chosen line, at the end of the bar's first row:
  // beside the line's writer, and in reach while the header is away.
  // Their code loads after the page (`LineActsPart`); the row's room is
  // kept until it is here (read.css).
  const acts = passage ? (
    // Away while a press is under way (`locks`), with their room kept: the
    // bar does not move under the reader's finger.
    <div className="qt-read__acts" data-away={locks ? '' : undefined}>
      <LineActsPart.Part
        article={article}
        line={passage}
        share={!away}
        keep={keep}
        signIn={
          signedOut ? () => signInWith('keep', signInAddress(returnTo)) : null
        }
      />
    </div>
  ) : null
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
  const named =
    !away && (!notTippable || walletTip) && tip.unavailable !== 'own-article'

  return (
    // The shell's dock: it reports its height, so toasts sit above the
    // bar and never cover a control the reader needs next.
    <Dock
      className="qt-read__dock"
      data-cold={cold}
      data-rests={cold === 'on' || (cold && !tokenHeld) ? '' : undefined}
      data-open={cold && !resting ? '' : undefined}
      data-credit={article.credit ? '' : undefined}
    >
      {cold ? (
        // The bar at rest (read.css shows it only then, and never over a
        // note that stands in the bar): how a line is tipped, and the way
        // to the article's own tip.
        <div ref={restRow} className="qt-read__rest">
          <p className="qt-read__rest-hint">
            Tap a sentence to tip <bdi>{article.writer.firstName}</bdi>.
          </p>
          {/* A link, so a tap before the page scripts run is not lost: it
          goes to the sign-in page, as the bar's own button does with no
          script. With a script it opens the bar here. */}
          <a
            className="qt-read__chip"
            href={signInAddress(returnTo)}
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey) return
              event.preventDefault()
              openBar()
            }}
            // It acts as a button here: Space opens the bar, as Enter does.
            onKeyDown={(event) => {
              if (event.key !== ' ') return
              event.preventDefault()
              openBar()
            }}
          >
            Tip the article
          </a>
        </div>
      ) : null}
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
      {/* Why tipping is off here for now (a stop, or the price pause): its
          own row above the first row, with a line chosen or not, so the
          dock changes height only when tipping goes off or comes back. An
          earlier tip's end stands in it too. */}
      {offSaid || endSaid
        ? ways?.offRow({
            id: offId,
            off: offSaid,
            end: endSaid,
            figure: pauseWords?.figure,
            onRead: () => setSaid(''),
            onEndRead: live?.onHeldEndRead,
          })
        : null}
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
            <p
              id={READ_WHO_ID}
              className="qt-read__who"
              data-said={firstRow ? '' : undefined}
            >
              {firstRow || <WhoWrote article={article} line={!!passage} />}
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
                <button
                  type="button"
                  className="qt-read__note-act"
                  onClick={() => sheetStack.open('pocket')}
                >
                  {(earlier > 0 && live?.earlier?.(earlier)) || 'In Balance'}
                </button>
              ) : balanceShown ? (
                <BalanceCaption.Part
                  available={available}
                  stopped={accountStopped}
                />
              ) : null}
              {/* Who wrote it, for a reader who can tip here: a line opened
                  from a link can be far from the byline. A tip still being
                  checked has the row to itself. */}
              {named && !(earlier > 0 || balanceOffered) ? (
                <ByWriter article={article} />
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
        {passage ? acts : null}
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
          {...slotPresses(tipFrom)}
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
            href={signInAddress(returnTo)}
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
        <div className="qt-read__wallet" {...slotPresses(walletFrom)}>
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
                      start: () => signInWith('tip', signInAddress(returnTo)),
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
      {/* Which line it is, for who hears the button and sees no mark. After
          the terms: a long line does not push them out of hearing. Gone with
          the button: a tip on its way may be for another line. */}
      {cold && passage && !newcomerOpening ? (
        <p id={READ_CHOSEN_ID} hidden>
          {passage.text}
        </p>
      ) : null}
      <p className="qt-visually-hidden qt-read__said" role="status">
        {said}
      </p>
    </Dock>
  )
}
