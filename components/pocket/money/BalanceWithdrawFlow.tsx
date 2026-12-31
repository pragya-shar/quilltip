'use client'

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/system/components/Button'
import { Icon } from '@/system/components/Icon'
import { Spinner } from '@/system/components/Spinner'
import { DoneIcon } from '@/system/icons'
import { SELF_CLOSE_HOLD_MS } from '@/system/pressGuard'
import {
  baseUnitsToCents,
  convertedMoney,
  formatTokenAmount,
} from '@/lib/payments/money'
import { shortAddress } from '@/lib/payments/format'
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
import { REQUEST_CANCELLED, askNetwork, within } from '@/lib/pocket/askNetwork'
import {
  AFTER_CONFIRM_READ_MS,
  CANCELLED_AND_NOT_WAITING,
  CHECKING_WITHDRAWAL,
  GETTING_READY,
  NOT_WITHDRAWN_YET,
  STILL_CHECKING_WITHDRAWAL,
  STILL_GETTING_READY,
  balanceWithdrawState,
  clearSentWithdrawal,
  peekSentWithdrawal,
  sendNotedWithdrawal,
  sentWithdrawal,
  withdrawFailureView,
  withdrawOutcomeView,
} from '@/lib/pocket/balanceWithdraw'
import { nothingOwnWords } from '@/lib/pocket/withdrawAmount'
import {
  USUAL_WITHDRAWAL_FEE,
  feeOverWords,
  withdrawalFeeWords,
} from '@/lib/pocket/withdrawalFee'
import { FEE_CHECKING } from '@/lib/addMoney/turnOffWords'
import { useReaderChange } from '@/hooks/addMoney/useReaderChange'
import { useSettlingPresses } from '@/hooks/addMoney/useSettlingPresses'
import { useStepFocus } from '@/hooks/addMoney/useStepFocus'
import { BALANCE_END_WITHDRAWAL_LABEL, closingWords } from '../copy'
import { AskButton } from './AskButton'
import { AskingLine } from './AskingLine'
import { Rows } from './Rows'
import { SignedOutBody } from './SignedOutBody'
import { WalletChoice } from './WalletChoice'

/** After this long, a waiting line says that it takes long. */
const SLOW_MS = 20_000

const CONFIRMED = 'Stellar testnet confirmed it.'

/** A request the wallet approved. */
type Sent = { hash: string; maxTime: number }
/** The same, as the sheet follows it: the wallet it goes to, and whether it
 * only ends the withdrawal. */
type Request = { address: string; sent: Sent; nothingSent: boolean }

type ReviewStep = {
  at: 'review'
  prepared: ReaderRequest
  preparedAt: number
  note: string | null
}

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
  | {
      at: 'signing'
      prepared: ReaderRequest
      preparedAt: number
      nothingSent: boolean
    }
  /** No wallet can connect on this device. */
  | { at: 'elsewhere' }
  | {
      at: 'sending'
      /** The wallet it goes to: only that reader's own balance ends it. */
      address: string
      /** Stroops it pays, as reviewed; null when followed after a reload. */
      amount: string | null
      /** It only ends the withdrawal: nothing goes to the wallet. */
      nothingSent: boolean
      hash: string | null
      /** The network's own answer for this request; Withdrawn also waits
       * for the balance read back to show it. */
      polled?: 'SUCCESS' | null
      /** Stroops the contract paid, from the confirmed transaction's own
       * return value; null until read, or when it cannot be read. */
      paid: string | null
      slow: boolean
    }
  /** Confirmed and read back. `sent`: what reached the wallet, by what the
   * contract paid (`paid`), not by the review: a tip settled meanwhile can
   * change it. When that cannot be read, a request reviewed as sending
   * nothing sent nothing (the balance only falls while closing), and one
   * reviewed with money says only that the wallet shows what came. */
  | { at: 'done'; address: string; sent: 'money' | 'nothing' | 'unknown' }
  /** The request `sent` was refused or ran out of time, or the reader did
   * not approve the one at `review`. Another tab can have finished the
   * withdrawal: the network is asked before the sheet says anything of the
   * money. */
  | ({ at: 'outcome'; address: string; slow: boolean } & (
      | ({ end: 'failed' | 'expired' } & Request)
      | { end: 'cancelled'; review: Omit<ReviewStep, 'note'> }
    ))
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
 * A reader withdraws their closing balance to their own wallet once it
 * has unlocked (`Tab.withdraw`), in one sheet: review with the amount and
 * the fee, one wallet approval, then Withdrawn once Stellar testnet
 * confirms it and the balance read back shows it. Every state changes in
 * place and says what did and did not move. Not the writer's earnings
 * withdrawal (sheets/Withdraw.tsx).
 */
export function BalanceWithdrawFlow({
  services,
  close,
  loadingSaid = false,
  inPlace = false,
  practice = null,
}: {
  services: AddMoneyServices
  close: () => void
  /** It opened in another sheet's place: a second tap meant for that sheet
   * must not reach a button here, however soon this review draws. */
  inPlace?: boolean
  /** The practice money left, as the balance page states it ("Includes
   * $1.00 of practice money."): the sheet names the same dollars beside
   * the XLM that stays. Null when the page does not know it. */
  practice?: string | null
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
  const gate = balanceWithdrawState(reading, services.now())
  const gateNow = useRef(gate)
  gateNow.current = gate
  const address = reading?.address ?? null
  const userId = reading?.userId ?? null
  // The review to return to: connecting another wallet keeps it.
  const lastReview = useRef<ReviewStep | null>(null)
  if (step.at === 'review') lastReview.current = step
  // The amount the review showed when Withdraw was pressed on it.
  const agreed = useRef<string | null>(null)
  // Another account, or another wallet: the request was not theirs. It ends
  // as after a Cancel, also with the wallet open, and the sheet checks and
  // reviews again for whoever is signed in now.
  const [practiceNow, setPracticeNow] = useState(practice)
  const restart = useCallback(() => {
    attempt.current++
    setPracticeNow(null)
    lastReview.current = null
    agreed.current = null
    setStep({ at: 'checking' })
  }, [])
  useReaderChange(reading, UNSENT.has(step.at), restart)
  // A withdrawal this tab sent and has not seen end (session storage),
  // read only: an expired note is forgotten by the checking step.
  const pending = peekSentWithdrawal(address, services.now())
  // The balance read decides while nothing is sent: a deposit that
  // cancels the withdrawal, or an unlock not reached, ends the review.
  // Not while a sent one is followed: its own answer decides.
  const blocked = BEFORE_SEND.has(step.at) && gate.kind !== 'ready' && !pending
  const shown = blocked ? `gate-${gate.kind}` : step.at
  // The review stands from the start, its button busy until the request is
  // built, so nothing the reader presses moves as it is ready. Not with no
  // money to withdraw: that says so in a review of its own.
  const stands =
    gate.kind === 'ready' &&
    gate.amount !== '0' &&
    (step.at === 'review' ||
      step.at === 'preparing' ||
      (step.at === 'checking' && !pending))
  const settle = useSettlingPresses<HTMLDivElement>(
    step.at,
    inPlace ? SELF_CLOSE_HOLD_MS : undefined,
    (step.at === 'preparing' && step.slow) ||
      (step.at === 'outcome' && step.end !== 'cancelled'),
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
      /** The request it ended, once the wallet had approved it. */
      request?: Request
    ) => {
      if (left.current) return
      if (request && (failure.kind === 'failed' || failure.kind === 'expired'))
        return setStep({
          at: 'outcome',
          ...request,
          end: failure.kind,
          slow: false,
        })
      const gate = gateNow.current
      const ends = gate.kind === 'ready' && gate.amount === '0'
      const view = withdrawFailureView(failure, undefined, ends)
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
    prepareFor(services, { kind: 'withdraw' }, { userId, address })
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
            })
          )
      )
  }, [address, userId, services, fail])

  /** The network confirmed the request being followed. */
  const confirmed = useCallback(
    async (hash: string) => {
      // What it paid, read back from the transaction itself, within a
      // short time: a read that hangs never holds the done step.
      const paid = services.withdrawnAmount
        ? await within(
            services.withdrawnAmount(hash),
            AFTER_CONFIRM_READ_MS,
            null
          )
        : null
      if (!left.current)
        setStep((s) =>
          s.at === 'sending' ? { ...s, polled: 'SUCCESS', paid } : s
        )
    },
    [services]
  )

  /** Follows a sent request to its answer: the network's, then the
   * balance read back (the effect below). */
  const follow = useCallback(
    (request: Request) => {
      const { hash, maxTime } = request.sent
      services
        .poll(hash, maxTime, new AbortController().signal)
        .then((result) => {
          if (result === 'SUCCESS') return confirmed(hash)
          // Refused: it can no longer land. When the balance is not closing
          // any more (a deposit cancelled it, or another withdrawal finished
          // it), the balance read says which; until then the network is
          // asked. One that ran out of time by this device's clock stays
          // noted until the network has said so too: a reopened sheet
          // follows the same request.
          if (result === 'FAILED') clearSentWithdrawal(hash)
          fail({ kind: result === 'FAILED' ? 'failed' : 'expired' }, request)
        })
        .catch(() => fail({ kind: 'expired' }, request))
    },
    [services, fail, confirmed]
  )

  // Checking: a withdrawal this tab sent is followed, never sent again,
  // whatever the balance read says meanwhile; otherwise, once ready, the
  // request is built and its fee read before the review.
  useEffect(() => {
    if (step.at !== 'checking') return
    const earlier = sentWithdrawal(address, services.now())
    if (earlier && address) {
      const { hash, maxTime, nothingSent } = earlier
      setStep({
        at: 'sending',
        address,
        amount: null,
        nothingSent,
        hash,
        polled: null,
        paid: null,
        slow: false,
      })
      follow({ address, sent: { hash, maxTime }, nothingSent })
      return
    }
    if (gate.kind === 'ready') prepare()
  }, [step.at, gate.kind, address, services, prepare, follow])

  // What became of the withdrawal, after a request that did not pay it:
  // asked until the network answers, or the balance read does (`blocked`).
  // A request the reader did not approve goes back to its review soon,
  // answer or not.
  const asking = step.at === 'outcome'
  const askedFor = asking ? step.address : null
  const askedAfter = asking && step.end !== 'cancelled' ? step.sent : undefined
  useEffect(() => {
    if (!askedFor) return
    return askNetwork(
      () => services.withdrawalNow(askedFor, askedAfter),
      !askedAfter,
      (now) => {
        // It can no longer land, so nothing is left to follow.
        if (now !== 'paid' && askedAfter) clearSentWithdrawal(askedAfter.hash)
        setStep((s) => {
          if (s.at !== 'outcome') return s
          if (s.end !== 'cancelled')
            // Paid by this very request: only its answer was lost here.
            return now === 'paid'
              ? {
                  at: 'sending',
                  address: s.address,
                  amount: null,
                  nothingSent: s.nothingSent,
                  hash: s.sent.hash,
                  polled: null,
                  paid: null,
                  slow: false,
                }
              : {
                  at: 'problem',
                  view: withdrawOutcomeView(s.end, now === 'waiting'),
                }
          if (now === 'none')
            return { at: 'problem', view: CANCELLED_AND_NOT_WAITING }
          return {
            ...s.review,
            note:
              now === 'waiting'
                ? `${REQUEST_CANCELLED} ${NOT_WITHDRAWN_YET}`
                : REQUEST_CANCELLED,
          }
        })
        if (now === 'paid' && askedAfter) void confirmed(askedAfter.hash)
      }
    )
  }, [askedFor, askedAfter, services, confirmed])

  /** The reader did not approve the request: it ends, and the sheet goes
   * back to its review. */
  const cancelled = useCallback(
    (prepared: ReaderRequest, preparedAt: number) => {
      attempt.current++
      setStep({
        at: 'outcome',
        address: prepared.reader.address,
        end: 'cancelled',
        review: { at: 'review', prepared, preparedAt },
        slow: false,
      })
    },
    []
  )

  const sign = useCallback(
    (prepared: ReaderRequest, preparedAt: number, amount: string) => {
      const { address } = prepared.reader
      const { payload, maxTime } = prepared
      const preparedHash = payload.kind === 'tx' ? payload.hash : null
      const n = ++attempt.current
      const nothingSent = amount === '0'
      setStep({ at: 'signing', prepared, preparedAt, nothingSent })
      approveFor(services, prepared)
        .then(async (signed) => {
          // Cancelled while the wallet was open: never sent.
          if (!isCurrent(n)) return services.drop(signed)
          setStep({
            at: 'sending',
            address,
            amount,
            nothingSent,
            hash: null,
            paid: null,
            slow: false,
          })
          // Noted before it is sent (lib/pocket/balanceWithdraw.ts).
          const hash = await sendNotedWithdrawal({
            address,
            preparedHash,
            maxTime,
            ledgerOffset: prepared.ledgerOffset,
            nothingSent,
            submit: () => submitFor(services, signed, prepared),
          })
          setStep((s) =>
            s.at === 'sending' ? { ...s, hash, polled: null } : s
          )
          follow({ address, sent: { hash, maxTime }, nothingSent })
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
              preparedHash === null
                ? undefined
                : {
                    address,
                    sent: { hash: preparedHash, maxTime },
                    nothingSent,
                  }
            )
        })
    },
    [services, fail, follow, restart, cancelled]
  )

  // Withdrawn: this request confirmed by the network, and the balance read
  // back no longer closing. The poll alone is not enough, and neither is an
  // answer that is not about this balance: with no session it reads as none.
  useEffect(() => {
    if (step.at !== 'sending' || step.polled !== 'SUCCESS' || !reading) return
    if (reading.address !== step.address || reading.status === 'closing') return
    if (step.hash) clearSentWithdrawal(step.hash)
    setStep({
      at: 'done',
      address: step.address,
      sent:
        step.paid !== null
          ? BigInt(step.paid) > BigInt(0)
            ? 'money'
            : 'nothing'
          : step.nothingSent
            ? 'nothing'
            : 'unknown',
    })
  }, [step, reading])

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
  const onWithdraw = useCallback(() => {
    if (step.at !== 'review' || gate.kind !== 'ready') return
    if (pressed.current === step) return
    pressed.current = step
    const now = services.now()
    agreed.current = gate.amount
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
    sign(step.prepared, step.preparedAt, gate.amount)
  }, [step, gate, services, prepare, sign])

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
            fail({
              kind: 'wrong-account',
              expected: prepared.reader.address,
              actual: c.address,
            })
            return
          }
          // An extension answers in this page: this press asks it to sign.
          // A web wallet opens a window, which needs a fresh press, and so
          // does an amount that is not the one the review showed: a tip can
          // settle while the wallets are listed.
          const gate = gateNow.current
          if (
            row.access === 'installed' &&
            gate.kind === 'ready' &&
            gate.amount === agreed.current &&
            !needsNewRequest(prepared, preparedAt, services.now())
          )
            sign(prepared, preparedAt, gate.amount)
          else
            setStep({
              at: 'review',
              prepared,
              preparedAt,
              note: `${c.walletName} is connected. Tap ${
                gate.kind === 'ready' && gate.amount === '0'
                  ? BALANCE_END_WITHDRAWAL_LABEL
                  : 'Withdraw'
              } to approve it there.`,
            })
        })
        .catch((error) => {
          // The request it was for ended meanwhile: its end says nothing.
          if (!isCurrent(n)) return
          const failure = asFailure(error, { kind: 'cancelled' })
          if (failure.kind === 'cancelled')
            setStep({ at: 'wallets', prepared, preparedAt, pendingId: null })
          else fail(failure)
        })
    },
    [step, services, fail, sign]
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
  // Whether the balance read is still the one the sent request is about.
  // Once another reader, or nobody, is signed in here, the sheet says only
  // what the network did: the amount, the wallet and the balance are not
  // theirs.
  const own = 'address' in step && reading?.address === step.address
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

  let body: ReactNode = null
  if (nobody) {
    body = <SignedOutBody followed={followed} close={close} />
  } else if (blocked && gate.kind === 'loading') {
    // A live region unless the sheet's own loading line (sheets/
    // BalanceWithdraw.tsx) has just said these words: on a reopen, with
    // the services already loaded, this is the only one.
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
          No wallet is linked to your Quilltip account on {network}, so there is
          nowhere to send your balance. It is safe.
        </p>
        {closeButton()}
      </>
    )
  } else if (blocked && gate.kind === 'not-closing') {
    body = (
      <>
        <p className="qt-add__body" role="status">
          {/* Told from the server's figures (`openLeft`). Known limit: a
              paid withdrawal can still read as money added, with no note
              in this tab to follow, when the index has not applied the
              withdrawal's balance yet, when practice money was granted
              after it, or when money was added later. */}
          {gate.status === 'none' || gate.left === 'empty'
            ? 'No withdrawal is waiting on your balance. If you withdrew it, the money is in your wallet.'
            : gate.left === 'own-money'
              ? 'No withdrawal is waiting. Money was added to your balance, which cancelled it, so you can tip with your balance again.'
              : gate.left === 'practice-only'
                ? 'No withdrawal is waiting on your balance. If you withdrew it, the money is in your wallet. The practice money left in your balance stays there and can still be tipped.'
                : 'No withdrawal is waiting on your balance. If you withdrew it, the money is in your wallet. Adding money cancels a withdrawal.'}
        </p>
        {closeButton()}
      </>
    )
  } else if (blocked && gate.kind === 'locked') {
    const nothingOwn = reading ? nothingOwnWords(reading) : null
    const words = closingWords({
      ready: false,
      overdue: gate.unlock.overdue,
      unlocksAt: gate.unlock.unlocksAt?.getTime() ?? null,
      unlocksAround: gate.unlock.unlocksAround,
    })
    body = (
      <>
        <p className="qt-add__lead">{words.title}</p>
        <p className="qt-add__body">
          {nothingOwn === null
            ? 'The money you added can be withdrawn here once it unlocks. Until then it stays safe in your balance, and nothing is sent.'
            : nothingOwn}
        </p>
        {closeButton()}
      </>
    )
  } else if (stands) {
    const { prepared, note } =
      step.at === 'review' ? step : { prepared: null, note: null }
    const fee = prepared?.fee ?? null
    const highFee = fee ? withdrawalFeeWords('balance', fee) : null
    const feeOver = fee ? feeOverWords(fee, gate.amount) : null
    const feeCents = (stroops: string) =>
      price ? (Number(stroops) / 1e7) * price * 100 : null
    const about = dollars(gate.amount)
    body = (
      <div className="qt-add__step">
        <p className="qt-add__lead">
          Withdraw {tokens(gate.amount)} to your wallet.
        </p>
        <Rows
          rows={[
            {
              label: 'Amount',
              value: about
                ? `${tokens(gate.amount)} (${about})`
                : tokens(gate.amount),
            },
            {
              label: 'From',
              value: prepared ? (
                <>Your Quilltip balance · {whole(prepared.contractId)}</>
              ) : (
                'Your Quilltip balance'
              ),
              room: 'Your Quilltip balance · CB2O…\u2060TLFK',
            },
            {
              label: 'To',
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
        {about ? (
          <p className="qt-add__fine">
            Your wallet receives the exact amount in XLM. The dollar figure is
            at today’s price.
          </p>
        ) : null}
        {BigInt(gate.stays) > BigInt(0) ? (
          <p className="qt-add__fine">
            {practiceNow
              ? `${practiceNow} of practice money (${tokens(gate.stays)})`
              : `${tokens(gate.stays)} of practice money`}{' '}
            stays in your balance. It can only be tipped.
          </p>
        ) : null}
        {feeOver ? <p className="qt-add__fine">{feeOver}</p> : null}
        <AskingLine
          says={`Your wallet asks you to approve it on ${network}. Quilltip never holds your wallet’s keys.`}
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
            asks={`review|${gate.amount}|${address}`}
            variant="primary"
            size="l"
            block
            loading={!prepared}
            onClick={onWithdraw}
          >
            Withdraw {tokens(gate.amount)}
          </AskButton>
          <Button data-leaves="" variant="quiet" block onClick={close}>
            Not now
          </Button>
        </div>
      </div>
    )
  } else if (step.at === 'checking' || step.at === 'preparing') {
    // One quiet button at the foot, where the review has its own way out. On
    // a small phone the button that asks the wallet can be at that place:
    // the end of this wait holds presses (`useSettlingPresses`).
    body = (
      <>
        <p className="qt-add__body qt-add__status" role="status">
          <Spinner /> {slow ? STILL_GETTING_READY : GETTING_READY}
        </p>
        {slow ? (
          <Button variant="quiet" block onClick={close}>
            Close
          </Button>
        ) : null}
      </>
    )
  } else if (step.at === 'review' && gate.kind === 'ready') {
    // Nothing of the reader's own is left: the contract's withdraw then
    // sends nothing and ends the withdrawal. Practice money left can be
    // tipped again; with nothing left, the balance is no longer held.
    const { prepared } = step
    const highFee = withdrawalFeeWords('end', prepared.fee)
    const feeCents = price
      ? (Number(prepared.fee.stroops) / 1e7) * price * 100
      : null
    body = (
      <div className="qt-add__step">
        {/* Short words: the lead is large, and "withdrawal." alone is
            wider than a 320 px sheet at 200% text in a wide font. */}
        <p className="qt-add__lead">
          {BigInt(gate.stays) > BigInt(0)
            ? 'Nothing of yours to withdraw.'
            : 'Nothing left to withdraw.'}
        </p>
        <p className="qt-add__body">
          {BigInt(gate.stays) > BigInt(0)
            ? 'Nothing of your own is left in your balance to withdraw. Ending the withdrawal sends nothing to your wallet, and the practice money left in your balance can be tipped again.'
            : 'Nothing is left in your balance to withdraw. Ending the withdrawal sends nothing to your wallet, and your balance is no longer held for it.'}
        </p>
        <p className="qt-add__body">
          {prepared.fee.paidBy === 'quilltip'
            ? 'Quilltip pays the Stellar testnet network fee, and your wallet receives nothing.'
            : 'Your wallet pays a Stellar testnet network fee for this and receives nothing.'}
        </p>
        <Rows
          rows={[
            { label: 'Sent to your wallet', value: 'Nothing' },
            {
              label: 'Network fee',
              value: feeRow(
                prepared.fee.stroops,
                feeCents,
                prepared.fee.paidBy
              ),
              spoken: feeSpoken(
                prepared.fee.stroops,
                prepared.fee.paidBy,
                feeCents
              ),
            },
          ]}
        />
        {highFee ? <p className="qt-add__body">{highFee}</p> : null}
        <p className="qt-add__body">
          Your wallet asks you to approve it on {network}. Quilltip never holds
          your wallet’s keys.
        </p>
        {step.note ? (
          <p className="qt-add__body" role="status">
            {step.note}
          </p>
        ) : null}
        <div className="qt-add__actions">
          <AskButton
            asks={`review|${gate.amount}|${address}`}
            variant="primary"
            size="l"
            block
            onClick={onWithdraw}
          >
            {BALANCE_END_WITHDRAWAL_LABEL}
          </AskButton>
          <Button data-leaves="" variant="quiet" block onClick={close}>
            Not now
          </Button>
        </div>
      </div>
    )
  } else if (step.at === 'wallets') {
    body = (
      <WalletChoice
        title={`Withdraw to your ${network} wallet`}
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
          Withdraw on the device where your wallet is: sign in to Quilltip there
          and open your balance. Your balance is safe until then.
        </p>
        {closeButton()}
      </>
    )
  } else if (step.at === 'signing') {
    body = (
      <>
        <p className="qt-add__body" role="status">
          {step.nothingSent ? (
            <>
              Approve ending the withdrawal in your wallet on {network}. Nothing
              is sent to your wallet.
            </>
          ) : (
            <>
              Approve the withdrawal in your wallet. The money you added goes to{' '}
              {whole(step.prepared.reader.address)} on {network}.
            </>
          )}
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
                : ' Withdrawing.'
            : step.polled === 'SUCCESS'
              ? ` ${CONFIRMED} Your balance shows it as soon as Quilltip reads it back.`
              : step.slow
                ? ' Still checking. Stellar testnet is slow right now. You need not do anything: if it went through, your balance shows it, and if it did not, this says so and you can try again.'
                : ` ${step.nothingSent ? 'Ending the withdrawal' : `Withdrawing ${step.amount ? tokens(step.amount) : 'the money you added'}`}.${followed ? ' Waiting for Stellar testnet to confirm. You can close this; your balance updates by itself.' : ''}`}
        </p>
        <Button variant="secondary" block onClick={close}>
          Close
        </Button>
      </>
    )
  } else if (step.at === 'outcome') {
    body = (
      <>
        <p className="qt-add__body qt-add__status" role="status">
          <Spinner /> {step.end === 'cancelled' ? `${REQUEST_CANCELLED} ` : ''}
          {slow ? STILL_CHECKING_WITHDRAWAL : CHECKING_WITHDRAWAL}
        </p>
        {/* None for a request the reader did not approve: its review is back
            in a few seconds, and Withdraw would take the place of Close. */}
        {step.end === 'cancelled' ? null : (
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
          {!own
            ? CONFIRMED
            : step.sent === 'money'
              ? 'Withdrawn. The money is in your wallet.'
              : step.sent === 'nothing'
                ? 'The withdrawal has ended. Nothing was sent to your wallet.'
                : 'The withdrawal has ended. Your wallet shows what was sent to it.'}
        </p>
        {own && step.sent !== 'nothing' ? (
          <p className="qt-add__fine">
            {step.sent === 'money' ? 'It went' : 'Anything sent went'} to your
            wallet {whole(step.address)} on {network}.
          </p>
        ) : null}
        {own ? (
          <p className="qt-add__fine">
            {BigInt(reading.confirmed) > BigInt(0)
              ? 'The practice money left in your balance stays there and can still be tipped.'
              : 'Your Quilltip balance is empty now.'}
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
