'use client'

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/system/components/Button'
import { Icon } from '@/system/components/Icon'
import { Spinner } from '@/system/components/Spinner'
import { DoneIcon } from '@/system/icons'
import { showToast } from '@/system/toast'
import { formatMoney } from '@/lib/payments/money'
import type { Money } from '@/lib/payments/types'
import { consentFigures, limitCents } from '@/lib/addMoney/consent'
import { quickTipsOperation } from '@/lib/addMoney/operation'
import { isSender, readerChanged } from '@/lib/addMoney/devices'
import {
  ADDED_WAIT_MS,
  addedInput,
  addedOutcome,
} from '@/lib/addMoney/addedOutcome'
import { useSettledReading } from '@/hooks/addMoney/useSettledReading'
import { SELF_CLOSE_HOLD_MS, holdPresses } from '@/system/pressGuard'
import { needsNewRequest } from '@/lib/addMoney/freshness'
import { failureView, type FailureView } from '@/lib/addMoney/failures'
import {
  ReaderChanged,
  approveFor,
  followedAt,
  nobodyHere,
  prepareFor,
  submitOrRefused,
  type ReaderRequest,
} from '@/lib/addMoney/requestReader'
import { quickTipsVariant, type QuickTipsVariant } from '@/lib/addMoney/plan'
import {
  StepError,
  type AddMoneyServices,
  type Reading,
  type StepFailure,
  type WalletConnection,
  type WalletRow,
} from '@/lib/addMoney/services'
import {
  BEFORE_REVIEW_SLOW,
  REQUEST_SET_UP_NOTHING,
  QUICK_TIPS_DEFINITION,
  LEDGER_FINE_PRINT,
  TURN_OFF_LATER,
  balanceQuickTipsLine,
  feeRow,
  feeSpoken,
  fromRow,
  networkName,
  quickTipsSignsLine,
  quickTipsSigningLine,
  whyLine,
} from '@/lib/addMoney/words'
import { useReaderChange } from '@/hooks/addMoney/useReaderChange'
import { useSettlingPresses } from '@/hooks/addMoney/useSettlingPresses'
import { SLOW_MS, useSlow } from '@/hooks/addMoney/useSlow'
import { useWentThrough } from '@/hooks/addMoney/useWentThrough'
import { useStepFocus } from '@/hooks/addMoney/useStepFocus'
import { AskButton } from './AskButton'
import { Rows } from './Rows'
import { SignedOutBody } from './SignedOutBody'
import { WalletChoice } from './WalletChoice'
import { HeldProblem } from './HeldProblem'
import { usedLine } from './QuickTipsPanel'

type Step =
  | { at: 'checking' }
  | { at: 'review'; prepared: ReaderRequest; preparedAt: number }
  | { at: 'wallets'; pendingId: string | null }
  | { at: 'signing'; prepared: ReaderRequest }
  | {
      at: 'setting-up'
      prepared: ReaderRequest
      slow: boolean
      /** This request's own confirmation; Done waits for it. */
      polled?: 'SUCCESS' | null
      /** The reader and wallet it was sent for. */
      sender: { userId: string | null; address: string }
      /** The wait for this device after the confirmation is over. */
      late: boolean
    }
  | { at: 'no-wallet' }
  /** No usable price: no cap can be stated in dollars. */
  | { at: 'paused' }
  /** A set-up this browser sent is being confirmed: nothing to ask. */
  | { at: 'confirming' }
  | { at: 'problem'; view: FailureView }

/**
 * Set up or renew quick tips on this device: one wallet approval that
 * sends no money and does not send the tip. After it is confirmed the
 * reader is back on the line, and the tip is its own tap.
 */
export function QuickTipsFlow({
  services,
  heading,
  tip,
  limitReached,
  close,
}: {
  services: AddMoneyServices
  /** "Set up quick tips on this device", or Renew. A browser that cannot
   * keep quick tips is offered no set-up, and no heading of its own. */
  heading: string
  /** The tip the reader wanted, when a tip opened the sheet. */
  tip: Money | null
  limitReached: boolean
  close: () => void
}) {
  const reading = services.useReading()
  // This device's quick tips as last read (`settleReading`).
  const known = useSettledReading(reading)
  const [step, setStep] = useState<Step>({ at: 'checking' })
  const [connection, setConnection] = useState<WalletConnection | null>(() =>
    services.connection()
  )
  const [variant, setVariant] = useState<QuickTipsVariant | null>(null)
  // Leaving ends every step; a Cancel ends the current request only.
  const left = useRef(false)
  const attempt = useRef(0)
  const isCurrent = (n: number) => !left.current && attempt.current === n
  const made = useRef(false)
  const message = useRef<HTMLDivElement>(null)
  const nobody = nobodyHere(reading)
  const checkingSlow = useSlow(step.at === 'checking' && !nobody)
  const settle = useSettlingPresses<HTMLDivElement>(
    step.at,
    undefined,
    checkingSlow
  )
  const wentThrough = useWentThrough(services)
  // The review to return to after a wallet connects, with the time it was
  // prepared: connecting does not make an old request new.
  const lastReview = useRef<{
    prepared: ReaderRequest
    preparedAt: number
  } | null>(null)
  // Another account, or another wallet, before anything is sent: the
  // request was not theirs. It ends as after a Cancel, also with the wallet
  // open, and this device is checked again for whoever is signed in now.
  // With no wallet linked the sheet ends, as it does for another reader once
  // the request is sent. With nobody signed in it says so.
  const [limit, setLimit] = useState(limitReached)
  const [noKey, setNoKey] = useState(false)
  const restart = useCallback(
    (now: Pick<Reading, 'userId' | 'address'> | null) => {
      attempt.current++
      lastReview.current = null
      if (now?.userId && !now.address) {
        left.current = true
        close()
        return
      }
      setLimit(false)
      setNoKey(false)
      setVariant(null)
      setStep({ at: 'checking' })
    },
    [close]
  )
  useReaderChange(reading, step.at !== 'setting-up', restart)

  // Focus follows a change of state; on opening it stays on the title.
  const followed = followedAt(step)
  useStepFocus(nobody ? `signed-out-${followed}` : step.at, message)
  useEffect(() => {
    // Loaded while the review is read: the press opens the wallet at once.
    if (step.at === 'review') void services.warm()
  }, [step.at, services])
  useEffect(
    () => () => {
      left.current = true
      if (made.current) void services.disconnect()
    },
    [services]
  )

  const choseNotTo = useCallback(() => {
    close()
    if (tip) showToast({ title: REQUEST_SET_UP_NOTHING })
  }, [close, tip])

  const fail = useCallback(
    (failure: StepFailure) => {
      if (left.current) return
      if (failure.kind === 'cancelled') return choseNotTo()
      if (failure.kind === 'no-key' && failure.cause !== 'failed')
        setNoKey(true)
      const view = failureView(failure, { balance: null, verb: 'approve' })
      if (view) setStep({ at: 'problem', view })
    },
    [choseNotTo]
  )
  const asFailure = (error: unknown): StepFailure =>
    error instanceof StepError
      ? error.failure
      : { kind: 'refused', message: 'Quilltip could not prepare this.' }

  const prepare = useCallback(() => {
    if (!reading?.address) return
    // The cap is stated in dollars beside the XLM: never without a price.
    if (!reading.priceUsd) {
      setStep({ at: 'paused' })
      return
    }
    const n = ++attempt.current
    setStep({ at: 'checking' })
    prepareFor(services, quickTipsOperation(reading), {
      userId: reading.userId,
      address: reading.address,
    })
      .then((prepared) => {
        if (!isCurrent(n)) return
        const preparedAt = services.now()
        lastReview.current = { prepared, preparedAt }
        setStep({ at: 'review', prepared, preparedAt })
      })
      .catch((error) => isCurrent(n) && fail(asFailure(error)))
  }, [reading, services, fail])

  // The variant is read once, when the sheet opens: why it opened.
  useEffect(() => {
    if (step.at !== 'checking' || !reading || variant) return
    if (!reading.address || reading.device === null) return
    // This browser cannot keep a key: no set-up to offer, and no Try again.
    if (reading.device === 'storage-unavailable') {
      setStep({
        at: 'problem',
        view: {
          body: balanceQuickTipsLine({
            kind: 'unavailable',
            cause: reading.deviceCause ?? 'no-storage',
          }),
          action: 'none',
        },
      })
      return
    }
    const why = quickTipsVariant(reading.device, limit)
    setVariant(why)
    // Already sent and being confirmed: a second approval is never asked.
    if (why === 'pending') setStep({ at: 'confirming' })
    else prepare()
  }, [step.at, reading, variant, limit, prepare])

  // Once this request is confirmed, for the reader and wallet that sent
  // it, what the sheet says comes from one place (`addedOutcome`, as Add
  // money): the line, the toast, the problem, the close and the wait.
  const confirmed =
    step.at === 'setting-up' &&
    step.polled === 'SUCCESS' &&
    !!reading &&
    isSender(reading, step.sender)
  const outcome =
    step.at === 'setting-up'
      ? addedOutcome(
          addedInput({
            path: tip ? 'tip' : 'balance',
            keyOnly: true,
            publicKey: step.prepared.key!.publicKey,
            known: known ?? reading,
            needCents: null,
            receipt: confirmed,
            late: step.late,
          }),
          {
            amount: '',
            until: reading
              ? consentFigures(
                  step.prepared.key!,
                  step.prepared.clock,
                  reading.priceUsd
                ).until
              : null,
            tip: null,
          }
        )
      : null
  // The newest sent key is kept, by the order sent: the older ones retire
  // once it is listed.
  const retired = useRef(false)
  const listed =
    confirmed &&
    !!reading?.keys.some(
      (k) => k.publicKey?.toLowerCase() === step.prepared.key!.publicKey
    )
  useEffect(() => {
    if (!listed || retired.current || step.at !== 'setting-up') return
    retired.current = true
    void services.retireAfterBind(step.sender.address)
  }, [listed, step, services])
  const finished = useRef(false)
  useEffect(() => {
    if (!outcome || finished.current || left.current) return
    if (outcome.problem) {
      finished.current = true
      setStep({ at: 'problem', view: outcome.problem })
    } else if (outcome.closes) {
      // From a tip, the sheet closes over the same line, the line still
      // chosen and focus back on the tip button: the next press tips.
      finished.current = true
      left.current = true
      holdPresses(SELF_CLOSE_HOLD_MS, { keyboard: true })
      close()
      if (outcome.toast) showToast({ ...outcome.toast, tone: 'done' })
    }
  }, [outcome, close])
  // The wait, while the outcome can still change by itself.
  const waiting = !!outcome?.waiting
  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(
      () => setStep((s) => (s.at === 'setting-up' ? { ...s, late: true } : s)),
      ADDED_WAIT_MS
    )
    return () => clearTimeout(timer)
  }, [waiting])
  // Another reader signed in while quick tips are set up: the set-up was not
  // theirs, so the sheet ends with nothing said. With nobody signed in it is
  // followed.
  useEffect(() => {
    if (step.at !== 'setting-up' || !reading?.userId || left.current) return
    if (!readerChanged(reading, step.sender)) return
    left.current = true
    close()
  }, [step, reading, close])
  useEffect(() => {
    if (step.at !== 'setting-up' || step.slow) return
    const timer = setTimeout(
      () => setStep((s) => (s.at === 'setting-up' ? { ...s, slow: true } : s)),
      SLOW_MS
    )
    return () => clearTimeout(timer)
  }, [step])

  const sign = useCallback(
    (prepared: ReaderRequest) => {
      const n = ++attempt.current
      setStep({ at: 'signing', prepared })
      approveFor(services, prepared)
        .then(async (signed) => {
          // Cancelled while the wallet was open: never sent, and its
          // reservation goes.
          if (!isCurrent(n)) return services.drop(signed)
          // A new request: its own confirmation, once.
          finished.current = false
          retired.current = false
          setStep({
            at: 'setting-up',
            prepared,
            slow: false,
            sender: prepared.reader,
            late: false,
          })
          const { maxTime } = prepared
          const { hash, refused } = await submitOrRefused(
            services,
            signed,
            prepared
          )
          setStep((s) => (s.at === 'setting-up' ? { ...s, polled: null } : s))
          // Not taken as it was sent, and it can be in all the same: the
          // network is asked before the sheet says that it set up nothing.
          const result = refused
            ? (await wentThrough({ hash, maxTime }))
              ? 'SUCCESS'
              : refused
            : await services.poll(hash, maxTime, new AbortController().signal)
          if (left.current) return
          if (result === 'FAILED') fail({ kind: 'failed' })
          else if (result === 'TIMEOUT') fail({ kind: 'expired' })
          else
            setStep((s) =>
              s.at === 'setting-up' ? { ...s, polled: 'SUCCESS' } : s
            )
        })
        .catch((error) => {
          if (!isCurrent(n)) return
          if (error instanceof ReaderChanged) return restart(null)
          fail(asFailure(error))
        })
    },
    [services, fail, restart, wentThrough]
  )

  const onPrimary = () => {
    if (step.at !== 'review') return
    // Old, or near its time bound: prepared again and shown again first.
    if (needsNewRequest(step.prepared, step.preparedAt, services.now()))
      return prepare()
    const current = services.connection()
    if (!current || current.address !== step.prepared.reader.address)
      return setStep({ at: 'wallets', pendingId: null })
    sign(step.prepared)
  }

  const choose = (row: WalletRow) => {
    setStep({ at: 'wallets', pendingId: row.id })
    const n = attempt.current
    services
      .connect(row.id)
      .then((c) => {
        if (!isCurrent(n)) return
        made.current = true
        setConnection(c)
        const review = lastReview.current
        const expected = review?.prepared.reader.address
        if (expected && c.address !== expected)
          return fail({ kind: 'wrong-account', expected, actual: c.address })
        if (review) setStep({ at: 'review', ...review })
      })
      .catch((error) => {
        // The request it was for ended meanwhile: its end says nothing.
        if (!isCurrent(n)) return
        const failure = asFailure(error)
        if (failure.kind === 'cancelled')
          setStep({ at: 'wallets', pendingId: null })
        else fail(failure)
      })
  }

  const network = networkName()
  const price = reading?.priceUsd ?? null
  const label =
    variant === 'renew' || variant === 'limit'
      ? 'Renew quick tips'
      : 'Set up quick tips'
  // Why the sheet opened. For the limit, both figures come from one read of
  // this device's key: with nothing left, the most it allows; with something
  // left, that the tip was more than, what is used of it, as the list of
  // devices says it. With no key read, or no figures, neither is said.
  let reason = variant ? whyLine(variant) : null
  if (variant === 'limit') {
    const key = reading?.keys.find((k) => k.keyId === reading.deviceKeyId)
    const { acceptedTotal: used, spendLimit: limit } = key ?? {}
    if (!used || !limit) reason = null
    else if (BigInt(used) < BigInt(limit))
      reason = `${usedLine(used, limit, price)}.`
    else {
      // By the rule a limit is stated with (`limitCents`): a limit tipped in
      // full is the limit's figure.
      const cents = limitCents(used, price)
      reason = whyLine('limit', {
        limitDollars:
          cents === null ? null : formatMoney(cents, { converted: true }),
      })
    }
  }

  let body: ReactNode = null
  if (nobody) body = <SignedOutBody followed={followed} close={close} />
  else if (step.at === 'checking') {
    body = (
      <>
        <p className="qt-add__body qt-add__status" role="status">
          <Spinner /> Checking this device.
          {checkingSlow ? ` ${BEFORE_REVIEW_SLOW}` : ''}
        </p>
        {checkingSlow ? (
          <Button variant="quiet" block onClick={close}>
            Close
          </Button>
        ) : null}
      </>
    )
  } else if (step.at === 'review' && reading?.address) {
    const consent = consentFigures(
      step.prepared.key!,
      step.prepared.clock,
      price
    )
    const feeCents = price
      ? (Number(step.prepared.fee.stroops) / 1e7) * price * 100
      : null
    body = (
      <div className="qt-add__step">
        {reason ? <p className="qt-add__body">{reason}</p> : null}
        <p className="qt-add__body">{QUICK_TIPS_DEFINITION}</p>
        <p className="qt-add__consent">
          {quickTipsSignsLine(consent.until, consent.cap)}
        </p>
        <Rows
          rows={[
            {
              label: 'Wallet',
              value: fromRow(
                connection?.address === reading.address
                  ? connection.walletName
                  : null,
                reading.address
              ),
            },
            { label: 'Until', value: consent.until },
            { label: 'Up to', value: consent.cap },
            {
              label: 'Network fee',
              // Only a wallet reader pays it, and only a wallet's prompt shows it.
              show: step.prepared.fee.paidBy === 'wallet',
              value: feeRow(
                step.prepared.fee.stroops,
                feeCents,
                step.prepared.fee.paidBy
              ),
              spoken: feeSpoken(
                step.prepared.fee.stroops,
                step.prepared.fee.paidBy,
                feeCents
              ),
            },
          ]}
        />
        <p className="qt-add__fine">{LEDGER_FINE_PRINT}</p>
        <p className="qt-add__fine">{TURN_OFF_LATER}</p>
        <div className="qt-add__actions">
          <AskButton
            asks={`review|${step.prepared.key!.spendLimit}|${step.prepared.key!.validUntil}|${reading.address}`}
            variant="primary"
            size="l"
            block
            onClick={onPrimary}
          >
            {label}
          </AskButton>
          <Button data-leaves="" variant="quiet" block onClick={choseNotTo}>
            Not now
          </Button>
        </div>
      </div>
    )
  } else if (step.at === 'wallets') {
    body = (
      <WalletChoice
        title={`Approve with your ${network} wallet`}
        load={services.wallets}
        pendingId={step.pendingId}
        onChoose={choose}
        onNoWallet={() => setStep({ at: 'no-wallet' })}
      />
    )
  } else if (step.at === 'signing') {
    body = (
      <>
        <p className="qt-add__body" role="status">
          {quickTipsSigningLine(network)}
        </p>
        <p className="qt-add__fine">Don’t see the request? Open your wallet.</p>
        <Button
          data-leaves=""
          variant="quiet"
          block
          onClick={() => {
            // This request ends; nothing is sent.
            attempt.current++
            choseNotTo()
          }}
        >
          Cancel
        </Button>
      </>
    )
  } else if (step.at === 'setting-up' && outcome?.line && !outcome.waiting) {
    // Confirmed, and nothing left to wait for: the outcome's last word.
    body = (
      <div className="qt-add__step">
        <p className="qt-add__done">
          <Icon icon={DoneIcon} size={20} /> {outcome.line}
        </p>
        <Button variant="primary" size="l" block onClick={close}>
          Done
        </Button>
      </div>
    )
  } else if (step.at === 'setting-up') {
    body = (
      <>
        <p className="qt-add__body qt-add__status" role="status">
          <Spinner />
          {/* Confirmed: what it waits for, from the outcome. Before that,
           * the network. */}
          {outcome?.line
            ? ` ${outcome.line}`
            : step.slow
              ? ' Still checking. Stellar testnet is slow right now. You can close this; tipping turns on by itself when it is confirmed.'
              : ` Setting up.${followed ? ' Waiting for Stellar testnet to confirm.' : ''}`}
        </p>
        <Button variant="secondary" block onClick={close}>
          Close
        </Button>
      </>
    )
  } else if (step.at === 'paused' || step.at === 'confirming') {
    body = (
      <>
        <p className="qt-add__body">
          {step.at === 'paused'
            ? 'Dollar amounts are not available right now, so setting up quick tips is paused. Your balance is safe.'
            : whyLine('pending', { limitDollars: null })}
        </p>
        <Button variant="primary" size="l" block onClick={close}>
          {tip ? 'Keep reading' : 'Done'}
        </Button>
      </>
    )
  } else if (step.at === 'no-wallet') {
    body = (
      <>
        <p className="qt-add__body">
          Quick tips on this phone need your wallet to approve this phone, here.
          Your balance is safe and shows on every device you sign in on. You can
          tip from the computer where your wallet is.
        </p>
        <Button variant="primary" size="l" block onClick={close}>
          {tip ? 'Keep reading' : 'Done'}
        </Button>
      </>
    )
  } else if (step.at === 'problem' && step.view.action === 'none') {
    // Nothing to try again: the sheet's own Close is the one way out.
    body = (
      <>
        <p className="qt-add__body">{step.view.body}</p>
      </>
    )
  } else if (step.at === 'problem' && step.view.retryAt !== undefined) {
    body = (
      <HeldProblem
        until={step.view.retryAt}
        onRetry={prepare}
        onCancel={close}
      />
    )
  } else if (step.at === 'problem') {
    body = (
      <>
        <p className="qt-add__body">{step.view.body}</p>
        <Button
          variant="primary"
          size="l"
          block
          onClick={() => {
            if (
              step.view.action === 'connect-again' ||
              step.view.action === 'choose-another'
            ) {
              void services.disconnect()
              setConnection(null)
              setStep({ at: 'wallets', pendingId: null })
            } else prepare()
          }}
        >
          {step.view.action === 'connect-again'
            ? 'Connect again'
            : step.view.action === 'choose-another'
              ? 'Choose another wallet'
              : 'Try again'}
        </Button>
        <Button data-leaves="" variant="quiet" block onClick={close}>
          Cancel
        </Button>
      </>
    )
  }

  return (
    <>
      {/* A browser that cannot keep quick tips is offered no set-up: the
          sheet's own title, "Quick tips", is the one heading. */}
      {reading?.device === 'storage-unavailable' || noKey ? null : (
        <h3 className="qt-add__heading">{heading}</h3>
      )}
      <div className="qt-add" ref={settle} data-step={step.at}>
        <div ref={message} className="qt-add__content">
          {body}
        </div>
      </div>
    </>
  )
}
