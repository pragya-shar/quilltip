'use client'

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/system/components/Button'
import { Icon } from '@/system/components/Icon'
import { Spinner } from '@/system/components/Spinner'
import { DoneIcon } from '@/system/icons'
import {
  baseUnitsToCents,
  convertedMoney,
  formatTokenAmount,
} from '@/lib/payments/money'
import { shortAddress, withdrawUnlock } from '@/lib/payments/format'
import { needsNewRequest } from '@/lib/addMoney/freshness'
import type { FailureView } from '@/lib/addMoney/failures'
import {
  ReaderChanged,
  approveFor,
  followedAt,
  nobodyHere,
  prepareFor,
  submitFor,
  type ReaderRequest,
} from '@/lib/addMoney/requestReader'
import {
  StepError,
  type AddMoneyServices,
  type SentRequest,
  type StepFailure,
  type WalletConnection,
  type WalletRow,
} from '@/lib/addMoney/services'
import {
  TESTNET_FOOT,
  feeRow,
  feeSpoken,
  networkName,
} from '@/lib/addMoney/words'
import { REQUEST_CANCELLED, askNetwork } from '@/lib/pocket/askNetwork'
import {
  CHECKING_WITHDRAWAL,
  GETTING_READY,
  STILL_GETTING_READY,
  clearSentWithdrawal,
  confirmSentStart,
  peekSentWithdrawal,
  sendNotedWithdrawal,
  sentWithdrawal,
} from '@/lib/pocket/balanceWithdraw'
import {
  CANCELLED_AND_STARTED,
  NONE_UNDER_WAY,
  NOTHING_OF_YOUR_OWN,
  NOTHING_TO_WITHDRAW,
  STILL_CHECKING_START,
  UNLOCK_DAYS,
  alreadyStartedWords,
  startFailureView,
  startOutcomeView,
  startWithdrawalState,
} from '@/lib/pocket/startWithdrawal'
import {
  USUAL_WITHDRAWAL_FEE,
  withdrawalFeeWords,
} from '@/lib/pocket/withdrawalFee'
import { FEE_CHECKING } from '@/lib/addMoney/turnOffWords'
import { useReaderChange } from '@/hooks/addMoney/useReaderChange'
import { useSettlingPresses } from '@/hooks/addMoney/useSettlingPresses'
import { useStepFocus } from '@/hooks/addMoney/useStepFocus'
import { START_WITHDRAWAL_CONFIRM, closingWords } from '../copy'
import { AskButton } from './AskButton'
import { AskingLine } from './AskingLine'
import { Rows } from './Rows'
import { SignedOutBody } from './SignedOutBody'
import { WalletChoice } from './WalletChoice'

/** After this long, a waiting line says that it takes long. */
const SLOW_MS = 20_000

const CONFIRMED = 'Stellar testnet confirmed it.'

/** One note kind: this flow follows starts only, never a withdrawal. */
const START = 'start' as const

type ReviewStep = {
  at: 'review'
  prepared: ReaderRequest
  preparedAt: number
  note: string | null
}

/** A start that did not go through as far as this page saw; or one the
 * reader did not approve, with its review. */
type Ended = { address: string } & (
  | { end: 'failed' | 'expired'; sent: SentRequest | undefined }
  | { end: 'cancelled'; review: Omit<ReviewStep, 'note'> }
)

type Step =
  | { at: 'checking' }
  | { at: 'preparing'; slow: boolean }
  | ReviewStep
  | {
      at: 'wallets'
      prepared: ReaderRequest
      preparedAt: number
      pendingId: string | null
    }
  | { at: 'signing'; prepared: ReaderRequest; preparedAt: number }
  /** No wallet can connect on this device. */
  | { at: 'elsewhere' }
  | {
      at: 'sending'
      /** The wallet it comes from: only that wallet's balance ends it. */
      address: string
      hash: string | null
      /** The network's own answer for this request; Started also waits for
       * the balance read back to show the withdrawal. */
      polled?: 'SUCCESS' | null
      slow: boolean
    }
  /** Confirmed, and the balance read back is being withdrawn. */
  | { at: 'done'; address: string }
  /** Another tab can have started a withdrawal: the network is asked before
   * the sheet says anything of one. */
  | { at: 'outcome'; ended: Ended; slow: boolean }
  | { at: 'problem'; view: FailureView }

/** Steps that wait on the reader, where the balance read decides first. */
const BEFORE_SEND = new Set<Step['at']>([
  'checking',
  'preparing',
  'review',
  'wallets',
  'elsewhere',
  'outcome',
  'problem',
])
/** Steps whose request ends with a change of reader: nothing is sent yet. */
const UNSENT = new Set<Step['at']>([...BEFORE_SEND, 'signing'])

/**
 * A reader starts the withdrawal of their open balance (`Tab.withdraw_start`)
 * in one sheet: a review that says in plain words what starting does (the
 * balance unlocks in about 3 days, tipping pauses until the withdrawal
 * ends, adding money cancels it, the wallet pays a network fee), one
 * wallet approval, then Started once Stellar testnet confirms it and the
 * balance read back shows the withdrawal, with the day it unlocks from that
 * read. The same sheet withdraws the balance once it has unlocked
 * (BalanceWithdrawFlow).
 *
 * Offered only where the contract allows it: money of the reader's own
 * above any practice money, and no withdrawal under way. Every other state
 * says so before the wallet is asked. A start sent from this tab is noted
 * (session storage, `kind: 'start'`) before it leaves, so a reopened sheet
 * or a reload follows it and never asks the wallet again.
 */
export function StartWithdrawalFlow({
  services,
  close,
  loadingSaid = false,
}: {
  services: AddMoneyServices
  close: () => void
  /** The sheet has just said "Checking your balance." while the services
   * loaded, so this flow does not say it again. */
  loadingSaid?: boolean
}) {
  const reading = services.useReading()
  const [step, setStep] = useState<Step>({ at: 'checking' })
  const [connection, setConnection] = useState<WalletConnection | null>(() =>
    services.connection()
  )
  const madeConnection = useRef(false)
  // Leaving the sheet ends every step; a Cancel ends the current request.
  const left = useRef(false)
  const attempt = useRef(0)
  const isCurrent = (n: number) => !left.current && attempt.current === n
  const message = useRef<HTMLDivElement>(null)
  const gate = startWithdrawalState(reading)
  const address = reading?.address ?? null
  const userId = reading?.userId ?? null
  // The review to return to: connecting another wallet keeps it.
  const lastReview = useRef<ReviewStep | null>(null)
  if (step.at === 'review') lastReview.current = step
  // Another account, or another wallet: the request was not theirs. It ends
  // as after a Cancel, also with the wallet open, and the sheet checks and
  // reviews again for whoever is signed in now.
  const restart = useCallback(() => {
    attempt.current++
    lastReview.current = null
    setStep({ at: 'checking' })
  }, [])
  useReaderChange(reading, UNSENT.has(step.at), restart)
  // A start this tab sent and has not seen end, read only: an expired note
  // is forgotten by the checking step.
  const pending = peekSentWithdrawal(address, services.now(), undefined, START)
  // The balance read decides while nothing is sent: a withdrawal started
  // elsewhere, or the reader's own money gone, ends the review. Not while
  // a sent one is followed: its own answer decides.
  const blocked = BEFORE_SEND.has(step.at) && gate.kind !== 'ready' && !pending
  const shown = blocked ? `gate-${gate.kind}` : step.at
  // The review stands from the start, its button busy until the request is
  // built, so nothing the reader presses moves as it is ready.
  const stands =
    gate.kind === 'ready' &&
    (step.at === 'review' ||
      step.at === 'preparing' ||
      (step.at === 'checking' && !pending))
  const settle = useSettlingPresses<HTMLDivElement>(
    step.at,
    undefined,
    (step.at === 'preparing' && step.slow) ||
      (step.at === 'outcome' && step.ended.end !== 'cancelled'),
    false,
    stands
  )

  const nobody = nobodyHere(reading)
  const followed = followedAt(step)
  // One step for the focus, from the wait on.
  useStepFocus(
    nobody ? `signed-out-${followed}` : stands ? 'review' : shown,
    message
  )
  useEffect(() => {
    // Loaded while the review is read: the press opens the wallet at once.
    if (step.at === 'review') void services.warm()
  }, [step.at, services])
  useEffect(
    () => () => {
      left.current = true
      if (madeConnection.current) void services.disconnect()
    },
    [services]
  )

  const fail = useCallback(
    (
      failure: StepFailure,
      address: string,
      /** The start it ended, once the wallet had approved it. */
      sent?: SentRequest
    ) => {
      if (left.current) return
      if (failure.kind === 'failed' || failure.kind === 'expired')
        return setStep({
          at: 'outcome',
          ended: { end: failure.kind, address, sent },
          slow: false,
        })
      const view = startFailureView(failure)
      if (view) setStep({ at: 'problem', view })
    },
    []
  )

  const asFailure = (error: unknown, fallback: StepFailure): StepFailure =>
    error instanceof StepError ? error.failure : fallback

  const prepare = useCallback(() => {
    if (!address) return
    const n = ++attempt.current
    setStep({ at: 'preparing', slow: false })
    prepareFor(services, { kind: 'withdraw-start' }, { userId, address })
      .then((prepared) => {
        if (!isCurrent(n)) return
        setStep({
          at: 'review',
          prepared,
          preparedAt: services.now(),
          note: null,
        })
      })
      .catch(
        (error) =>
          isCurrent(n) &&
          fail(
            asFailure(error, {
              kind: 'refused',
              message: 'Quilltip could not prepare the withdrawal.',
            }),
            address
          )
      )
  }, [address, userId, services, fail])

  /** The network confirmed the start being followed. */
  const confirmed = useCallback(
    (hash: string) => {
      // Also with the sheet closed: the balance outside it says the
      // withdrawal started, until the balance read shows it.
      confirmSentStart(hash, services.now())
      // Quilltip is asked to read the network soon. Best effort.
      services.wake?.()
      if (!left.current)
        setStep((s) => (s.at === 'sending' ? { ...s, polled: 'SUCCESS' } : s))
    },
    [services]
  )

  /** Follows a sent start to its answer: the network's, then the balance
   * read back (the effect below). */
  const follow = useCallback(
    (address: string, sent: SentRequest) => {
      services
        .poll(sent.hash, sent.maxTime, new AbortController().signal)
        .then((result) => {
          if (result === 'SUCCESS') return confirmed(sent.hash)
          // Refused: it can no longer start anything. One that ran out of
          // time stays noted until the network has said so too: a reopened
          // sheet follows the same start.
          if (result === 'FAILED') clearSentWithdrawal(sent.hash)
          fail(
            { kind: result === 'FAILED' ? 'failed' : 'expired' },
            address,
            sent
          )
        })
        .catch(() => fail({ kind: 'expired' }, address, sent))
    },
    [services, fail, confirmed]
  )

  // Checking: a start this tab sent is followed, never sent again, whatever
  // the balance read says meanwhile; otherwise, once allowed, the request
  // is built and its fee read before the review.
  useEffect(() => {
    if (step.at !== 'checking') return
    const earlier = sentWithdrawal(address, services.now(), undefined, START)
    if (earlier && address) {
      setStep({
        at: 'sending',
        address,
        hash: earlier.hash,
        polled: null,
        slow: false,
      })
      follow(address, { hash: earlier.hash, maxTime: earlier.maxTime })
      return
    }
    if (gate.kind === 'ready') prepare()
  }, [step.at, gate.kind, address, services, prepare, follow])

  // Whether a withdrawal waits, after a start that did not go through: asked
  // until the network answers, or the balance read does (`blocked`). A
  // request the reader did not approve goes back to its review soon, answer
  // or not.
  const ended = step.at === 'outcome' ? step.ended : null
  useEffect(() => {
    if (!ended) return
    const { address } = ended
    if (ended.end === 'cancelled')
      return askNetwork(
        () => services.withdrawalAfterStart(address),
        true,
        (now) =>
          setStep(
            now === 'waiting'
              ? { at: 'problem', view: CANCELLED_AND_STARTED }
              : {
                  ...ended.review,
                  note:
                    now === 'none'
                      ? `${REQUEST_CANCELLED} ${NONE_UNDER_WAY}`
                      : REQUEST_CANCELLED,
                }
          )
      )
    const { end, sent } = ended
    return askNetwork(
      () => services.withdrawalAfterStart(address, sent),
      false,
      (now) => {
        if (now === 'paid' && sent) {
          // Started by this very request: only its answer was lost here.
          setStep({
            at: 'sending',
            address,
            hash: sent.hash,
            polled: null,
            slow: false,
          })
          confirmed(sent.hash)
          return
        }
        if (sent) clearSentWithdrawal(sent.hash)
        setStep({
          at: 'problem',
          view: startOutcomeView(end, now === 'waiting'),
        })
      }
    )
  }, [ended, services, confirmed])

  /** The reader did not approve the start: it ends, and the sheet goes back
   * to its review. */
  const cancelled = useCallback(
    (prepared: ReaderRequest, preparedAt: number) => {
      attempt.current++
      setStep({
        at: 'outcome',
        ended: {
          end: 'cancelled',
          address: prepared.reader.address,
          review: { at: 'review', prepared, preparedAt },
        },
        slow: false,
      })
    },
    []
  )

  const sign = useCallback(
    (prepared: ReaderRequest, preparedAt: number) => {
      const { address, userId } = prepared.reader
      const { payload, maxTime } = prepared
      const preparedHash = payload.kind === 'tx' ? payload.hash : null
      const n = ++attempt.current
      setStep({ at: 'signing', prepared, preparedAt })
      approveFor(services, prepared)
        .then(async (signed) => {
          // Cancelled while the wallet was open: never sent.
          if (!isCurrent(n)) return services.drop(signed)
          setStep({
            at: 'sending',
            address,
            hash: null,
            slow: false,
          })
          // Noted before it is sent (lib/pocket/balanceWithdraw.ts).
          const hash = await sendNotedWithdrawal({
            kind: START,
            address,
            userId,
            preparedHash,
            maxTime,
            ledgerOffset: prepared.ledgerOffset,
            nothingSent: true,
            submit: () => submitFor(services, signed, prepared),
          })
          setStep((s) =>
            s.at === 'sending' ? { ...s, hash, polled: null } : s
          )
          follow(address, { hash, maxTime })
        })
        .catch((error) => {
          if (!isCurrent(n)) return
          if (error instanceof ReaderChanged) return restart()
          const failure = asFailure(error, {
            kind: 'wallet-failed',
            message: 'Your wallet reported a problem.',
          })
          if (failure.kind === 'cancelled') cancelled(prepared, preparedAt)
          else
            fail(
              failure,
              address,
              preparedHash ? { hash: preparedHash, maxTime } : undefined
            )
        })
    },
    [services, fail, follow, restart, cancelled]
  )

  // Started: this request confirmed by the network, and the balance read
  // back being withdrawn. The poll alone is not enough, and neither is the
  // balance of another wallet, which the account can confirm meanwhile on
  // another device.
  useEffect(() => {
    if (step.at !== 'sending' || step.polled !== 'SUCCESS' || !reading) return
    if (reading.address !== step.address || reading.status !== 'closing') return
    if (step.hash) clearSentWithdrawal(step.hash)
    setStep({ at: 'done', address: step.address })
  }, [step, reading])

  // Timed from the send, as the withdrawal's: past it, a confirmation whose
  // read back stays behind gets its own slow line. Started still needs the
  // read back.
  const timed = 'slow' in step
  const slow = timed && step.slow
  useEffect(() => {
    if (!timed || slow) return
    const timer = setTimeout(
      () => setStep((s) => ('slow' in s ? { ...s, slow: true } : s)),
      SLOW_MS
    )
    return () => clearTimeout(timer)
  }, [step.at, timed, slow])

  // The review a press acted on: a second press on the same review, before
  // the sheet moves on, does nothing. A review shown again (after a
  // decline, or a wallet connected) is a new one and takes a press.
  const pressed = useRef<Step | null>(null)
  const onStart = useCallback(() => {
    // Refused before the wallet when the balance read no longer allows it.
    if (step.at !== 'review' || gate.kind !== 'ready') return
    if (pressed.current === step) return
    pressed.current = step
    const now = services.now()
    // Old, or near its time bound: built again and shown again first.
    if (needsNewRequest(step.prepared, step.preparedAt, now)) {
      prepare()
      return
    }
    const current = services.connection()
    if (!current || current.address !== step.prepared.reader.address) {
      setStep({
        at: 'wallets',
        prepared: step.prepared,
        preparedAt: step.preparedAt,
        pendingId: null,
      })
      return
    }
    sign(step.prepared, step.preparedAt)
  }, [step, gate.kind, services, prepare, sign])

  const choose = useCallback(
    (row: WalletRow) => {
      if (step.at !== 'wallets') return
      const { prepared, preparedAt } = step
      setStep({ ...step, pendingId: row.id })
      const n = attempt.current
      services
        .connect(row.id)
        .then((c) => {
          if (!isCurrent(n)) return
          madeConnection.current = true
          setConnection(c)
          // Another account than the one linked: refused before the
          // wallet is asked to sign anything.
          if (c.address !== prepared.reader.address) {
            fail(
              {
                kind: 'wrong-account',
                expected: prepared.reader.address,
                actual: c.address,
              },
              prepared.reader.address
            )
            return
          }
          // An extension answers in this page: this press asks it to sign.
          // A web wallet opens a window, which needs a fresh press.
          if (
            row.access === 'installed' &&
            gate.kind === 'ready' &&
            !needsNewRequest(prepared, preparedAt, services.now())
          )
            sign(prepared, preparedAt)
          else
            setStep({
              at: 'review',
              prepared,
              preparedAt,
              note: `${c.walletName} is connected. Tap ${START_WITHDRAWAL_CONFIRM} to approve it there.`,
            })
        })
        .catch((error) => {
          // The request it was for ended meanwhile: its end says nothing.
          if (!isCurrent(n)) return
          const failure = asFailure(error, { kind: 'cancelled' })
          if (failure.kind === 'cancelled')
            setStep({ at: 'wallets', prepared, preparedAt, pendingId: null })
          else fail(failure, prepared.reader.address)
        })
    },
    [step, services, gate.kind, fail, sign]
  )

  const retry = useCallback(() => {
    if (step.at !== 'problem') return
    const review = lastReview.current
    if (
      step.view.action === 'connect-again' ||
      step.view.action === 'choose-another'
    ) {
      void services.disconnect()
      setConnection(null)
      if (review) {
        setStep({
          at: 'wallets',
          prepared: review.prepared,
          preparedAt: review.preparedAt,
          pendingId: null,
        })
        return
      }
    }
    setStep({ at: 'checking' })
  }, [step, services])

  // ---------------------------------------------------------------------
  const network = networkName()
  const price = reading?.priceUsd ?? null
  const tokens = (stroops: string) => formatTokenAmount(stroops)
  const dollars = (stroops: string) =>
    price
      ? convertedMoney(baseUnitsToCents(BigInt(stroops), price)).display
      : null
  const closeButton = (label = 'Close') => (
    <Button variant="primary" size="l" block onClick={close}>
      {label}
    </Button>
  )
  // Whether the balance read is still the one the sent start is about. Once
  // another reader, or nobody, is signed in here, or another wallet is
  // linked, the sheet says only what the network did.
  const own = 'address' in step && reading?.address === step.address
  // The day it unlocks, from the server's read (S2's words): never from
  // the review, and once started, only from the same wallet's balance.
  const unlockWords =
    reading?.status === 'closing' && (step.at !== 'done' || own)
      ? (() => {
          const unlock = withdrawUnlock({
            unlockLedger: reading.withdrawUnlockLedger ?? null,
            clock: reading.ledger,
            now: services.now(),
          })
          return closingWords({
            ready: unlock.ready,
            overdue: unlock.overdue,
            unlocksAt: unlock.unlocksAt?.getTime() ?? null,
            unlocksAround: unlock.unlocksAround,
          })
        })()
      : null

  let body: ReactNode = null
  if (nobody) {
    body = <SignedOutBody followed={followed} close={close} />
  } else if (blocked && gate.kind === 'loading') {
    body = (
      <p
        className="qt-add__body qt-add__status"
        role={loadingSaid ? undefined : 'status'}
      >
        <Spinner /> Checking your balance.
      </p>
    )
  } else if (blocked && gate.kind === 'no-wallet') {
    body = (
      <>
        <p className="qt-add__body">
          No wallet is linked to your Quilltip account on {network}, so a
          withdrawal cannot start here. Your balance stays as it is.
        </p>
        {closeButton()}
      </>
    )
  } else if (blocked && gate.kind === 'started') {
    body = (
      <>
        {unlockWords ? (
          <p className="qt-add__lead">{unlockWords.title}</p>
        ) : null}
        <p className="qt-add__body" role="status">
          {reading
            ? alreadyStartedWords(reading, unlockWords?.form === 'unlocked')
            : null}
        </p>
        {closeButton()}
      </>
    )
  } else if (blocked && gate.kind === 'practice-only') {
    body = (
      <>
        <p className="qt-add__body" role="status">
          {NOTHING_OF_YOUR_OWN}
        </p>
        {closeButton()}
      </>
    )
  } else if (blocked && gate.kind === 'no-balance') {
    body = (
      <>
        <p className="qt-add__body" role="status">
          {NOTHING_TO_WITHDRAW}
        </p>
        {closeButton()}
      </>
    )
  } else if (stands) {
    const { prepared, note } =
      step.at === 'review' ? step : { prepared: null, note: null }
    const fee = prepared?.fee ?? null
    const highFee = fee ? withdrawalFeeWords('start', fee) : null
    const feeCents = (stroops: string) =>
      price ? (Number(stroops) / 1e7) * price * 100 : null
    const about = dollars(gate.own)
    body = (
      <div className="qt-add__step">
        {/* Short words: the lead is large, and "withdrawal" alone is
            wider than a 320 px sheet at 200% text in a wide font. */}
        <p className="qt-add__lead">Withdraw in about {UNLOCK_DAYS} days.</p>
        <p className="qt-add__body">
          Starting a withdrawal locks your balance for about {UNLOCK_DAYS} days.
          Once it unlocks, the money you added can be withdrawn to your wallet
          from here.
        </p>
        <p className="qt-add__body">
          Until the withdrawal ends, tipping from your balance is paused, quick
          tips included. It ends when you withdraw after the unlock, or when you
          add money, which cancels it.
        </p>
        <Rows
          rows={[
            {
              label: 'Your money in it',
              value: about
                ? `${tokens(gate.own)} (${about})`
                : tokens(gate.own),
            },
            { label: 'Unlocks', value: `In about ${UNLOCK_DAYS} days` },
            {
              label: 'Then to',
              value: (
                <>
                  {connection?.address === address
                    ? `${connection.walletName} · `
                    : null}
                  {whole(address!)}
                </>
              ),
            },
            {
              label: 'Network fee',
              value: fee
                ? feeRow(fee.stroops, feeCents(fee.stroops), fee.paidBy)
                : FEE_CHECKING,
              spoken: fee
                ? feeSpoken(fee.stroops, fee.paidBy, feeCents(fee.stroops))
                : undefined,
              room: feeRow(
                USUAL_WITHDRAWAL_FEE,
                feeCents(USUAL_WITHDRAWAL_FEE)
              ),
            },
          ]}
        />
        {highFee ? <p className="qt-add__body">{highFee}</p> : null}
        {BigInt(gate.practice) > BigInt(0) ? (
          <p className="qt-add__fine">
            Your practice money stays in your balance. It cannot be tipped until
            the withdrawal ends.
          </p>
        ) : null}
        {BigInt(gate.owed) > BigInt(0) ? (
          <p className="qt-add__fine">
            Tips you already sent still reach their writers, and come out of
            your balance first.
          </p>
        ) : null}
        <AskingLine
          says={`Nothing leaves your balance now. Your wallet asks you to approve the start on ${network} and pays a network fee for it. Quilltip never holds your wallet’s keys.`}
          waits={prepared ? null : slow ? STILL_GETTING_READY : GETTING_READY}
          quiet={note !== null}
        />
        {note ? (
          <p className="qt-add__body" role="status">
            {note}
          </p>
        ) : null}
        <div className="qt-add__actions">
          <AskButton
            asks={`review|${gate.own}|${address}`}
            variant="primary"
            size="l"
            block
            loading={!prepared}
            onClick={onStart}
          >
            {START_WITHDRAWAL_CONFIRM}
          </AskButton>
          <Button data-leaves="" variant="quiet" block onClick={close}>
            Not now
          </Button>
        </div>
      </div>
    )
  } else if (step.at === 'checking' || step.at === 'preparing') {
    // Only while a start this tab sent is found, which the next step follows.
    body = (
      <p className="qt-add__body qt-add__status" role="status">
        <Spinner /> {GETTING_READY}
      </p>
    )
  } else if (step.at === 'wallets') {
    body = (
      <WalletChoice
        title={`Approve with your ${network} wallet`}
        load={services.wallets}
        pendingId={step.pendingId}
        onChoose={choose}
        onNoWallet={() => setStep({ at: 'elsewhere' })}
        note={
          address
            ? `Connect the wallet linked to your Quilltip account, ${shortAddress(address)}.`
            : null
        }
      />
    )
  } else if (step.at === 'elsewhere') {
    body = (
      <>
        <p className="qt-add__body">
          Start the withdrawal on the device where your wallet is: sign in to
          Quilltip there and open your balance. Nothing has changed here, and
          your balance can still be tipped.
        </p>
        {closeButton()}
      </>
    )
  } else if (step.at === 'signing') {
    body = (
      <>
        <p className="qt-add__body" role="status">
          Approve starting the withdrawal in your wallet on {network}. Nothing
          leaves your balance now.
        </p>
        <p className="qt-add__fine">Don’t see the request? Open your wallet.</p>
        <Button
          data-leaves=""
          variant="quiet"
          block
          // This request ends; the sheet does not.
          onClick={() => cancelled(step.prepared, step.preparedAt)}
        >
          Cancel
        </Button>
      </>
    )
  } else if (step.at === 'sending') {
    body = (
      <>
        <p className="qt-add__body qt-add__status" role="status">
          <Spinner />
          {!own
            ? step.polled === 'SUCCESS'
              ? ` ${CONFIRMED}`
              : followed
                ? ' Waiting for Stellar testnet to confirm.'
                : ' Starting the withdrawal.'
            : step.polled === 'SUCCESS'
              ? step.slow
                ? ' Stellar testnet confirmed it. Your balance is updating. You need not do anything, and you can close this.'
                : ` ${CONFIRMED} Your balance shows it as soon as Quilltip reads it back.`
              : step.slow
                ? ' Still checking. Stellar testnet is slow right now. You need not do anything: if it went through, your balance shows it, and if it did not, this says so and you can try again.'
                : ` Starting the withdrawal.${followed ? ' Waiting for Stellar testnet to confirm. You can close this; your balance updates by itself.' : ''}`}
        </p>
        <Button variant="secondary" block onClick={close}>
          Close
        </Button>
      </>
    )
  } else if (step.at === 'outcome') {
    const { end } = step.ended
    body = (
      <>
        <p className="qt-add__body qt-add__status" role="status">
          <Spinner /> {end === 'cancelled' ? `${REQUEST_CANCELLED} ` : ''}
          {slow ? STILL_CHECKING_START : CHECKING_WITHDRAWAL}
        </p>
        {/* None for a request the reader did not approve: its review is back
            in a few seconds, and Start would take the place of Close. */}
        {end === 'cancelled' ? null : (
          <Button variant="secondary" block onClick={close}>
            Close
          </Button>
        )}
      </>
    )
  } else if (step.at === 'done') {
    body = (
      <div className="qt-add__step">
        <p className="qt-add__done" role="status">
          <Icon icon={DoneIcon} size={20} />{' '}
          {own ? 'Withdrawal started.' : CONFIRMED}
        </p>
        {own && unlockWords ? (
          <p className="qt-add__body">{unlockWords.title}.</p>
        ) : null}
        {own ? (
          <p className="qt-add__fine">
            Tipping from your balance stays paused until the withdrawal ends.
            Once it unlocks, the money you added can be withdrawn to your
            wallet. Adding money cancels the withdrawal.
          </p>
        ) : null}
        {closeButton('Done')}
      </div>
    )
  } else if (step.at === 'problem') {
    const label = {
      'try-again': 'Try again',
      'connect-again': 'Connect again',
      'check-again': 'Check again',
      'choose-another': 'Choose another wallet',
      none: 'Close',
    }[step.view.action]
    body = (
      <>
        <p className="qt-add__body" role="alert">
          {step.view.body}
        </p>
        {step.view.action === 'none' ? (
          closeButton()
        ) : (
          <>
            <Button variant="primary" size="l" block onClick={retry}>
              {label}
            </Button>
            <Button data-leaves="" variant="quiet" block onClick={close}>
              Cancel
            </Button>
          </>
        )}
      </>
    )
  }

  return (
    <div
      className="qt-add"
      ref={settle}
      data-step={shown}
      data-sheet="balance-withdraw"
    >
      <div ref={message} className="qt-add__content">
        {body}
      </div>
      <p className="qt-add__foot">{TESTNET_FOOT}</p>
    </div>
  )
}

/** A short address kept on one line: a line may otherwise break after its
 * ellipsis. */
function whole(address: string) {
  return <span className="qt-add__whole">{shortAddress(address)}</span>
}
