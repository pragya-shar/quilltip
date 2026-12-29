'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/system/components/Button'
import type { RegistrationState, TipsState } from '@/lib/drafts/tipsRegistrar'
import {
  ACCOUNT_SLOW_MS,
  OFFLINE_AFTER_MS,
  passkeyTipsFoot,
  passkeyTipsView,
  type PasskeyStage,
} from '@/lib/drafts/passkeyTips'
import { PASSKEY_HINT_MS } from '@/lib/passkey/promptWait'
import { useFreshAction } from '@/hooks/addMoney/useFreshAction'
import { useSettlingPresses } from '@/hooks/write/useSettlingPresses'
import {
  useTurnOnTips,
  useWriterPasskeyAvailability,
} from '@/hooks/write/passkeyTips'

/**
 * The tips block for a passkey writer (lib/drafts/passkeyTips): the
 * account opening, tips off with one Turn on tips, the one passkey approval,
 * checking, on; and every way it can stop, with the article published
 * throughout. Nothing is asked of the server until the writer presses Turn
 * on tips; the second press, Approve with passkey, opens the passkey prompt
 * from the tap itself, with nothing awaited first.
 */
export function PasskeyTips({
  articleId,
  title,
  stage,
  retryAccount,
  registration,
  recorded,
}: {
  articleId: string
  /** The article's registration state, as the Tips step reads it. */
  registration: RegistrationState | null | undefined
  /** Where the account's record says the request stands, with the
   * request's own record (`tipsState`), as the Tips step reads it. */
  recorded: TipsState['kind']
  title: string
  stage: PasskeyStage
  retryAccount: () => Promise<boolean>
}) {
  const availability = useWriterPasskeyAvailability()
  // The article as published, checked against this block's article, the
  // signed-in writer and this title; and whether this page can sign for the
  // account at all (`closed`: not available, nothing loads).
  const tips = useTurnOnTips({
    articleId,
    title,
    enabled: availability?.turnOnTips === true && stage === 'ready',
  })

  // An account that is still opening past ACCOUNT_SLOW_MS is said to be
  // slow; counted from when this block first saw it opening.
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (stage !== 'setting-up') {
      setSlow(false)
      return
    }
    const timer = setTimeout(() => setSlow(true), ACCOUNT_SLOW_MS)
    return () => clearTimeout(timer)
  }, [stage])
  // A held request whose passkey prompt ended unused (closed, timed out or
  // refused by the browser), whichever press opened it: the only way from
  // approving back to ready. Said until the state moves on.
  const [shown, setShown] = useState(tips.state)
  const [cancelled, setCancelled] = useState(false)
  if (shown !== tips.state) {
    setShown(tips.state)
    setCancelled(shown === 'approving' && tips.state === 'ready')
  }
  // Waiting for an answer past OFFLINE_AFTER_MS with no connection: said
  // plainly, and the block comes back by itself with the connection. That
  // is the request being prepared, or one sent being confirmed (the page's
  // own, or after a reload the account's record of it).
  const waiting =
    tips.state === 'loading' ||
    tips.state === 'checking' ||
    tips.state === 'sending' ||
    tips.state === 'confirming' ||
    (tips.state === 'idle' &&
      (recorded === 'confirming' || recorded === 'loading'))
  const [late, setLate] = useState(false)
  useEffect(() => {
    if (!waiting) {
      setLate(false)
      return
    }
    const timer = setTimeout(() => setLate(true), OFFLINE_AFTER_MS)
    return () => clearTimeout(timer)
  }, [waiting])
  // The passkey prompt, open past PASSKEY_HINT_MS with no answer.
  const approving = tips.state === 'approving'
  const [unanswered, setUnanswered] = useState(false)
  useEffect(() => {
    if (!approving) return
    const timer = setTimeout(() => setUnanswered(true), PASSKEY_HINT_MS)
    return () => {
      clearTimeout(timer)
      setUnanswered(false)
    }
  }, [approving])
  const [retryRefused, setRetryRefused] = useState(false)
  const [retrying, setRetrying] = useState(false)

  const view = passkeyTipsView({
    stage,
    availability,
    registration,
    tips: tips.state,
    title,
    slow,
    retryRefused,
    closed: tips.closed === true,
    article: tips.article,
    offline: waiting && late && !tips.connected,
    recorded,
    cancelled,
    unanswered,
  })
  // A second tap never presses what the answer put in the first one's place.
  const settle = useSettlingPresses<HTMLDivElement>(tips.state)
  // The request becomes ready by itself, some time after the press that
  // prepared it, and the same button then opens the passkey prompt: a press
  // that was on its way does not open it. Cancel and the presses that only
  // prepare are never held by this.
  const fresh = useFreshAction<HTMLButtonElement & HTMLAnchorElement>(
    view?.action?.kind === 'turn-on' &&
      !view.action.waits &&
      !view.busy &&
      !retrying
      ? `passkey-tips|${articleId}`
      : null
  )
  // While the passkey is asked for again, keep the earlier line's room and
  // button label so nothing moves up under a second tap.
  const [lastWords, setLastWords] = useState<string | null>(null)
  const [heldWords, setHeldWords] = useState<string | null>(null)
  const [lastLabel, setLastLabel] = useState<string | null>(null)
  const [heldLabel, setHeldLabel] = useState<string | null>(null)
  if (tips.state !== 'approving') {
    if (heldWords !== null) setHeldWords(null)
    if (heldLabel !== null) setHeldLabel(null)
    if (view?.words && view.words !== lastWords) setLastWords(view.words)
    const readyLabel =
      view?.action?.kind === 'turn-on' && !view.action.waits
        ? view.action.label
        : null
    if (readyLabel !== lastLabel) setLastLabel(readyLabel)
  } else {
    if (heldWords === null && lastWords !== null) setHeldWords(lastWords)
    if (heldLabel === null && lastLabel !== null) setHeldLabel(lastLabel)
  }
  if (!view || view.words === null) return null
  const foot = passkeyTipsFoot(view)

  const press = () => {
    const action = view.action
    if (!action) return
    switch (action.kind) {
      case 'turn-on':
        // From the tap, synchronously: the prompt needs nothing awaited.
        if (!action.waits) tips.run()
        return
      case 'cancel':
        tips.cancel()
        return
      case 'retry':
        tips.retry()
        return
      case 'retry-account':
        if (retrying) return
        setRetrying(true)
        void retryAccount().then((ok) => {
          setRetrying(false)
          if (!ok) setRetryRefused(true)
        })
        return
    }
  }

  return (
    <>
      <div ref={settle} className="qt-write-publish__rows">
        <div className="qt-write-publish__row" aria-live="polite">
          <span className="qt-write-publish__row-title">Tips</span>
          <span className="qt-write-publish__row-text qt-write-publish__row-room">
            <span>{view.words}</span>
            {heldWords ? (
              <span
                className="qt-write-details__room"
                aria-hidden="true"
                data-words={heldWords}
              />
            ) : null}
          </span>
        </div>
      </div>
      {/* The share, or the offer to turn tips on, with the network it is on. */}
      {foot ? <p className="qt-write-publish__note">{foot}</p> : null}
      {view.action || view.busy ? (
        <div className="qt-write-publish__actions">
          <Button
            variant="secondary"
            size="l"
            block
            loading={view.busy || retrying}
            unavailable={view.action?.kind === 'turn-on' && view.action.waits}
            ref={fresh}
            onClick={press}
          >
            {view.action?.label ??
              (tips.state === 'approving' && heldLabel
                ? heldLabel
                : 'Turn on tips')}
          </Button>
        </div>
      ) : null}
    </>
  )
}
