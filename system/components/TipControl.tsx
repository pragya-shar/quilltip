'use client'

import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { cx } from '../cx'
import { focusDestination, watchInputModality } from '../inputModality'
import { DoneIcon, FailIcon } from '../icons'
import type { MoneyValue } from '../money/figure'
import {
  amountChoosable,
  buttonAmount,
  phaseUntilKnown,
  pressHoldAfter,
  quickPicks,
  tipButtonParts,
  type TipControlPhase,
  type TipRefusal,
} from '../money/tip'
import { loadedOutcomes } from '../money/outcomeRegistry'
import { AmountPicks } from './AmountPicks'
import { Icon } from './Icon'
import { Spinner } from './Spinner'
import { TipButtonFace } from './TipButtonFace'

export type TipControlProps = {
  /** `useTip(...).state` from hooks/payments, as it is: a `failed` phase
   * with a code is drawn by the code's outcome (`phaseShown`). */
  state: TipControlPhase
  /** The amount the button states and sends. Null when none fits. */
  amount: MoneyValue | null
  /** The amounts within every limit; the control shows its quick picks. */
  amounts: readonly MoneyValue[]
  /** False until a choice can be taken: the picks show and take no press. */
  choosing?: boolean
  onAmountChange: (cents: number) => void
  /** Sends the chosen amount, or retries after a failure: the amount is
   * the one the button states (`buttonAmount`). */
  onTip: (amount: MoneyValue) => void
  /** The amount (cents) a press made before the page scripts run may be
   * held for (shell/earlyTip.ts): rendered as `data-early-tip` on the
   * button. Only for the first paint; the caller stops passing it once it
   * has taken any such press. */
  earlyPress?: number
  /** After a tip that could not be confirmed here: the main button opens
   * Balance with this. */
  onShowBalance?: () => void
  /** Opens the add-money sheet when the balance is short. */
  onAddMoney?: () => void
  /** Why a refused tip was refused, and the button's words when trying the
   * same tip again cannot help. Without it: "did not go through", and Try
   * again. */
  refusal?: TipRefusal | null
  /** Leaves a refusal that trying again cannot change. */
  onLeave?: () => void
  /** Draws the idle button with its label, but it takes no press and the
   * amounts are away: for the rest of a page view after a refusal no
   * retry can change, while the page says why in its own place. */
  disabled?: boolean
  /** A press is taken and waits for the page's money code: the button is
   * drawn pressed and reads busy, its words and amount as they were. */
  taken?: boolean
  /** The writer's full name, for what a screen reader hears. */
  recipient: string
  /** The name on the button ("Tip Tomás $1"); the first word of
   * `recipient` by default. Empty: "Tip the writer $1". */
  recipientFirstName?: string
  /** passage: a line is chosen and the button says "Tip this line". */
  target?: 'article' | 'passage'
  /** Why this reader cannot tip here now, in a few words. Hides the amount. */
  unavailable?: string | null
  /**
   * A tip for this same choice and amount, made before (on another device,
   * or here before a reload). `checking`: it has no outcome yet, and the
   * button reads as a tip being checked; `said` is what the status says for
   * it. `sent`: it was just accepted, and the button reads Sent. Either way
   * the button takes no press, and is named by the words it shows. The
   * amounts stay: another amount is another tip.
   */
  earlier?: { face: 'checking' | 'sent'; said: string | null } | null
  className?: string
}

/** A held key repeats its keydown; Enter on a button clicks each time. */
function refuseRepeat(event: KeyboardEvent<HTMLElement>) {
  if (event.repeat) event.preventDefault()
}

/** How long a press waits for the phase to change before another counts. */
const PRESS_LATCH_MS = 1000

/**
 * The main action: a labelled button that states the amount
 * ("Tip Tomás $1", "Tip this line $1"), with the quick amounts in view
 * beside it; choosing one never sends. One button stays mounted from idle
 * to sent, so focus is never lost: while a tip is on its way it is busy and
 * takes no press. A refusal puts its reason above, moves focus to it, and
 * leaves the button as the one next action. Focus never depends on the
 * pressed button keeping it (Safari does not focus a button on click). No
 * Undo. A held key or a double press asks for one tip: a repeated key is
 * refused, and a press waits for the phase to change.
 */
export function TipControl({
  state: given,
  amount,
  amounts,
  choosing = true,
  onAmountChange,
  onTip,
  earlyPress,
  onShowBalance,
  onAddMoney,
  refusal,
  onLeave,
  disabled = false,
  taken = false,
  recipient,
  recipientFirstName,
  target = 'article',
  unavailable,
  earlier: earlierTip,
  className,
}: TipControlProps) {
  // Only a confirmed refusal reads "not charged"; any other coded failure
  // is checking. The outcome table and the words for a refusal are not in the
  // page's first load: the money layer that reports a phase with words of its
  // own has loaded them, else the control loads them with the first such
  // phase. Until then it reads as checking and takes no press.
  const [, setArrived] = useState(false)
  // Read at each draw: they may have come since the control was mounted.
  const outcomes = loadedOutcomes()
  const held = phaseUntilKnown(given, amount)
  const waiting = !outcomes && held !== given
  useEffect(() => {
    if (!waiting) return
    let current = true
    void import('../money/tipOutcome').then(
      () => {
        if (current) setArrived(true)
      },
      // They did not come: it goes on reading as checking.
      () => {}
    )
    return () => {
      current = false
    }
  }, [waiting])
  const state = outcomes ? outcomes.shown(given) : held
  const noteId = useId()
  const root = useRef<HTMLDivElement>(null)
  // Whether focus is the control's to move: it put focus on its button or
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
  const tipButton = useRef<HTMLButtonElement>(null)
  const note = useRef<HTMLParagraphElement>(null)
  const previous = useRef(state.phase)
  const latch = useRef<number | null>(null)
  const sending = state.phase === 'sending'
  const working =
    sending ||
    state.phase === 'checking' ||
    (state.phase === 'other' && state.busy)
  const busy = working || state.phase === 'sent'
  const stuck = state.phase === 'needs-funds' && !onAddMoney
  const picks = quickPicks(amounts)
  const stated = buttonAmount(state, amount)
  // Only over the usual button: a tip of this control's own, a refusal or
  // a reason tipping is off each keep their own words.
  const earlier =
    state.phase === 'idle' && stated && !unavailable && !disabled
      ? earlierTip || null
      : null
  const earlierChecking = earlier?.face === 'checking'
  const inert =
    state.phase === 'offline' ||
    Boolean(unavailable) ||
    Boolean(earlier) ||
    stuck ||
    disabled
  const refused = state.phase === 'failed'
  // A refusal the same tip would meet again: the button leaves it.
  const leaves = refused && (state.final || refusal?.leave)
  const parts: ReturnType<typeof tipButtonParts> = unavailable
    ? { words: unavailable, amount: null }
    : earlier && stated
      ? tipButtonParts({ phase: earlier.face, amount: stated }, amount, target)
      : refused && !state.final && refusal?.leave
        ? { words: refusal.leave, amount: null }
        : tipButtonParts(
            state,
            amount,
            target,
            recipientFirstName ?? recipient,
            refused ? refusal?.again : undefined
          )
  const noteText =
    refused && !state.final && refusal
      ? refusal.words
      : (outcomes?.note(state) ?? null)
  // The picks stay, dimmed, while the tip is sent, so the button keeps its
  // place under the finger.
  const choice =
    !unavailable &&
    !disabled &&
    picks.some((pick) => pick.cents !== stated?.cents)
  const showPicks =
    choice && (amountChoosable(state) || sending || state.phase === 'sent')

  useEffect(() => watchInputModality(), [])

  // Focus follows the tip: on its button while it is on its way, to the
  // reason on a refusal. Every move uses preventScroll.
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
      // A tip starts: focus goes to its button. On from there it follows
      // only while it is still the control's.
      if (started) owned.current = true
      if (owned.current) focusDestination(tipButton.current)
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

  function releaseLatch() {
    if (latch.current !== null) window.clearTimeout(latch.current)
    latch.current = null
  }

  // One tip per press: a second press before the phase moves is ignored.
  const press = () => {
    if (busy || inert || latch.current !== null) return
    if (state.phase === 'needs-funds') {
      onAddMoney?.()
      return
    }
    // A refusal the same tip would meet again: the one button leaves it,
    // and sends nothing.
    if (leaves) {
      onLeave?.()
      return
    }
    // Could not be confirmed: the main button opens Balance, never a tip.
    if (state.phase === 'unconfirmed') {
      onShowBalance?.()
      return
    }
    // The amount the button states is the one a press sends.
    if (!stated) {
      // Nothing to send: the amounts ask for one.
      root.current?.querySelector('input')?.focus({ preventScroll: true })
      return
    }
    latch.current = window.setTimeout(releaseLatch, PRESS_LATCH_MS)
    onTip(stated)
  }

  return (
    <div
      ref={root}
      className={cx('qt-tip', className)}
      role="group"
      aria-label={`Tip ${recipient}`}
      data-phase={unavailable ? 'unavailable' : state.phase}
      data-target={target}
      // The picks leave while the tip is checked. Where they have a row of
      // their own a bar may keep its room, from before they leave: WebKit
      // lays the page out once with a change's new content and its old
      // styles (read.css).
      data-picks-room={(choice && (showPicks || working)) || undefined}
      onFocus={() => {
        owned.current = true
      }}
      onBlur={(event) => {
        if (pressingInside.current) return
        // Moved out (Tab, or a press on another control): not ours now.
        if (
          event.relatedTarget !== null &&
          !event.currentTarget.contains(event.relatedTarget)
        )
          owned.current = false
      }}
    >
      {noteText ? (
        <p className="qt-tip__note" id={noteId} ref={note} tabIndex={-1}>
          {refused ? <Icon icon={FailIcon} size={20} /> : null}
          <span>{noteText}</span>
        </p>
      ) : null}
      <div className="qt-tip__bar">
        {showPicks ? (
          <AmountPicks
            picks={picks}
            value={stated}
            disabled={!choosing || busy}
            onChange={onAmountChange}
          />
        ) : null}
        <button
          ref={tipButton}
          type="button"
          className="qt-tip__button"
          // Safari's Tab passes over a button that does not say it is a stop.
          tabIndex={0}
          data-focus-main=""
          data-status={busy ? '' : undefined}
          aria-busy={working || taken || earlierChecking || undefined}
          // "Try again $1" drawn, "Try again: tip $1" heard.
          aria-label={parts.heard}
          aria-disabled={inert || busy || undefined}
          // A final refusal's note is said once, by the status below.
          aria-describedby={
            noteText && !(refused && state.final) ? noteId : undefined
          }
          data-early-tip={earlyPress}
          data-disabled={disabled || undefined}
          onKeyDown={refuseRepeat}
          onClick={press}
        >
          <TipButtonFace
            words={parts.words}
            amount={parts.amount}
            mark={
              state.phase === 'checking' || earlierChecking ? (
                <Spinner />
              ) : state.phase === 'sent' || earlier ? (
                <Icon icon={DoneIcon} size={20} />
              ) : parts.amount ? undefined : null
            }
          />
          {state.phase === 'other' && state.detail ? (
            <span className="qt-tip__detail">{state.detail}</span>
          ) : null}
        </button>
      </div>
      {/* The button's new words are not read by focus alone: it had it. */}
      <span className="qt-visually-hidden" role="status">
        {refused && state.final
          ? (noteText ?? '')
          : working
            ? `${parts.words}${parts.amount ? ` ${parts.amount}` : ''}`
            : earlierChecking
              ? (earlier?.said ?? '')
              : ''}
      </span>
    </div>
  )
}
