'use client'

import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { cx } from '../cx'
import { lazyPart, preloadWhenIdle } from '../lazyPart'
import { focusDestination, watchInputModality } from '../inputModality'
import { DoneIcon, ExpandIcon, TipIcon } from '../icons'
import { spokenValue, type MoneyValue } from '../money/figure'
import {
  HOLD_CANCELLED,
  amountChoosable,
  buttonAmount,
  labelAmount,
  phaseShown,
  pressHoldAfter,
  tipButtonParts,
  tipNote,
  type TipControlPhase,
} from '../money/tip'
import { loadedOutcomes } from '../money/outcomeRegistry'
import type { TipOutcome } from '../money/tipOutcome'
import { Icon } from './Icon'
import { Spinner } from './Spinner'

/**
 * The hold before sending (the `holding` phase), as the money layer's
 * controller describes it. The control draws it; it keeps no timer of its
 * own.
 */
export type TipHold = {
  /** The balance now and after this tip, drawn "≈ $18.40 → ≈ $17.40" and
   * heard "about 18 dollars 40, then about 17 dollars 40". */
  projected?: { before: MoneyValue; after: MoneyValue }
  /** Ends the hold with nothing sent (Cancel, Escape). */
  onCancel: () => void
  /** Adds $1 and restarts the hold. */
  onAddOne: () => void
  /** Why +$1 cannot add now (balance, daily limit, per-tip limit); it is
   * then disabled and says why. */
  addOneBlocked?: string | null
  /** Changes each time the hold restarts, so the countdown starts again. */
  restartKey?: number | string
}

export type TipControlProps = {
  /** `useTip(...).state` from hooks/payments, as it is: a `failed` phase
   * with a code is drawn by the code's outcome (`phaseShown`). */
  state: TipControlPhase
  /** The amount the button states and sends. Null when none fits. */
  amount: MoneyValue | null
  /** The quick amounts, within every limit. */
  amounts: readonly MoneyValue[]
  onAmountChange: (cents: number) => void
  /** Sends the chosen amount, or retries after a failure: the amount is
   * the one the button states (`buttonAmount`). */
  onTip: (amount: MoneyValue) => void
  /** The amount (cents) a press made before the page scripts run may be
   * held for (shell/earlyTip.ts): rendered as `data-early-tip` on the
   * button. Only for the first paint; the caller stops passing it once it
   * has taken any such press. */
  earlyPress?: number
  /** After a tip that could not be confirmed here: the reader chose to
   * tip again (a new tip). Without it, no "Tip again" is offered. */
  onTipAgain?: () => void
  /** After a tip that could not be confirmed here: the main button opens
   * Balance with this. */
  onShowBalance?: () => void
  /** Opens the add-money sheet when the balance is short. */
  onAddMoney?: () => void
  /** After a failure: leaves it, back to idle ("Not now"; "Keep reading"
   * after a refusal no retry can change). */
  onNotNow?: () => void
  /** Draws the idle button with its label, but it takes no press and the
   * amount control is off: for the rest of a page view after a refusal no
   * retry can change, while the page says why in its own place. */
  disabled?: boolean
  /** The writer's full name, for what a screen reader hears. */
  recipient: string
  /** The name on the button ("Tip Tomás $1"); the first word of
   * `recipient` by default. Empty: "Tip the writer $1". */
  recipientFirstName?: string
  /** passage: a line is chosen and the button says "Tip this line". Clear
   * lives with the line (Keep, Share, Clear), not here. */
  target?: 'article' | 'passage'
  /** The hold, while the money layer holds the tip before sending. */
  hold?: TipHold | null
  /** Why this reader cannot tip here now, in a few words. Hides the amount. */
  unavailable?: string | null
  /** Offers an "Other" amount field in the tray. */
  allowOther?: boolean
  /** What the reader can tip now (the money layer's figure); the tray
   * shows "≈ $18.40 ready to tip". */
  balance?: MoneyValue | null
  /** Opens the balance (the shell's `sheetStack.open('pocket')`) from the
   * tray's caption: on a pushed screen at phone width it is the way to the
   * balance. */
  onOpenBalance?: () => void
  className?: string
}

// Drawn only after a press (the amounts, a hold's projection): out of the
// page's first load, loaded when the page is idle after load or on intent.
const Tray = lazyPart(() =>
  import('./AmountTray').then((module) => module.AmountTray)
)
const Projected = lazyPart(() =>
  import('./TipProjected').then((module) => module.TipProjected)
)

/** A held key repeats its keydown; Enter on a button clicks each time. */
function refuseRepeat(event: KeyboardEvent<HTMLElement>) {
  if (event.repeat) event.preventDefault()
}

/** How long a press waits for the phase to change before another counts. */
const PRESS_LATCH_MS = 1000

/**
 * The main action: a labelled button that states the amount
 * ("Tip Tomás $1", "Tip this line $1"), with a visible amount button that
 * works by tap and by keyboard; choosing an amount never sends. While a tip
 * is held or sending, the button becomes a status and focus moves to it;
 * "Sent" keeps focus; a refusal moves focus to its reason. Focus never
 * depends on the pressed button keeping it (Safari does not focus a button
 * on click), and each change is read once, by focus. The one live
 * announcement is "Cancelled. Nothing was sent.", which has no element to
 * focus. No swipe, no long press, no Undo; the hold's timing belongs to the
 * money layer. A held key or a double press asks for one tip: a repeated
 * key is refused, and a press waits for the phase to change.
 */
export function TipControl({
  state: given,
  amount,
  amounts,
  onAmountChange,
  onTip,
  earlyPress,
  onTipAgain,
  onShowBalance,
  onAddMoney,
  onNotNow,
  disabled = false,
  recipient,
  recipientFirstName,
  target = 'article',
  hold,
  unavailable,
  allowOther = true,
  balance,
  onOpenBalance,
  className,
}: TipControlProps) {
  // Only a confirmed refusal reads "not charged"; any other coded failure
  // is checking. The outcome table is not in the page's first load: the
  // money layer that reports a failure has loaded it, else the control
  // loads it with the first coded failure, reading as checking until then.
  const [outcomeOf, setOutcomeOf] = useState<
    ((code: string) => TipOutcome) | null
  >(loadedOutcomes)
  const coded = given.phase === 'failed' && given.code !== undefined
  useEffect(() => {
    if (!coded || outcomeOf) return
    let current = true
    void import('../money/tipOutcome').then((table) => {
      if (current) setOutcomeOf(() => table.tipOutcome)
    })
    return () => {
      current = false
    }
  }, [coded, outcomeOf])
  const state = phaseShown(given, outcomeOf)
  const trayId = useId()
  const noteId = useId()
  const [trayOpen, setTrayOpen] = useState(false)
  // A press on the chip before the tray's code is here asks for it and
  // opens the tray once it arrives, so the tray is never "open" with
  // nothing drawn. If it does not load, the chip is a chip again and a
  // second press asks again.
  const [trayWanted, setTrayWanted] = useState(false)
  const trayCode = Tray.useStatus()
  useEffect(() => {
    if (!trayWanted) return
    if (trayCode === 'ready') {
      setTrayWanted(false)
      setTrayOpen(true)
    } else if (trayCode === 'failed') setTrayWanted(false)
  }, [trayWanted, trayCode])
  useEffect(() => {
    const tray = preloadWhenIdle(Tray)
    const projected = preloadWhenIdle(Projected)
    return () => {
      tray()
      projected()
    }
  }, [])
  const [cancelled, setCancelled] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  // Whether focus is the control's to move: it put focus on its status or
  // its reason, or focus is inside it, and the person has not since moved
  // it out (Tab) or pressed elsewhere. Not "focus is on the body": in
  // Safari a press on plain text leaves focus there too, and the control
  // must not pull it back.
  const owned = useRef(false)
  // A press that began inside the control. Safari moves focus to the
  // nearest focusable box (the page's main) when a button that takes no
  // focus is pressed, before its click: that blur is not focus leaving.
  const pressingInside = useRef(false)
  const wasBusy = useRef(false)
  const amountButton = useRef<HTMLButtonElement>(null)
  // The chip says the amount the button sends ("$1 ▾").
  const chipAmount = buttonAmount(state, amount)
  const tipButton = useRef<HTMLButtonElement>(null)
  const status = useRef<HTMLDivElement>(null)
  const note = useRef<HTMLParagraphElement>(null)
  const previous = useRef(state.phase)
  const latch = useRef<number | null>(null)
  const holding = state.phase === 'holding'
  const busy =
    holding ||
    state.phase === 'sending' ||
    state.phase === 'checking' ||
    state.phase === 'sent' ||
    (state.phase === 'other' && state.busy)
  const stuck = state.phase === 'needs-funds' && !onAddMoney
  const inert =
    state.phase === 'offline' || Boolean(unavailable) || stuck || disabled
  const parts: ReturnType<typeof tipButtonParts> = unavailable
    ? { words: unavailable, amount: null }
    : tipButtonParts(state, amount, target, recipientFirstName ?? recipient)
  // The first word ("Tip") stays whole while the rest of them (the writer's
  // name) shorten: money.css.
  const first = parts.words.split(' ', 1)[0]!
  const noteText = tipNote(state)

  useEffect(() => watchInputModality(), [])

  // Focus follows the tip: to the status while it is held or sending, kept
  // on "Sent", to the reason on a refusal, back to the button when the
  // status leaves and focus was still the control's. Every move uses
  // preventScroll.
  useEffect(() => {
    const before = previous.current
    previous.current = state.phase
    if (before === state.phase) {
      wasBusy.current = busy
      return
    }
    releaseLatch()
    // A button that now means another action holds presses a moment.
    const hold = pressHoldAfter(state.phase, before)
    if (hold > 0) latch.current = window.setTimeout(releaseLatch, hold)
    const started = busy && !wasBusy.current
    wasBusy.current = busy
    if (busy) {
      setCancelled(false)
      // A tip starts: focus goes to its status. Held to sending to sent:
      // it follows only while it is still the control's.
      if (started) owned.current = true
      if (owned.current) focusDestination(status.current)
    } else if (state.phase === 'failed' && state.final) {
      // Said once, politely (the status below); focus on the one way on.
      owned.current = true
      focusDestination(tipButton.current)
    } else if (
      state.phase === 'failed' ||
      state.phase === 'found' ||
      state.phase === 'unconfirmed'
    ) {
      owned.current = true
      focusDestination(note.current)
    } else if (
      state.phase === 'idle' &&
      owned.current &&
      !root.current?.contains(document.activeElement)
    ) {
      tipButton.current?.focus({ preventScroll: true })
    }
    // `busy` follows the phase; listing the phase is enough.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.phase])
  useEffect(() => {
    if (busy) {
      setTrayOpen(false)
      setTrayWanted(false)
    }
  }, [busy])
  useEffect(() => () => releaseLatch(), [])
  useEffect(() => {
    // A press anywhere else takes focus back from the control.
    const onDown = (event: PointerEvent) => {
      const inside = Boolean(root.current?.contains(event.target as Node))
      pressingInside.current = inside
      if (!inside) owned.current = false
    }
    // Cleared after the press's click has run.
    const onEnd = () => {
      window.setTimeout(() => {
        pressingInside.current = false
      }, 0)
    }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('click', onEnd, true)
    document.addEventListener('pointercancel', onEnd, true)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('click', onEnd, true)
      document.removeEventListener('pointercancel', onEnd, true)
    }
  }, [])

  // Escape ends a hold while focus is in the control (the hold puts it on
  // the status); elsewhere Escape belongs to whatever has focus.
  const holdRef = useRef(hold)
  const hasHold = Boolean(hold)
  useEffect(() => {
    holdRef.current = hold
  })
  useEffect(() => {
    if (!holding || !hasHold) return
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat) return
      if (!root.current?.contains(document.activeElement)) return
      event.preventDefault()
      setCancelled(true)
      holdRef.current?.onCancel()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [holding, hasHold])

  function releaseLatch() {
    if (latch.current !== null) window.clearTimeout(latch.current)
    latch.current = null
  }

  // One tip per press: a second press before the phase moves is ignored.
  const press = () => {
    if (busy || inert || latch.current !== null) return
    setCancelled(false)
    if (state.phase === 'needs-funds') {
      onAddMoney?.()
      return
    }
    // A refusal no retry can change: the one button leaves it, and sends
    // nothing (Keep reading).
    if (state.phase === 'failed' && state.final) {
      onNotNow?.()
      return
    }
    // Could not be confirmed: the main button opens Balance, never a tip.
    if (state.phase === 'unconfirmed') {
      ;(onShowBalance ?? onOpenBalance)?.()
      return
    }
    // The amount the button states is the one a press sends.
    const sending = buttonAmount(state, amount)
    if (!sending) {
      // Nothing to send: the tray opens to choose one.
      setTrayOpen(true)
      return
    }
    latch.current = window.setTimeout(releaseLatch, PRESS_LATCH_MS)
    onTip(sending)
  }

  const closeTray = (returnFocus: boolean) => {
    setTrayOpen(false)
    // Back to the amount control without moving the page.
    if (returnFocus) amountButton.current?.focus({ preventScroll: true })
  }

  const face = (
    <>
      {holding && hold ? (
        <span
          key={hold.restartKey ?? 0}
          className="qt-tip__countdown"
          aria-hidden="true"
        />
      ) : null}
      <span className="qt-tip__nib" aria-hidden="true">
        {state.phase === 'sending' ||
        state.phase === 'checking' ||
        (state.phase === 'other' && state.busy) ? (
          <Spinner />
        ) : state.phase === 'sent' ? (
          <Icon icon={DoneIcon} size={20} />
        ) : (
          <Icon icon={TipIcon} size={20} />
        )}
      </span>
      <span className="qt-tip__label">
        <span className="qt-tip__words">
          <span className="qt-tip__first">{first}</span>
          {first.length < parts.words.length ? (
            <span className="qt-tip__rest">
              <span>{parts.words.slice(first.length)}</span>
            </span>
          ) : null}
        </span>{' '}
        {parts.amount ? (
          <span className="qt-tip__amount">{parts.amount}</span>
        ) : null}
      </span>
      {state.phase === 'other' && state.detail ? (
        <span className="qt-tip__detail">{state.detail}</span>
      ) : null}
    </>
  )

  return (
    <div
      ref={root}
      className={cx('qt-tip', className)}
      role="group"
      aria-label={`Tip ${recipient}`}
      data-phase={unavailable ? 'unavailable' : state.phase}
      data-target={target}
      onFocus={() => {
        owned.current = true
      }}
      onBlur={(event) => {
        if (pressingInside.current) return
        const outside =
          event.relatedTarget !== null &&
          !event.currentTarget.contains(event.relatedTarget)
        // Moved out (Tab, or a press on another control): not ours now.
        if (outside) owned.current = false
        // Focus left the control and its tray: the tray closes.
        if (trayOpen && !event.currentTarget.contains(event.relatedTarget))
          setTrayOpen(false)
      }}
    >
      {noteText ? (
        <p className="qt-tip__note" id={noteId} ref={note} tabIndex={-1}>
          {noteText}
        </p>
      ) : null}
      {trayOpen ? (
        <Tray.Part
          id={trayId}
          amounts={amounts}
          value={amount}
          allowOther={allowOther}
          balance={balance}
          onOpenBalance={onOpenBalance}
          onChange={onAmountChange}
          onClose={closeTray}
          anchor={amountButton}
        />
      ) : null}
      <div className="qt-tip__bar">
        {holding && hold ? (
          <button
            type="button"
            className="qt-tip__round"
            data-variant="plain"
            onKeyDown={refuseRepeat}
            onClick={() => {
              setCancelled(true)
              hold.onCancel()
            }}
          >
            Cancel
          </button>
        ) : null}
        {!unavailable && !disabled && !busy && amountChoosable(state) ? (
          <button
            ref={amountButton}
            type="button"
            className="qt-tip__chip"
            // The amount the button sends, and that it changes it.
            aria-label={
              chipAmount
                ? `Change amount, ${spokenValue(chipAmount) ?? chipAmount.display}`
                : 'Change amount'
            }
            aria-expanded={trayOpen}
            aria-controls={trayOpen ? trayId : undefined}
            onPointerEnter={Tray.preload}
            onTouchStart={Tray.preload}
            onFocus={Tray.preload}
            aria-busy={trayWanted || undefined}
            onClick={() => {
              if (trayOpen) setTrayOpen(false)
              else if (Tray.status() === 'ready') setTrayOpen(true)
              else {
                setTrayWanted(true)
                Tray.preload()
              }
            }}
            onKeyDown={(event) => {
              // A held Enter would open and close the tray at key-repeat
              // rate (Enter on an amount closes it onto this button).
              refuseRepeat(event)
              if (event.key === 'Escape' && trayOpen) {
                event.preventDefault()
                setTrayOpen(false)
              }
            }}
          >
            <span className="qt-tip__chip-amount">
              {chipAmount ? labelAmount(chipAmount) : 'Amount'}
            </span>
            <Icon icon={ExpandIcon} size={16} />
          </button>
        ) : null}
        {busy ? (
          <div
            ref={status}
            className="qt-tip__button"
            data-status=""
            tabIndex={-1}
          >
            {face}
            {holding ? (
              <span className="qt-visually-hidden">
                {hold
                  ? ` to ${recipient}. Cancel stops it.`
                  : ` to ${recipient}`}
              </span>
            ) : state.phase === 'sent' ? (
              <span className="qt-visually-hidden"> to {recipient}</span>
            ) : null}
            {holding && hold?.projected ? (
              <Projected.Part {...hold.projected} />
            ) : null}
          </div>
        ) : (
          <button
            ref={tipButton}
            type="button"
            className="qt-tip__button"
            data-focus-main=""
            // "Try again $1" drawn, "Try again: tip $1" heard.
            data-retry={parts.heard ? '' : undefined}
            aria-label={parts.heard}
            aria-disabled={inert || undefined}
            // A final refusal's note is said once, by the status below.
            aria-describedby={
              noteText && !(state.phase === 'failed' && state.final)
                ? noteId
                : undefined
            }
            data-early-tip={earlyPress}
            data-disabled={disabled || undefined}
            onKeyDown={refuseRepeat}
            onClick={press}
          >
            {face}
          </button>
        )}
        {state.phase === 'unconfirmed' && onTipAgain ? (
          <button
            type="button"
            className="qt-tip__again"
            onKeyDown={refuseRepeat}
            onClick={() => {
              if (latch.current !== null) return
              latch.current = window.setTimeout(releaseLatch, PRESS_LATCH_MS)
              onTipAgain()
            }}
          >
            {`Tip ${labelAmount(buttonAmount(state, amount) ?? state.amount)} again`}
          </button>
        ) : null}
        {holding && hold ? (
          <button
            type="button"
            className="qt-tip__round"
            data-variant="plain"
            aria-label={
              hold?.addOneBlocked
                ? `Add $1. Not now: ${hold.addOneBlocked}`
                : 'Add $1'
            }
            aria-disabled={hold?.addOneBlocked ? true : undefined}
            onKeyDown={refuseRepeat}
            onClick={() => {
              if (!hold?.addOneBlocked) hold?.onAddOne()
            }}
          >
            +$1
          </button>
        ) : null}
        {state.phase === 'failed' && !state.final && onNotNow ? (
          <button
            type="button"
            className="qt-tip__round"
            data-variant="plain"
            onKeyDown={refuseRepeat}
            onClick={onNotNow}
          >
            Not now
          </button>
        ) : null}
      </div>
      <span className="qt-visually-hidden" role="status">
        {cancelled && !busy
          ? HOLD_CANCELLED
          : state.phase === 'failed' && state.final
            ? (noteText ?? '')
            : ''}
      </span>
    </div>
  )
}
