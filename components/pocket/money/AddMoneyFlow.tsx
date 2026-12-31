'use client'

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/system/components/Button'
import { Icon } from '@/system/components/Icon'
import { Spinner } from '@/system/components/Spinner'
import { DoneIcon } from '@/system/icons'
import { showToast } from '@/system/toast'
import { sheetStack } from '@/shell/sheetStack'
import { useKeptAnswer } from '@/shell/sheets/useKeptAnswer'
import {
  baseUnitsToCents,
  convertedMoney,
  formatMoney,
  formatTokenAmount,
} from '@/lib/payments/money'
import type { Money } from '@/lib/payments/types'
import { shortAddress } from '@/lib/payments/format'
import { amountOffer, type AmountOffer } from '@/lib/addMoney/amounts'
import {
  consentFigures,
  keyUntilDate,
  limitCents,
} from '@/lib/addMoney/consent'
import { addOperation } from '@/lib/addMoney/operation'
import { isSender, readerChanged, type Sender } from '@/lib/addMoney/devices'
import { SELF_CLOSE_HOLD_MS, holdPresses } from '@/system/pressGuard'
import { needsNewRequest, recentUntil } from '@/lib/addMoney/freshness'
import { withdrawalReady } from '@/lib/addMoney/withdrawalReady'
import { atTime } from '@/lib/scheduling/atTime'
import { useSentStart } from '@/lib/pocket/sentStart'
import { noteAddedDeposit } from '@/lib/pocket/addedDeposit'
import { failureView } from '@/lib/addMoney/failures'
import {
  ReaderChanged,
  approveFor,
  followedAt,
  nobodyHere,
  prepareFor,
  submitOrRefused,
  type ReaderRequest,
} from '@/lib/addMoney/requestReader'
import {
  addMoneyPlan,
  addQuickTipsAgainLabel,
  primaryLabel,
} from '@/lib/addMoney/plan'
import {
  StepError,
  addsMoney,
  type AddMoneyServices,
  type ChainFacts,
  type PreparedRequest,
  type StepFailure,
  type WalletConnection,
  type WalletRow,
} from '@/lib/addMoney/services'
import {
  BEFORE_REVIEW_SLOW,
  LINK_WAITING,
  LINKED_AFTER_CANCEL,
  GETTING_REQUEST_READY,
  REQUEST_ADDED_NOTHING,
  STILL_GETTING_REQUEST_READY,
  TESTNET_FOOT,
  noWalletLine,
  replacesLine,
  feeRow,
  feeSpoken,
  formatUntil,
  fromRow,
  networkName,
  noKeyReviewLine,
  signingLine,
  smallestUnitLine,
  WITHDRAWAL_UNDER_WAY,
} from '@/lib/addMoney/words'
import { useReaderChange } from '@/hooks/addMoney/useReaderChange'
import { useSettlingPresses } from '@/hooks/addMoney/useSettlingPresses'
import { SLOW_MS, useSlow } from '@/hooks/addMoney/useSlow'
import { useWentThrough } from '@/hooks/addMoney/useWentThrough'
import {
  ADDED_WAIT_MS,
  addedInput,
  addedOutcome,
} from '@/lib/addMoney/addedOutcome'
import { useSettledReading } from '@/hooks/addMoney/useSettledReading'
import { useStepFocus } from '@/hooks/addMoney/useStepFocus'
import { BALANCE_WITHDRAW_SHEET, type BalanceWithdrawProps } from '../sheetIds'
import { LargeMoney } from '../LargeMoney'
import { AmountStep } from './AmountStep'
import { AskButton } from './AskButton'
import { ReviewStep, type ReviewPress } from './ReviewStep'
import { SignedOutBody } from './SignedOutBody'
import { WalletChoice } from './WalletChoice'
import { HeldProblem } from './HeldProblem'
import { SaidOnChange } from './SaidOnChange'

type Request = {
  cents: number
  withQuickTips: boolean
}

/** The network showed a withdrawal's wait as this request was built. */
const cancelsWait = (prepared: PreparedRequest) =>
  prepared.funding != null && prepared.funding.unlockLedger !== null

/** The reader and the wallet a deposit was sent for. */

type Step =
  | {
      at: 'checking'
      /** One line to show over the amounts, once they are read. */
      note?: string
    }
  | {
      at: 'stop'
      why:
        | 'price'
        | 'paused'
        | 'full'
        | 'wallet-short'
        | 'no-wallet'
        | 'unavailable'
    }
  | {
      at: 'wallets'
      purpose: 'link' | 'sign'
      pendingId: string | null
      /** One neutral line over the choice, after a step the reader left. */
      note?: string
    }
  | { at: 'link'; connection: WalletConnection; busy: boolean }
  | { at: 'amount'; note: string | null }
  | {
      at: 'preparing'
      request: Request
      /** No answer after a while: the sheet says so and offers Close. */
      slow: boolean
    }
  | {
      at: 'review'
      request: Request
      prepared: ReaderRequest
      preparedAt: number
      busy: boolean
      /** The balance read showed a withdrawal when this request was built. */
      sawWithdrawal: boolean
    }
  | { at: 'signing'; request: Request; prepared: ReaderRequest }
  | {
      at: 'adding'
      request: Request
      prepared: ReaderRequest
      hash: string | null
      /** This request's own confirmation; Added waits for it. */
      polled?: 'SUCCESS' | null
      before: string
      slow: boolean
      /** Who sent it, from which wallet: the return to the tip is theirs. */
      sender: Sender
    }
  | {
      at: 'added'
      request: Request
      until: string | null
      /** The device key it registered, if any: "on" once it is listed. */
      publicKey: string | null
      /** What the balance could tip with before: the figure waits for it. */
      before: string
      /** The deposit's transaction: the return to a tip waits for its
       * receipt. */
      hash: string | null
      /** Stroops deposited. */
      amount: string
      /** Still confirming after a while (from a tip, the receipt waits). */
      slow: boolean
      /** This device has not read the new key after a while: it is no
       * longer said to be turning on. */
      keyLate: boolean
      sender: Sender
    }
  | { at: 'problem'; failure: StepFailure; request: Request | null }

/**
 * Add money, inside one sheet: amount, review with the fee, one wallet
 * approval, back to the tip. Every state changes in place. A top-up never
 * sends a tip. Cancelling in the wallet is the reader's choice: from a tip
 * the sheet closes over the same line with one neutral sentence; from the
 * balance it returns to the amount with that sentence.
 */
export function AddMoneyFlow({
  services,
  need,
  practice,
  close,
}: {
  services: AddMoneyServices
  /** The tip the balance could not cover, when a tip opened the sheet. */
  need: Money | null
  /** The practice money in the balance, in the dollars the balance page
   * states: the withdraw sheet opened from here names the same figure. */
  practice?: string
  close: () => void
}) {
  const reading = services.useReading()
  // A withdrawal is under way when the balance reads so, and also when this
  // tab sent its start and the balance read does not show it yet: the
  // server still reads the balance as open then, and a deposit would cancel
  // the withdrawal with no word said. Both get the same words and the same
  // explicit choice.
  const startSent = useSentStart(
    reading?.userId ?? null,
    reading?.status === 'closing'
  )
  const withdrawingRead = reading?.status === 'closing' || startSent !== null
  const withdrawingNow = useRef(withdrawingRead)
  withdrawingNow.current = withdrawingRead
  // This device's quick tips as last read (`settleReading`).
  const known = useSettledReading(reading)
  const entry = need ? 'tip' : 'balance'
  const [step, setStep] = useState<Step>({ at: 'checking' })
  // Also when the network showed a wait as the request was built: a start
  // from another tab or device that the balance read does not show yet.
  const withdrawing =
    withdrawingRead ||
    ((step.at === 'review' || step.at === 'signing') &&
      cancelsWait(step.prepared))
  const [facts, setFacts] = useState<ChainFacts | null>(null)
  const [linkedHere, setLinkedHere] = useState(false)
  const [connection, setConnection] = useState<WalletConnection | null>(() =>
    services.connection()
  )
  const madeConnection = useRef(false)
  // Leaving the sheet ends every step; a Cancel ends the current request
  // only (`attempt`), so the sheet works again at once.
  const left = useRef(false)
  const attempt = useRef(0)
  // The wallet's confirmation (step 1 of 2): which ask is the current one,
  // and the way to end it when the reader goes back.
  const linkAttempt = useRef(0)
  const linkStop = useRef<AbortController | null>(null)
  // How often the reader changed: a confirmation is one reader's own.
  const readers = useRef(0)
  const wentThrough = useWentThrough(services)
  // Where the sheet is now, for an answer that arrives later: a
  // confirmation's answer changes the sheet only while the sheet is still
  // at the wallet's confirmation.
  const stepNow = useRef(step)
  stepNow.current = step
  const isCurrent = (n: number) => !left.current && attempt.current === n
  // The review to return to after a wallet is connected for it.
  const lastReview = useRef<Extract<Step, { at: 'review' }> | null>(null)
  if (step.at === 'review') lastReview.current = step
  // Another account, nobody, or another wallet, before anything is sent:
  // the request was not theirs. It ends as after a Cancel, also with the
  // wallet open, and the sheet checks again for whoever is signed in now.
  const [practiceNow, setPracticeNow] = useState(practice)
  // Remembered only while this sheet stays open for this account: when the
  // key step fails with `no-key`, this open sheet stays on the money-only
  // path (no choice of quick tips) and drops it on `restart()`.
  const [noKeyCause, setNoKeyCause] = useState<
    'engine' | 'no-storage' | 'failed' | null
  >(null)
  const restart = useCallback(() => {
    attempt.current++
    linkAttempt.current++
    readers.current++
    linkStop.current?.abort()
    lastReview.current = null
    setPracticeNow(undefined)
    setNoKeyCause(null)
    setFacts(null)
    setLinkedHere(false)
    setStep({ at: 'checking' })
  }, [])
  useReaderChange(reading, step.at !== 'adding' && step.at !== 'added', restart)
  const message = useRef<HTMLDivElement>(null)

  // While the review is read, load what the approval needs, so the press
  // opens the wallet's window with no network wait in between.
  useEffect(() => {
    if (step.at === 'review') void services.warm()
  }, [step.at, services])

  // Focus follows a change of state; on opening it stays on the title.
  // From a tip, a confirmed deposit keeps the confirming view (and focus)
  // until the sheet closes on its receipt.
  const shown = entry === 'tip' && step.at === 'added' ? 'adding' : step.at
  const nobody = nobodyHere(reading)
  const followed = followedAt(step)
  useStepFocus(nobody ? `signed-out-${followed}` : shown, message)

  // Leaving the sheet: no further step starts, the wallet is never asked
  // after it, and a connection this sheet made and did not use goes.
  useEffect(
    () => () => {
      // A poll under way runs on: a failure it finds ends the confirming
      // state at once (its note goes), even with the sheet closed.
      left.current = true
      // A wallet still asked to confirm it is the reader's: a signature
      // that arrives now links nothing.
      linkStop.current?.abort()
      if (madeConnection.current) void services.disconnect()
    },
    [services]
  )

  // The review offers the withdrawal first only while the read behind that
  // is recent: drawn again once it is old, with nothing said of it then.
  const [, drawAgain] = useState(0)
  const ready =
    step.at === 'review' && services.signer === 'wallet'
      ? withdrawalReady(step, reading, services.now())
      : null
  const canWithdraw = ready !== null
  useEffect(() => {
    if (!canWithdraw || step.at !== 'review') return
    return atTime(
      recentUntil(step.prepared, step.preparedAt) + 1,
      () => services.now(),
      () => drawAgain((n) => n + 1)
    )
  }, [canWithdraw, step, services])

  /** The reader's withdrawal instead: this request ends, unsigned, and the
   * sheet that makes the withdrawal opens in its place. */
  const withdrawFirst = useCallback(() => {
    close()
    sheetStack.open(BALANCE_WITHDRAW_SHEET, {
      inPlace: true,
      ...(practiceNow && { practice: practiceNow }),
    } satisfies BalanceWithdrawProps)
  }, [close, practiceNow])

  const leaveForTip = useCallback(
    (sentence: string | null) => {
      close()
      if (sentence) showToast({ title: sentence })
    },
    [close]
  )

  /** The reader's choice not to go on: never an error. */
  const choseNotTo = useCallback(() => {
    if (entry === 'tip') leaveForTip(REQUEST_ADDED_NOTHING)
    // No wallet is linked yet (its confirmation was left, or the wallet
    // never answered): there are no amounts to go back to, so back to the
    // choice of a wallet.
    else if (!reading?.address)
      setStep({
        at: 'wallets',
        purpose: 'link',
        pendingId: null,
        note: REQUEST_ADDED_NOTHING,
      })
    // A wallet linked elsewhere meanwhile: what it allows is not read yet,
    // so it is read first, and the line stays over the amounts.
    else if (!facts) setStep({ at: 'checking', note: REQUEST_ADDED_NOTHING })
    else setStep({ at: 'amount', note: REQUEST_ADDED_NOTHING })
  }, [entry, leaveForTip, reading?.address, facts])

  const fail = useCallback(
    (failure: StepFailure, request: Request | null) => {
      if (left.current) return
      if (failure.kind === 'cancelled') {
        choseNotTo()
        return
      }
      setStep({ at: 'problem', failure, request })
    },
    [choseNotTo]
  )

  // Checking: the reading, then what the wallet and the contract allow.
  useEffect(() => {
    if (step.at !== 'checking' || reading === undefined) return
    // Signed out: said below, and checked again once someone is here.
    if (!reading.userId) return
    if (!reading.address) {
      setStep({ at: 'wallets', purpose: 'link', pendingId: null })
      return
    }
    let alive = true
    services
      .facts(reading.address)
      .then((f) => {
        if (!alive) return
        setFacts(f)
        setStep((s) => ({
          at: 'amount',
          note: (s.at === 'checking' && s.note) || null,
        }))
      })
      .catch(() => alive && setStep({ at: 'stop', why: 'unavailable' }))
    return () => {
      alive = false
    }
  }, [step.at, reading, services])

  // The amounts are drawn from the reading as last known, so the one the
  // reader chose stays while their sign-in is checked. What is prepared,
  // signed and sent goes by `reading`.
  const shownReading = useKeptAnswer(reading, reading !== undefined)
  const offer: AmountOffer | null =
    shownReading && facts
      ? amountOffer({
          priceUsd: shownReading.priceUsd,
          balance: shownReading.confirmed,
          limits: facts.limits,
          spendable: facts.spendable,
          needCents: need?.cents ?? null,
        })
      : null
  // What the wallet and the contract allow is still being read.
  const checking = step.at === 'checking' || (step.at === 'amount' && !offer)
  const checkingSlow = useSlow(checking && !nobody)
  const settle = useSettlingPresses<HTMLDivElement>(
    checking
      ? 'checking'
      : entry === 'tip' && step.at === 'added'
        ? 'adding'
        : step.at,
    undefined,
    checkingSlow || (step.at === 'preparing' && step.slow)
  )
  // The room the amounts are offered from: no deposit passes it.
  const maxStroops = offer?.kind === 'amounts' ? offer.maxStroops : null

  // While a withdrawal is under way tipping is paused, and adding money
  // cancels the withdrawal: money only, said on the button itself. The same
  // holds once this open sheet has learned that this browser kept no key.
  const plan =
    withdrawing || noKeyCause !== null
      ? ({ quickTipsByDefault: false, verb: 'set-up', choice: 'none' } as const)
      : addMoneyPlan({ entry, device: reading?.device ?? null })

  const prepare = useCallback(
    function run(request: Request) {
      if (!reading?.address) return
      const op = addOperation(
        reading,
        request.cents,
        request.withQuickTips,
        maxStroops
      )
      if (!op) {
        // With a price, no deposit reads back as this amount within the
        // room: refused here, and said. Never one sent short.
        if (reading.priceUsd)
          fail(
            { kind: 'refused', message: 'Quilltip could not prepare this.' },
            request
          )
        return
      }
      const n = ++attempt.current
      // The second try below is the same wait to the reader: once it said
      // that it takes long, it goes on saying so, and its Close stays.
      setStep((s) => ({
        at: 'preparing',
        request,
        slow: s.at === 'preparing' && s.slow,
      }))
      prepareFor(services, op, {
        userId: reading.userId,
        address: reading.address,
      })
        .then((prepared) => {
          if (!isCurrent(n)) return
          setStep({
            at: 'review',
            request,
            prepared,
            preparedAt: services.now(),
            busy: false,
            sawWithdrawal: withdrawingNow.current,
          })
        })
        .catch((error) => {
          if (!isCurrent(n)) return
          // Prepare again once, money only, when quick tips could not make
          // or keep a key. With `withQuickTips: false` no key is made, so a
          // second `no-key` never loops and is shown as an ordinary failure.
          if (
            error instanceof StepError &&
            error.failure.kind === 'no-key' &&
            request.withQuickTips
          ) {
            setNoKeyCause(error.failure.cause)
            run({ ...request, withQuickTips: false })
            return
          }
          fail(
            error instanceof StepError
              ? error.failure
              : {
                  kind: 'refused',
                  message: 'Quilltip could not prepare this.',
                },
            request
          )
        })
    },
    [reading, services, fail, maxStroops]
  )

  const sign = useCallback(
    (request: Request, prepared: ReaderRequest, press: ReviewPress) => {
      if (!reading) return
      const sender = prepared.reader
      const n = ++attempt.current
      setStep({ at: 'signing', request, prepared })
      approveFor(services, prepared, {
        // What the pressed button said, and nothing this page knows of
        // a withdrawal: a press on a button that does not say it cancels
        // one never agrees to cancel one.
        cancelsWithdrawal: press.cancelsWithdrawal,
      })
        .then(async (signed) => {
          // Cancelled while the wallet was open: never sent, and its
          // reservation goes.
          if (!isCurrent(n)) return services.drop(signed)
          setStep({
            at: 'adding',
            request,
            prepared,
            hash: null,
            before: reading.available,
            slow: false,
            sender,
          })
          const { maxTime } = prepared
          const { hash, refused } = await submitOrRefused(
            services,
            signed,
            prepared
          )
          // The poll starts even when the sheet closed during the send: a
          // failure it finds ends the confirming state at once.
          setStep((s) => (s.at === 'adding' ? { ...s, hash, polled: null } : s))
          // Not taken as it was sent, and it can be in all the same, sent by
          // another tab: the network is asked before the sheet says that it
          // added nothing.
          const result = refused
            ? (await wentThrough({ hash, maxTime }))
              ? 'SUCCESS'
              : refused
            : await services.poll(hash, maxTime, new AbortController().signal)
          // Also with the sheet closed: the balance outside it says the
          // deposit is confirmed, until the balance read shows it.
          // Quilltip is asked to read the network soon. Best effort.
          if (result === 'SUCCESS' && addsMoney(prepared)) services.wake?.()
          if (result === 'SUCCESS')
            noteAddedDeposit({
              ...sender,
              hash,
              amount: prepared.amount,
              cents: request.cents,
              confirmedAt: services.now(),
            })
          if (left.current) return
          if (result === 'FAILED') fail({ kind: 'failed' }, request)
          else if (result === 'TIMEOUT') fail({ kind: 'expired' }, request)
          else
            setStep((s) => (s.at === 'adding' ? { ...s, polled: result } : s))
        })
        .catch((error) => {
          if (!isCurrent(n)) return
          if (error instanceof ReaderChanged) return restart()
          fail(
            error instanceof StepError
              ? error.failure
              : {
                  kind: 'wallet-failed',
                  message: 'Your wallet reported a problem.',
                },
            request
          )
        })
    },
    [reading, services, fail, restart, wentThrough]
  )

  // A withdrawal that starts while a review with quick tips is open: the
  // request is prepared again, money only, before anything is signed. So
  // is a review built before the balance read showed the withdrawal: the
  // new request reads the wait from the network, so the button that says
  // it cancels the withdrawal names the wait that is there. Once for each
  // review (`sawWithdrawal`): the two reads can disagree for a while.
  useEffect(() => {
    if (step.at !== 'review') return
    if (
      (withdrawing && step.prepared.key) ||
      (withdrawingRead && !step.sawWithdrawal)
    )
      prepare({ ...step.request, withQuickTips: false })
  }, [step, withdrawing, withdrawingRead, prepare])

  // Added follows this request's own confirmation, by its own hash, and
  // nothing else: another deposit raising the balance is not this one.
  // The figure is the balance read back.
  useEffect(() => {
    if (step.at !== 'adding' || step.polled !== 'SUCCESS' || !reading) return
    if (!isSender(reading, step.sender)) return
    {
      // The older approvals go once a sent key is bound, the newest kept
      // (by the order sent, as the payments engine does).
      if (step.prepared.key) void services.retireAfterBind(step.sender.address)
      const until = step.prepared.key
        ? consentFigures(
            step.prepared.key,
            step.prepared.clock,
            reading.priceUsd
          ).until
        : null
      setStep({
        at: 'added',
        request: step.request,
        until,
        publicKey: step.prepared.key?.publicKey ?? null,
        before: step.before,
        hash: step.hash,
        amount: step.prepared.amount,
        sender: step.sender,
        slow: step.slow,
        keyLate: false,
      })
    }
  }, [step, reading, services])
  // Another reader signed in while a request is confirmed: it ends here with
  // nothing said; it was not theirs. With nobody signed in it is followed.
  useEffect(() => {
    if (step.at !== 'adding' && step.at !== 'added') return
    if (!reading?.userId || left.current) return
    if (!readerChanged(reading, step.sender)) return
    left.current = true
    close()
  }, [step, reading, close])
  // From a tip, the sheet closes over the same line (still chosen, nothing
  // sent, focus back on the tip button) once, and only on this deposit:
  // its own transaction, applied by the index to the balance of the reader
  // who sent it, from the wallet that approved it. A balance that moves for
  // any other reason (another deposit, a tip, another reader) is not it.
  // With quick tips, it also waits for this device to read the new key, and
  // says quick tips are on only when it is this device's working key.
  const receipt = services.useDepositReceipt(
    entry === 'tip' && step.at === 'added' ? step.hash : null
  )
  const finished = useRef(false)
  // This deposit's own receipt, for the reader and wallet that sent it.
  const receiptIn =
    entry === 'tip' &&
    step.at === 'added' &&
    !!reading &&
    !!receipt &&
    receipt.txHash === step.hash &&
    receipt.address === step.sender.address &&
    receipt.amount === step.amount &&
    isSender(reading, step.sender)
  // What the sheet says once added, from one place (`addedOutcome`): the
  // line, the toast, the close and the wait.
  const outcome =
    step.at === 'added'
      ? addedOutcome(
          addedInput({
            path: entry,
            publicKey: step.publicKey,
            known,
            needCents: need?.cents ?? null,
            receipt: receiptIn,
            late: step.keyLate,
          }),
          {
            amount: formatMoney(step.request.cents),
            until: step.until,
            tip: need ? formatMoney(need.cents, { short: true }) : null,
          }
        )
      : null
  useEffect(() => {
    if (!outcome?.closes || finished.current || left.current) return
    finished.current = true
    left.current = true
    holdPresses(SELF_CLOSE_HOLD_MS, { keyboard: true })
    close()
    if (outcome.toast) showToast({ ...outcome.toast, tone: 'done' })
  }, [outcome, close])
  // Slow once, for the whole wait: from a tip the confirming line stays
  // through the receipt, so it is said once and never said again. The wait
  // for the request is its own, and ends with the review.
  const preparing = step.at === 'preparing'
  const confirming =
    step.at === 'adding' || (step.at === 'added' && entry === 'tip')
  const slow = (preparing || confirming) && step.slow
  useEffect(() => {
    if ((!preparing && !confirming) || slow) return
    const timer = setTimeout(
      () => setStep((s) => ('slow' in s ? { ...s, slow: true } : s)),
      SLOW_MS
    )
    return () => clearTimeout(timer)
  }, [preparing, confirming, slow])
  // The wait, while the outcome can still change by itself: the same
  // function decides (`addedOutcome`).
  const waiting = !!outcome?.waiting
  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(
      () => setStep((s) => (s.at === 'added' ? { ...s, keyLate: true } : s)),
      ADDED_WAIT_MS
    )
    return () => clearTimeout(timer)
  }, [waiting])

  // The last press on a review, with the request it was made on: an
  // extension chosen after it signs on that press, for that request only.
  // With no press on the request, the review is shown again.
  const pressed = useRef<{
    prepared: PreparedRequest
    press: ReviewPress
  } | null>(null)
  const backToReview = useCallback(() => {
    const r = lastReview.current
    if (r) setStep({ ...r, busy: false })
    else setStep({ at: 'amount', note: null })
  }, [])

  const choose = useCallback(
    (row: WalletRow, purpose: 'link' | 'sign') => {
      setStep({ at: 'wallets', purpose, pendingId: row.id })
      const n = attempt.current
      services
        .connect(row.id)
        .then((c) => {
          if (!isCurrent(n)) return
          madeConnection.current = true
          setConnection(c)
          if (purpose === 'link') {
            // Not when an earlier confirmation's answer linked the wallet
            // meanwhile: the sheet has moved on, and stays there.
            const now = stepNow.current
            if (now.at === 'wallets' && now.purpose === 'link')
              setStep({ at: 'link', connection: c, busy: false })
            return
          }
          if (reading?.address && c.address !== reading.address) {
            fail(
              {
                kind: 'wrong-account',
                expected: reading.address,
                actual: c.address,
              },
              null
            )
            return
          }
          // An extension answers in this page: the press that chose it
          // asks it to sign. A web wallet opens a window, which needs a
          // fresh press: back to the review with the wallet named.
          const review = lastReview.current
          const agreed = pressed.current
          if (
            row.access === 'installed' &&
            review &&
            agreed?.prepared === review.prepared
          ) {
            // The same rule as the button: an old request is prepared again.
            if (
              needsNewRequest(
                review.prepared,
                review.preparedAt,
                services.now()
              )
            )
              prepare(review.request)
            else sign(review.request, review.prepared, agreed.press)
          } else backToReview()
        })
        .catch((error) => {
          // Only while the sheet is still at this choice of a wallet. A
          // connect can stay open (a wallet's window, a code to scan)
          // after an earlier confirmation's answer moved the sheet on:
          // its end then changes nothing, least of all a deposit. Nor does
          // it when the reader changed, or a new request was made.
          const now = stepNow.current
          if (!isCurrent(n) || now.at !== 'wallets' || now.purpose !== purpose)
            return
          const failure =
            error instanceof StepError
              ? error.failure
              : ({ kind: 'cancelled' } as const)
          if (failure.kind === 'cancelled')
            setStep({ at: 'wallets', purpose, pendingId: null })
          else fail(failure, null)
        })
    },
    [services, reading, fail, backToReview, sign, prepare]
  )

  const link = useCallback(() => {
    if (step.at !== 'link' || step.busy) return
    const n = ++linkAttempt.current
    const of = readers.current
    const stop = new AbortController()
    linkStop.current = stop
    setStep({ ...step, busy: true })
    services
      .link(stop.signal)
      .then(() => {
        // Linked for the reader who asked. The sheet is another's now.
        if (left.current || readers.current !== of) return
        // Only while the sheet is still at the wallet's confirmation (this
        // step, or the choice of a wallet after a Cancel). Later, the
        // wallet is linked already and the sheet has moved on: an answer
        // changes nothing there, least of all a deposit under way.
        const now = stepNow.current
        if (
          now.at !== 'link' &&
          !(now.at === 'wallets' && now.purpose === 'link')
        )
          return
        // Also after the reader went back: a proof that reached Quilltip
        // before that press did link the wallet, and the sheet says so. A
        // signature that arrives after the press is never sent on (`stop`),
        // so it ends in the catch below, unheard.
        const wentBack = linkAttempt.current !== n
        // The wallet is linked: every other confirmation ends here, and
        // none of them writes to the sheet after this.
        linkAttempt.current++
        linkStop.current?.abort()
        setLinkedHere(true)
        setStep(
          wentBack
            ? { at: 'checking', note: LINKED_AFTER_CANCEL }
            : { at: 'checking' }
        )
      })
      .catch((error) => {
        // Not the current confirmation, or the sheet is no longer at it:
        // its end is not the reader's step, and it says nothing.
        if (linkAttempt.current !== n || stepNow.current.at !== 'link') return
        fail(
          error instanceof StepError
            ? error.failure
            : { kind: 'refused', message: 'Your wallet was not linked.' },
          null
        )
      })
  }, [step, services, fail])

  /** Cancel at the wallet's confirmation, also while the wallet is asked:
   * that request ends here, and the sheet goes back. */
  const leaveLink = useCallback(() => {
    linkAttempt.current++
    linkStop.current?.abort()
    choseNotTo()
  }, [choseNotTo])

  const onPrimary = useCallback(
    (press: ReviewPress) => {
      if (step.at !== 'review' || step.busy) return
      // Old, or near its time bound: prepared again and shown again first.
      if (needsNewRequest(step.prepared, step.preparedAt, services.now())) {
        prepare(step.request)
        return
      }
      pressed.current = { prepared: step.prepared, press }
      const current = services.connection()
      if (!current || current.address !== step.prepared.reader.address) {
        setStep({ at: 'wallets', purpose: 'sign', pendingId: null })
        return
      }
      sign(step.request, step.prepared, press)
    },
    [step, services, prepare, sign]
  )

  // What stopped it, in words, with the balance as it is read now.
  const price = shownReading?.priceUsd ?? null
  const problem =
    step.at === 'problem'
      ? failureView(step.failure, {
          balance:
            reading && price
              ? formatMoney(
                  baseUnitsToCents(BigInt(reading.available), price),
                  { converted: true }
                )
              : null,
          verb: 'add',
        })
      : null
  const wayOn = problem?.action
  const retry = useCallback(() => {
    if (step.at !== 'problem') return
    switch (wayOn) {
      case 'connect-again':
      case 'choose-another':
        void services.disconnect()
        setConnection(null)
        setStep({
          at: 'wallets',
          purpose: reading?.address ? 'sign' : 'link',
          pendingId: null,
        })
        return
      default:
        if (step.request) prepare(step.request)
        else setStep({ at: 'checking' })
    }
  }, [step, wayOn, services, reading, prepare])

  // ---------------------------------------------------------------------
  const availableMoney =
    reading && price
      ? convertedMoney(baseUnitsToCents(BigInt(reading.available), price))
      : null
  const keepReading = (
    <Button variant="primary" size="l" block onClick={close}>
      {entry === 'tip' ? 'Keep reading' : 'Done'}
    </Button>
  )
  const network = networkName()
  const priceAt = shownReading?.priceAt
    ? formatUntil(new Date(shownReading.priceAt))
    : null

  const quickTipsText = entry === 'balance' ? (outcome?.line ?? null) : null
  let body: ReactNode = null
  if (nobody) body = <SignedOutBody followed={followed} close={close} />
  else if (checking) {
    body = (
      <>
        <p className="qt-add__body qt-add__status" role="status">
          <Spinner /> Checking your wallet.
          {checkingSlow ? ` ${BEFORE_REVIEW_SLOW}` : ''}
        </p>
        {checkingSlow ? (
          <Button variant="quiet" block onClick={close}>
            Close
          </Button>
        ) : null}
      </>
    )
  } else if (step.at === 'stop') {
    body = (
      <>
        <p className="qt-add__body">
          {step.why === 'unavailable'
            ? 'Adding money is not available right now. Your balance is safe.'
            : 'No wallet can be used on this page.'}
        </p>
        {keepReading}
      </>
    )
  } else if (step.at === 'wallets') {
    body = (
      <>
        {step.note ? <p className="qt-add__note">{step.note}</p> : null}
        <WalletChoice
          title={`Add from a ${network} wallet`}
          load={services.wallets}
          pendingId={step.pendingId}
          onChoose={(row) => choose(row, step.purpose)}
          onNoWallet={() => setStep({ at: 'stop', why: 'no-wallet' })}
          note={noWalletLine(reading?.passkeyTipAvailable === true)}
        />
      </>
    )
  } else if (step.at === 'link') {
    body = (
      <div className="qt-add__step">
        <p className="qt-add__step-label">Step 1 of 2</p>
        <p className="qt-add__body">
          This confirms the wallet is yours. No money moves. Your wallet asks
          you to sign a short message that links{' '}
          <span className="qt-add__address">
            {fromRow(null, step.connection.address)}
          </span>{' '}
          to your Quilltip account.
        </p>
        <AskButton
          asks={`link|${step.connection.address}`}
          variant="primary"
          size="l"
          block
          loading={step.busy}
          onClick={link}
        >
          Confirm wallet
        </AskButton>
        {step.busy ? (
          <p className="qt-add__fine" role="status">
            {LINK_WAITING}
          </p>
        ) : null}
        <Button data-leaves="" variant="quiet" block onClick={leaveLink}>
          Cancel
        </Button>
      </div>
    )
  } else if (step.at === 'amount' && offer) {
    if (offer.kind === 'price-unknown')
      body = (
        <>
          <p className="qt-add__body">
            Dollar amounts are not available right now, so adding money is
            paused. Your balance is safe.
          </p>
          {keepReading}
        </>
      )
    else if (shownReading && !shownReading.accepting)
      body = (
        <>
          <p className="qt-add__body">
            Adding money is paused on {network} right now. Your balance is safe.
          </p>
          {keepReading}
        </>
      )
    else if (offer.kind === 'full')
      body = (
        <>
          <p className="qt-add__body">
            Your balance is at its limit of{' '}
            {formatMoney(offer.maxBalanceCents, { converted: true })}, so it
            cannot take more right now.
          </p>
          {keepReading}
        </>
      )
    else if (offer.kind === 'wallet-short')
      body = (
        <>
          <p className="qt-add__body">
            Your wallet can spend{' '}
            {formatMoney(offer.spendableCents, { converted: true })} (
            {formatTokenAmount(offer.spendable)} after Stellar’s reserve). Add
            test XLM to your wallet, then try again.
          </p>
          <Button
            variant="quiet"
            block
            onClick={() => setStep({ at: 'checking' })}
          >
            Check again
          </Button>
          {keepReading}
        </>
      )
    else if (offer.kind === 'limits-unknown')
      body = (
        <>
          <p className="qt-add__body">
            Stellar testnet could not be read right now. Your balance is safe.
          </p>
          <Button
            variant="quiet"
            block
            onClick={() => setStep({ at: 'checking' })}
          >
            Check again
          </Button>
          {keepReading}
        </>
      )
    else if (price)
      body = (
        <AmountStep
          offer={offer}
          priceUsd={price}
          priceAt={priceAt}
          note={step.note}
          lead={
            withdrawing
              ? WITHDRAWAL_UNDER_WAY
              : availableMoney
                ? need
                  ? `You have ${availableMoney.display}. Nothing is sent until you tap Tip again.`
                  : `You have ${availableMoney.display} ready to tip.`
                : need
                  ? 'Nothing is sent until you tap Tip again.'
                  : ''
          }
          walletLine={
            offer.walletLimited && facts?.spendable
              ? `Your wallet can spend ${formatMoney(baseUnitsToCents(BigInt(facts.spendable), price), { converted: true })} right now.`
              : null
          }
          onReview={(cents) =>
            prepare({ cents, withQuickTips: plan.quickTipsByDefault })
          }
        />
      )
  } else if (step.at === 'preparing') {
    // The button that asks the wallet can take the place of Close: the end
    // of this wait holds presses (`useSettlingPresses`).
    body = (
      <>
        <p className="qt-add__body qt-add__status" role="status">
          <Spinner />{' '}
          {step.slow ? STILL_GETTING_REQUEST_READY : GETTING_REQUEST_READY}
        </p>
        {step.slow ? (
          <Button variant="quiet" block onClick={close}>
            Close
          </Button>
        ) : null}
      </>
    )
  } else if (step.at === 'review' && reading && price) {
    const { request, prepared } = step
    const after = convertedMoney(
      baseUnitsToCents(
        BigInt(reading.available) + BigInt(prepared.amount),
        price
      )
    )
    const consent = prepared.key
      ? consentFigures(prepared.key, prepared.clock, price)
      : null
    // A device that can quick tip already: say what its approval allows,
    // since this one replaces it (a small first approval, for example).
    const current = reading.keys.find((k) => k.keyId === reading.deviceKeyId)
    const replaces =
      prepared.key && current?.spendLimit
        ? replacesLine({
            signer: services.signer,
            spendLimit: current.spendLimit,
            capCents: limitCents(current.spendLimit, price),
            until: keyUntilDate(current.validUntilLedger, reading.ledger),
          })
        : null
    const feeCents = (Number(prepared.fee.stroops) / 1e7) * price * 100
    body = (
      <ReviewStep
        title={`Add ${formatMoney(request.cents)} to your balance.`}
        stepLabel={linkedHere ? 'Step 2 of 2' : null}
        rows={[
          {
            label: 'Amount',
            // Dollars lead; a wallet reader's wallet shows XLM, so it is here.
            value:
              services.signer === 'wallet'
                ? `${formatMoney(request.cents)} (${formatTokenAmount(prepared.amount)})`
                : formatMoney(request.cents),
          },
          {
            label: 'From',
            value: fromRow(
              connection?.address === reading.address
                ? connection.walletName
                : null,
              reading.address!
            ),
          },
          {
            label: 'To',
            value: `Your Quilltip balance · ${shortAddress(prepared.contractId)}`,
          },
          {
            label: 'Network fee',
            // Only a wallet reader pays it, and only a wallet's prompt shows it.
            show: prepared.fee.paidBy === 'wallet',
            value: feeRow(prepared.fee.stroops, feeCents, prepared.fee.paidBy),
            spoken: feeSpoken(
              prepared.fee.stroops,
              prepared.fee.paidBy,
              feeCents
            ),
          },
          {
            label: 'Your balance after',
            value: after.display,
            spoken: after.spoken,
          },
        ]}
        choice={plan.choice}
        withQuickTips={request.withQuickTips}
        consent={consent}
        replaces={replaces}
        unavailableLine={
          !withdrawing &&
          (noKeyCause !== null || reading.device === 'storage-unavailable')
            ? noKeyReviewLine(noKeyCause ?? reading.deviceCause ?? 'no-storage')
            : null
        }
        timeNote={services.signer === 'wallet'}
        cancelsWithdrawal={withdrawing}
        onWithdrawFirst={canWithdraw ? withdrawFirst : null}
        practiceStays={ready?.practiceStays}
        primary={primaryLabel(
          formatMoney(request.cents, { short: true }),
          request.withQuickTips,
          plan.verb
        )}
        againLabel={addQuickTipsAgainLabel(plan.verb)}
        asks={`review|${prepared.amount}|${request.withQuickTips}|${prepared.reader.address}`}
        busy={step.busy}
        onPrimary={onPrimary}
        onChoice={(withQuickTips) => prepare({ ...request, withQuickTips })}
        onNotNow={() =>
          entry === 'tip' ? leaveForTip(REQUEST_ADDED_NOTHING) : close()
        }
      />
    )
  } else if (step.at === 'signing' && price) {
    const { request, prepared } = step
    const consent = prepared.key
      ? consentFigures(prepared.key, prepared.clock, price)
      : null
    body = (
      <>
        <p className="qt-add__body" role="status">
          {signingLine({
            xlm: formatTokenAmount(prepared.amount),
            dollars: formatMoney(request.cents),
            fee: formatTokenAmount(prepared.fee.stroops),
            network,
            quickTips: request.withQuickTips ? consent : null,
          })}
        </p>
        <p className="qt-add__fine">{smallestUnitLine(prepared.amount)}</p>
        <p className="qt-add__fine">Don’t see the request? Open your wallet.</p>
        <Button
          data-leaves=""
          variant="quiet"
          block
          onClick={() => {
            // This request ends; the sheet does not.
            attempt.current++
            choseNotTo()
          }}
        >
          Cancel
        </Button>
      </>
    )
  } else if (step.at === 'adding' || (step.at === 'added' && entry === 'tip')) {
    // From a tip, the deposit is said once: the toast when the sheet closes
    // on its receipt. Until then the sheet keeps confirming.
    body = (
      <>
        <p className="qt-add__body qt-add__status" role="status">
          <Spinner />
          {/* Once this deposit's receipt is in, what it waits for. */}
          {outcome?.line
            ? ` ${outcome.line}`
            : step.slow
              ? ' Still checking. Stellar testnet is slow right now. If it went through, your balance shows it.'
              : ` Adding ${formatMoney(step.request.cents)}.${followed ? ' Waiting for Stellar testnet to confirm. You can close this; your balance updates by itself.' : ''}`}
        </p>
        <Button variant="secondary" block onClick={close}>
          Close
        </Button>
      </>
    )
  } else if (step.at === 'added') {
    body = (
      <div className="qt-add__step">
        <p className="qt-add__done" role="status">
          <Icon icon={DoneIcon} size={20} /> Added{' '}
          {formatMoney(step.request.cents)}.
        </p>
        {/* The figure once the balance read back shows this deposit. */}
        {availableMoney && reading?.available !== step.before ? (
          <div className="qt-add__figure">
            <LargeMoney value={availableMoney} size="m" />
            <span className="qt-add__fine">ready to tip</span>
          </div>
        ) : (
          <p className="qt-add__fine">
            Stellar testnet confirmed it. Your balance is updating.
          </p>
        )}
        {quickTipsText !== null ? (
          <>
            <p className="qt-add__body">{quickTipsText}</p>
            {/* Its changes, said once each; the first is read with the step. */}
            <SaidOnChange text={quickTipsText} />
          </>
        ) : null}
        <Button variant="primary" size="l" block onClick={close}>
          {entry === 'tip' ? 'Back to your tip' : 'Done'}
        </Button>
      </div>
    )
  } else if (problem?.action === 'none') {
    // Nothing to try again: the sheet's own Close is the one way out.
    body = (
      <>
        <p className="qt-add__body">{problem.body}</p>
      </>
    )
  } else if (problem?.retryAt !== undefined) {
    body = (
      <HeldProblem until={problem.retryAt} onRetry={retry} onCancel={close} />
    )
  } else if (problem) {
    const label = {
      'try-again': 'Try again',
      'connect-again': 'Connect again',
      'check-again': 'Check again',
      'choose-another': 'Choose another wallet',
      none: 'Close',
    }[problem.action]
    body = (
      <>
        <p className="qt-add__body">{problem.body}</p>
        <Button variant="primary" size="l" block onClick={retry}>
          {label}
        </Button>
        <Button data-leaves="" variant="quiet" block onClick={close}>
          Cancel
        </Button>
      </>
    )
  }
  if (!nobody && step.at === 'stop' && step.why === 'no-wallet')
    body = (
      <>
        <p className="qt-add__body">
          You can add money on a computer with your wallet there. Your balance
          shows on every device you sign in on. To tip from this phone, your
          wallet approves this phone once, here.
        </p>
        {keepReading}
      </>
    )

  return (
    <div className="qt-add" ref={settle} data-step={step.at}>
      <div ref={message} className="qt-add__content">
        {body}
      </div>
      <p className="qt-add__foot">{TESTNET_FOOT}</p>
    </div>
  )
}
