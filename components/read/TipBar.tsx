'use client'

import dynamic from 'next/dynamic'
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { Button } from '@/system/components/Button'
import { Icon } from '@/system/components/Icon'
import { KeepButton } from '@/system/components/KeepButton'
import { TipControl } from '@/system/components/TipControl'
import { DoneIcon, TipIcon } from '@/system/icons'
import { Dock } from '@/shell/Dock'
import { sheetFor } from '@/shell/sheetRegistry'
import { declaredSheet } from '@/shell/sheets'
import { sheetStack } from '@/shell/sheetStack'
import { openSignIn, signInHref } from '@/shell/signIn'
import { preloadSheet } from '@/shell/sheets/loadSheet'
import { useBalanceReading } from '@/shell/balance'
import type { FirstTipState } from '@/shell/firstTipState'
import { useEarlyPress } from '@/hooks/read/useEarlyPress'
// The store only (a first load may hold it): the session a press is made in.
import { paymentsStore } from '@/lib/payments/store'
// The target key alone (no runtime): which target a controller sends for.
import { targetsShown } from './targetsShown'
// Types only: the money layer's code is in `LiveTip`, loaded after the page.
import type {
  Money,
  TipController,
  TipPhase,
  UnavailableReason,
} from '@/hooks/read/payments'
import { BalanceCaption } from './BalanceCaption'
import { RECEIPT_SHEET, type ReceiptProps } from './receipt'
import type { ChosenLine } from './LineEngine'
import type { LiveTipValue } from './LiveTip'
import type { IslandArticle } from './readModel'
import type { TipFirstPaint } from './tipFirstPaint'
import { amountWithin } from './amountWithin'
import { saveReturnTop } from './returnLine'
import { TESTNET_SENTENCE, markTipAcceptedHere } from './testnet'

/** The arrival after a first publish: loaded only when it is armed. */
const LiveArrivalSlot = dynamic(
  () => import('./LiveArrivalSlot').then((module) => module.LiveArrivalSlot),
  { ssr: false }
)

/** A newcomer's first tip handed to this bar: loaded once one exists. */
const FirstTipHandoff = dynamic(() => import('./FirstTipHandoff'), {
  ssr: false,
})
/** A build with the first-tip path on (NEXT_PUBLIC_FIRST_TIP=passkey). */
const FIRST_TIP = process.env.NEXT_PUBLIC_FIRST_TIP === 'passkey'
const NO_FIRST_TIP: FirstTipState = { phase: 'idle' }

/** The sign-in intent builders and store: loaded on a signed-out press. */
const intents = () => import('./signInIntent')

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
  /** Whether the chosen line is kept, and a save is under way. */
  kept: boolean
  keepPending: boolean
  /** Keeps the chosen line, or lets it go. */
  onKeepChange: (keep: boolean) => void
  /** True while a tip is held, queued or sending: lines must not change. */
  onLockChange: (locked: boolean) => void
  /** Once per accepted tip, with the line captured at the press. */
  onSent: (tip: SentTip) => void
  /** The arrival after a first publish is armed (`liveArrival.ts`). */
  arrivalArmed?: boolean
  /** The arrival is over. */
  onArrivalDone?: () => void
  /** A resumed tip intent's ceiling, in cents, after sign-in. */
  resumeCeiling?: number | null
  /**
   * The article's state is not known now (its live read failed): no new
   * tip is offered. A tip already on its way keeps its own phase.
   */
  closed?: boolean
}

/** Presses this close together are one. A press just after a sheet or
 * dialog closes is the shell's to hold (its press guard). */
const PRESS_GUARD_MS = 400
/** How long the receipt peek stays above the bar. */
const PEEK_MS = 6000

/**
 * How long "Sent $1" stays before the bar returns to idle (the design's
 * `--qt-dur-sent`). Read it from the system's token when the system has
 * one; when the money layer's controller owns the tip moment, this reset
 * moves there.
 */
const SENT_HOLD_MS = 1600

/**
 * Where quick tips are set up on this device today (the balance page's
 * device keys), until the balance's own set-up sheet is in the base.
 */
const SET_UP_HREF = '/dashboard/tab#tab-keys-title'

/** A few words for a reader who cannot tip here from the balance. */
const UNAVAILABLE_WORDS: Partial<Record<UnavailableReason, string>> = {
  closing: 'Your balance is closing',
  'settlement-off': 'Tipping is paused',
  'not-loaded': 'Tipping is not available now',
  absent: 'Tipping is not available now',
}

/** Why no amount can be sent now, when a limit stops it. */
const BLOCKED_WORDS: Partial<
  Record<NonNullable<TipController['blocked']>, string>
> = {
  cap: 'Above your limit for one tip',
  daily: 'You have reached today’s tipping limit',
}

/** A tip whose outcome is not known yet (the system's words for it). */
const CHECKING_WORDS = 'Checking your tip'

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
    amounts: offer ? [offer] : [],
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

/** Whether two lines (or none) are the same line of the text. */
function sameLine(a: ChosenLine | null, b: ChosenLine | null) {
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
 * the system's tip control ("Tip $1", or "Tip this line $1" while a line
 * is chosen) with its visible amount choice, and Keep for a chosen line.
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
  kept,
  keepPending,
  onKeepChange,
  onLockChange,
  onSent,
  arrivalArmed = false,
  onArrivalDone = () => {},
  resumeCeiling = null,
  closed = false,
}: TipBarProps) {
  // A press before the controller is ready is recorded and shown as taken,
  // then handed to it once (`early.take`), or dropped (`useEarlyPress`).
  const early = useEarlyPress<ChosenLine | null>()
  // Until the money layer's code has loaded, the server's first paint.
  const firstTip = useMemo(
    () => firstPaintTip(firstPaint, early.missed),
    [firstPaint, early.missed]
  )
  const tip = live?.tip ?? firstTip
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
  const state = tip.state
  // A failure is drawn by its outcome (`tipOutcome`, worked out by the
  // lazy code, `live.outcome`): only a confirmed refusal says nothing was
  // charged and offers Try again (a new tip).
  // Anything else is not known yet: the control says it is checking and
  // takes no press (no new tip for that press, nothing promised either
  // way), and the reader goes on reading, choosing and keeping lines.
  const checking = state.phase === 'failed' && live?.outcome !== 'refused'
  // The shell's store knows the session and the balance before the layer
  // loads, so the balance row does not wait for it.
  const reading = useBalanceReading()
  const auth = reading.auth
  // A newcomer's first tip on this article: taken at a signed-out press,
  // its account and practice money opening, then handed to this bar.
  // The store's state arrives through the hand-off, mounted from the press,
  // so none of the first tip is in this page's first load.
  const [newcomer, setNewcomer] = useState(NO_FIRST_TIP)
  const [firstTipOn, setFirstTipOn] = useState(false)
  const newcomerHeld =
    newcomer.phase === 'opening' ||
    newcomer.phase === 'ready' ||
    newcomer.phase === 'handed'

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

  // A signed-out visitor sees the default amount from public data.
  const offer = tip.signedOut
  const signedOut =
    offer !== null ||
    tip.unavailable === 'signed-out' ||
    balance?.status === 'signed-out' ||
    auth === 'signed-out'

  // While a tip is taken, held, queued or sending, the line cannot change:
  // the press captured it, and the mark and the receipt use that capture.
  const busy =
    newcomerHeld ||
    taken ||
    state.phase === 'holding' ||
    state.phase === 'sending' ||
    state.phase === 'sent' ||
    tip.queued
  // Signed out, no tip of this reader is on its way: a phase left from an
  // account that signed out in another tab locks nothing.
  const locks = busy && !signedOut
  useEffect(() => onLockChange(locks), [locks, onLockChange])

  const pressed = useRef<{ passage: ChosenLine | null; at: number } | null>(
    null
  )
  /** Sends through the controller, for the line captured at the press. */
  const send = (line: ChosenLine | null) => {
    pressed.current = { passage: line, at: Date.now() }
    void tip.tip()
  }
  /** A press on the tip button, with the amount the button stated. */
  const press = (stated: { cents: number }) => {
    const now = Date.now()
    // A press already taken waits; a second one does nothing.
    if (early.pending) return
    // Nothing new while the article's state is unknown (a "Try again"
    // after a refusal included).
    if (closed) return
    // A double press is not two tips. (The second tap of a double tap that
    // closed a sheet above the bar is held by the shell's press guard.)
    if (pressed.current && now - pressed.current.at < PRESS_GUARD_MS) return
    if (!live || !tip.ready || !aligned) {
      // Taken now, for this line and this amount; sent once the controller
      // is ready for this target, and only if it would send the same.
      paymentsStore.readSession()
      const pair = paymentsStore.get().session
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
  // Report each accepted tip once, with the line captured at the press.
  const reported = useRef<string | null>(null)
  const [peek, setPeek] = useState<ReceiptProps | null>(null)
  useEffect(() => {
    if (state.phase !== 'sent' || reported.current === state.requestId) return
    reported.current = state.requestId
    // This device has had a tip accepted: the first-tip testnet line goes
    // from the next page load (the shell's pre-paint mark), never now.
    markTipAcceptedHere()
    const line = lineOf.current.has(state.requestId)
      ? (lineOf.current.get(state.requestId) ?? null)
      : (pressed.current?.passage ?? null)
    onSent({ requestId: state.requestId, amount: state.amount, passage: line })
    // The receipt's code loads now, so it is there by the press.
    void preloadSheet(RECEIPT_SHEET)?.catch(() => {})
    setPeek({
      amount: state.amount,
      writerName: article.writer.name,
      articleTitle: article.title,
      line: line?.text ?? null,
    })
    const reset = setTimeout(() => tip.reset(), SENT_HOLD_MS)
    return () => clearTimeout(reset)
    // One report per request id; the callbacks are stable enough.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state])
  useEffect(() => {
    if (!peek) return
    const hide = setTimeout(() => setPeek(null), PEEK_MS)
    return () => clearTimeout(hide)
  }, [peek])

  // Where sign-in returns: the article, at the chosen line. A line is only
  // chosen in the browser, so this never differs from the server HTML.
  const returnTo = useMemo(
    () =>
      passage?.anchor ? `${article.href}#${passage.anchor}` : article.href,
    [article.href, passage]
  )
  // A signed-out reader may press: the intent code loads now, after the
  // page, so a press never waits for it.
  const settingUp = tip.unavailable === 'device'
  useEffect(() => {
    if (signedOut || settingUp) void intents().catch(() => {})
  }, [signedOut, settingUp])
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
  const signInWith = (kind: 'tip' | 'keep', href: string) => {
    void intents().then(({ tipIntent, keepIntent, saveIntent }) => {
      const ceiling = offer?.amount ?? firstPaint.offer?.amount ?? null
      const intentCeiling = ceiling
        ? {
            cents: ceiling.cents,
            display: ceiling.display,
            short: short(ceiling).display,
          }
        : null
      const intent =
        kind === 'tip'
          ? intentCeiling
            ? tipIntent({
                path: article.href,
                articleId: article.id,
                passage: linePassage,
                // A ceiling, never an order: the public offer, or before
                // the money layer has loaded, the one the server stated.
                amount: intentCeiling,
                writer: article.writer.name,
              })
            : null
          : linePassage
            ? keepIntent({
                path: article.href,
                articleId: article.id,
                passage: linePassage,
              })
            : null
      const toSignIn = () => {
        if (openSignIn(intent ?? undefined)) return
        if (intent) {
          saveIntent(intent)
          saveReturnTop(article.href)
        }
        window.location.assign(href)
      }
      // A newcomer's tip: the first-tip sheet (a passkey, then this tip),
      // when that path is on; else sign-in, as before.
      if (FIRST_TIP && kind === 'tip' && intent) {
        void import('@/shell/firstTipBar')
          .then((m) =>
            m.openFirstTip(intent, { anchor: passage?.anchor ?? null })
          )
          .then((opened) => {
            if (opened) setFirstTipOn(true)
            else toSignIn()
          }, toSignIn)
        return
      }
      toSignIn()
    })
  }

  /**
   * Set up quick tips on this device, carrying the tip the reader meant: the
   * sign-in contract's tip intent (this line, this amount as a ceiling), kept
   * for this tab, so the article chooses the line again on return with the
   * amount ready and sends nothing. The reader is signed in already, so the
   * intent is marked as held by a signed-in session at once.
   */
  const setUpToTip = (amount: Money | null) => {
    void intents()
      .then(({ tipIntent, saveIntent, markIntentSignedIn }) => {
        if (!amount) return
        const intent = tipIntent({
          path: article.href,
          articleId: article.id,
          passage: linePassage,
          amount: {
            cents: amount.cents,
            display: amount.display,
            short: short(amount).display,
          },
          writer: article.writer.name,
        })
        if (intent && saveIntent(intent)) {
          markIntentSignedIn()
          saveReturnTop(article.href)
        }
      })
      .catch(() => {})
      .finally(() => window.location.assign(SET_UP_HREF))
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
    // layer never raises, so none is chosen and the amount tray asks. The
    // button never states more than the reader meant.
    tip.setAmount(cents ?? resumeCeiling)
    // Once, when the controller has its amounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumeCeiling, tip.ready, signedOut, tip.amounts.length])

  // What a tip at the default would need, when the balance is short.
  const need = tip.amount ?? balance?.limits?.defaultTip ?? null

  // An article that cannot take a tip offers none, to anyone: known from
  // the server render, or from the money layer once it has loaded.
  const notTippable =
    article.tippable === false || tip.unavailable === 'not-tippable'
  const notTippableLine = (
    <p className="qt-read__dock-line" role="status">
      Tips are not on for this article.
    </p>
  )
  // The public offer: the layer's, or before it has loaded the server's.
  const publicOffer =
    tip.signedOut?.amount ??
    (tip.ready ? null : (firstPaint.offer?.amount ?? null))
  const signInLink = (
    <a
      className="qt-read__signin"
      href={signInHref(returnTo)}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return
        // With a script: the sheet, or the sign-in page with the intent
        // kept. Without one, the link itself goes to the sign-in page.
        event.preventDefault()
        signInWith('tip', event.currentTarget.href)
      }}
    >
      <span className="qt-read__signin-nib" aria-hidden="true">
        <Icon icon={TipIcon} size={20} />
      </span>
      <span className="qt-read__signin-words">
        {passage ? 'Tip this line' : `Tip ${article.writer.firstName}`}
      </span>
      {publicOffer ? (
        <span className="qt-read__signin-amount">
          {short(publicOffer).display}
        </span>
      ) : null}
    </a>
  )

  // The signed-in control. A taken press keeps the same button, with the
  // words it stated; one that waited too long says nothing was sent.
  const label = passage ? 'Tip this line' : `Tip ${article.writer.firstName}`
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
    // Taken: the control as it was, amount button included, so nothing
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
              : newcomer.phase === 'handed' &&
                  newcomer.detail &&
                  (state.phase === 'holding' || state.phase === 'sending')
                ? // A first tip: the wait keeps its words until Sent.
                  {
                    phase: 'other',
                    words: 'Sending',
                    amount: state.amount,
                    busy: true,
                    detail: newcomer.detail,
                  }
                : state
  // While a first tip opens, the bar shows it as taken, not sent: its
  // amount, "Sending", and the wait's words, in both of the bar's places.
  // The view loads with the first tip (the sheet opens long before).
  const newcomerOpening =
    newcomer.phase === 'opening' ? (
      <TipControl
        state={{
          phase: 'other',
          words: 'Sending',
          amount: newcomer.amount,
          busy: true,
          detail: newcomer.detail,
        }}
        amount={newcomer.amount}
        amounts={[]}
        onAmountChange={() => {}}
        onTip={() => {}}
        recipient={article.writer.name}
        recipientFirstName={article.writer.firstName}
        target={newcomer.passage ? 'passage' : 'article'}
        allowOther={false}
      />
    ) : null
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
        {CHECKING_WORDS} {heldPhase.amount.display}.{' '}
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
  } else if (tip.unavailable === 'device') {
    // A balance, and this device is not set up to tip from it: one press
    // that leads to the set-up, never a control that cannot be pressed.
    const amount =
      tip.amount ??
      balance?.limits?.defaultTip ??
      firstPaint.offer?.amount ??
      null
    held = (
      <Button
        variant="primary"
        icon={TipIcon}
        block
        onClick={() => setUpToTip(amount)}
      >
        {amount ? `Set up to tip ${short(amount).display}` : 'Set up to tip'}
      </Button>
    )
  } else if (tip.unavailable === 'no-balance' || tip.blocked === 'balance') {
    // Not enough balance, before any press: a way forward, with the need.
    held = (
      <Button
        variant="primary"
        icon={TipIcon}
        block
        onClick={() => openAddMoney(need)}
      >
        {need ? `Add money to tip ${short(need).display}` : 'Add money'}
      </Button>
    )
  } else if (tip.blocked === 'price') {
    held = (
      <p className="qt-read__dock-line">
        Dollar amounts are not available right now, so tipping is paused.
      </p>
    )
  } else {
    const words = tip.unavailable
      ? (UNAVAILABLE_WORDS[tip.unavailable] ?? 'Tipping is not available now')
      : tip.blocked && BLOCKED_WORDS[tip.blocked]
        ? BLOCKED_WORDS[tip.blocked]
        : null
    held = (
      <TipControl
        // The hold is the controller's: its phase and controls pass
        // through. Until the money layer holds a tip, it sends at once.
        onNotNow={tip.reset}
        state={shownState}
        hold={state.phase === 'holding' ? (tip.hold ?? null) : null}
        amount={tip.amount ? short(tip.amount) : null}
        amounts={tip.amounts.map(short)}
        onAmountChange={tip.setAmount}
        onTip={press}
        onAddMoney={() => openAddMoney(need)}
        recipient={article.writer.name}
        recipientFirstName={article.writer.firstName}
        target={passage ? 'passage' : 'article'}
        unavailable={words}
        // Before the layer has loaded there is one amount and no other.
        allowOther={live !== null}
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
    !signedOut &&
    !notTippable &&
    !closed &&
    tip.unavailable === null &&
    tip.blocked === null &&
    tip.amount !== null &&
    state.phase === 'idle'
  useEffect(() => {
    if (!live || !tip.ready || !aligned) return
    // Only in the session the press was made in (the token is read again).
    paymentsStore.readSession()
    const recorded = early.take(paymentsStore.get().session)
    if (!recorded) return
    // Not sendable now (no balance, signed out, paused): dropped, and the
    // bar shows why.
    if (!sendable) return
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
    // Once per readiness; `send` reads the current controller.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, tip.ready, aligned, sendable])
  // Another user or session in this browser while a press waits: dropped.
  const session = useSyncExternalStore(
    paymentsStore.subscribe,
    () => paymentsStore.get().session,
    () => null
  )
  const sessionAtPress = useRef(session)
  useEffect(() => {
    if (sessionAtPress.current !== session && early.pending) early.drop(true)
    sessionAtPress.current = session
    // `drop` is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session])
  // The money layer did not load: a taken press is dropped.
  useEffect(() => {
    if (liveFailed) early.drop()
    // `drop` is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveFailed])

  // The tip button while a press waits: busy, for assistive technology
  // (the system's control has no prop for it).
  const controlBox = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const button = controlBox.current?.querySelector<HTMLButtonElement>(
      'button.qt-tip__button'
    )
    if (!button) return
    if (taken) button.setAttribute('aria-busy', 'true')
    else button.removeAttribute('aria-busy')
  }, [taken])
  // A press that was not sent is said once, in a region mounted empty.
  const [said, setSaid] = useState('')
  useEffect(() => {
    setSaid(early.missed ? 'Nothing was sent. Tap to tip again.' : '')
  }, [early.missed])

  const showsMoney =
    !signedOut && reading.auth === 'signed-in' && reading.status === 'ready'
  const available = reading.available

  return (
    // The shell's dock: it reports its height, so toasts sit above the
    // bar and never cover a control the reader needs next.
    <Dock className="qt-read__dock">
      {/* Before this device's first accepted tip, for a signed-in reader
          who can tip here: the testnet fact, above the dock's rows, from
          the first paint (shown or hidden by marks set before paint). On
          the reader's own article, or once tips prove off, it keeps its
          room unseen, so the bar never changes size under the reader. */}
      {article.tippable !== false ? (
        // The system's testnet line (`TestnetNote`'s class), with marks.
        <p
          className="qt-testnet qt-read__testnet-first"
          {...(notTippable || tip.unavailable === 'own-article'
            ? { 'data-unseen': '', 'aria-hidden': true }
            : {})}
        >
          {TESTNET_SENTENCE}
        </p>
      ) : null}
      {firstTipOn ? (
        <FirstTipHandoff
          articleId={article.id}
          onState={setNewcomer}
          ready={!signedOut && !!live && tip.ready}
          passage={passage}
          amountCents={tip.amount?.cents ?? null}
          setAmount={tip.setAmount}
          sendable={aligned && sendable}
          send={send}
          onHanded={() => setHandedOver(true)}
          phase={state.phase}
          checking={checking}
          onSaid={setSaid}
        />
      ) : null}
      {arrivalArmed ? (
        <LiveArrivalSlot
          article={article}
          armed={arrivalArmed}
          own={tip.unavailable === 'own-article'}
          onDone={onArrivalDone}
        />
      ) : null}
      {peek ? (
        // The receipt peek: a quiet row, not an announcement. The tip
        // control's own "Sent $1" (with focus) is the one announcement.
        <div className="qt-read__peek">
          <span className="qt-read__peek-tick" aria-hidden="true">
            <Icon icon={DoneIcon} size={16} />
          </span>
          <span className="qt-read__peek-words">
            {`You tipped ${article.writer.firstName}`}
          </span>
          <button
            type="button"
            className="qt-read__chip"
            onClick={() => sheetStack.open(RECEIPT_SHEET, peek)}
          >
            Receipt
          </button>
        </div>
      ) : null}
      {passage && !busy ? (
        <div className="qt-read__line-actions">
          <KeepButton
            kept={kept}
            pending={keepPending}
            showLabel
            onChange={(next) => {
              if (!signedOut) return onKeepChange(next)
              // Signed out: sign in first, carrying the line; nothing is
              // kept by signing in alone.
              signInWith('keep', signInHref(returnTo))
            }}
          />
          {showsMoney ? <BalanceCaption available={available} compact /> : null}
        </div>
      ) : null}
      {showsMoney && !passage ? (
        // The dock's first row: the balance, the way to the balance sheet.
        <BalanceCaption available={available} />
      ) : null}
      {checking && !signedOut ? (
        // The one quiet way to see the tip being checked (signed in: the
        // balance it would be in is this reader's).
        <p className="qt-read__dock-line qt-read__checking">
          <button
            type="button"
            className="qt-read__chip"
            onClick={() => sheetStack.open('pocket')}
          >
            In Balance
          </button>
        </p>
      ) : null}
      {/* data-live: the money layer has reported (tests read it). */}
      <div className="qt-read__dock-row" data-live={live ? '' : undefined}>
        <div
          ref={controlBox}
          className="qt-read__control"
          data-taken={taken || undefined}
        >
          {control}
        </div>
      </div>
      <p className="qt-visually-hidden qt-read__said" role="status">
        {said}
      </p>
    </Dock>
  )
}
