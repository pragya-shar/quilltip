'use client'

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { Button } from '@/system/components/Button'
import { Icon } from '@/system/components/Icon'
import { Spinner } from '@/system/components/Spinner'
import { DoneIcon } from '@/system/icons'
import { formatTokenAmount } from '@/lib/payments/money'
import { shortAddress } from '@/lib/payments/format'
import type { EarningsView } from '@/lib/pocket/types'
import { needsNewRequest } from '@/lib/addMoney/freshness'
import { ReaderChanged } from '@/lib/addMoney/requestReader'
import type { FailureView } from '@/lib/addMoney/failures'
import {
  StepError,
  type PreparedRequest,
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
import { REQUEST_CANCELLED, askNetwork, within } from '@/lib/pocket/askNetwork'
import {
  AFTER_CONFIRM_READ_MS,
  CANCELLED_AND_PAID,
  CHECKING_EARNINGS,
  PREPARE_MS,
  SERVER_WITHDRAWAL_ON,
  STILL_CHECKING_EARNINGS,
  approveWhileOff,
  bounded,
  claimFailureView,
  claimOutcomeView,
  clearSentClaim,
  collectedAt,
  collectedSince,
  earningsReady,
  peekSentClaim,
  rememberCollected,
  sendNotedClaim,
  sentClaim,
  type ClaimServices,
} from '@/lib/pocket/claim'
import { useSettlingPresses } from '@/hooks/addMoney/useSettlingPresses'
import { useStepFocus } from '@/hooks/addMoney/useStepFocus'
import { withdrawalMoney } from '@/lib/pocket/withdrawal'
import {
  USUAL_WITHDRAWAL_FEE,
  feeOverWords,
  withdrawalFeeWords,
} from '@/lib/pocket/withdrawalFee'
import { FEE_CHECKING } from '@/lib/addMoney/turnOffWords'
import { EARNINGS_PAID_IN_XLM, EARNINGS_WITHDRAW_LEAD } from '../copy'
import { AskButton } from './AskButton'
import { AskingLine } from './AskingLine'
import { AwayBody, type Here } from './AwayBody'
import { Rows } from './Rows'
import { WalletChoice } from './WalletChoice'

/** After this long, the waiting line says the network is slow. */
const SLOW_MS = 20_000

/** The room of an amount that neither the contract nor the earnings have
 * said yet, in stroops. */
const USUAL_AMOUNT = '1234567890'

/** After the network confirmed, this long without the earnings read back:
 * the line says nothing more is needed. */
const LATE_MS = 20_000

type Ready = {
  prepared: PreparedRequest
  preparedAt: number
  /** Stroops the contract held for the writer when this was prepared. */
  amount: string
  /** Stroops the earnings read as available then; null when not known. */
  read: string | null
}

/** A claim that did not go through as far as this page saw, with what the
 * server counted as paid to the wallet at its press; or one the writer did
 * not approve, with its review. */
type Ended =
  | {
      end: 'failed' | 'expired'
      sent: SentRequest | undefined
      before: string | null
    }
  | { end: 'cancelled'; review: Ready }

type Step =
  | { at: 'checking' }
  /** The contract holds nothing for the writer: no wallet step. */
  | { at: 'nothing' }
  | ({ at: 'review'; note: string | null } & Ready)
  | ({ at: 'wallets'; pendingId: string | null } & Ready)
  | ({ at: 'signing' } & Ready)
  /** No wallet can connect on this device. */
  | { at: 'elsewhere' }
  | {
      at: 'sending'
      /** Stroops as reviewed; null when followed after a reload. */
      amount: string | null
      hash: string | null
      /** What the server counted as paid to the wallet at the press, in
       * stroops; null when not known (followed after a reload). */
      before: string | null
      /** The network's own answer; done also waits for the read back. */
      polled?: 'SUCCESS' | null
      /** Stroops the contract paid, from the confirmed transaction's own
       * return value; null until read, or when it cannot be read. */
      paid: string | null
      slow: boolean
      late: boolean
    }
  /** Followed after a reload and confirmed by the network: the earnings
   * show it once read; no figure of the sheet's own. */
  | { at: 'confirmed' }
  /** Confirmed and read back. `paid`: what the contract returned, from
   * the transaction itself; null when that could not be read, and then no
   * figure is said (the paid figure's growth can hold another claim). */
  | { at: 'done'; paid: string | null }
  /** Confirmed, and the contract paid nothing: the earnings were already
   * collected (to this same wallet: a claim pays no one else). */
  | { at: 'already' }
  /** Another tab can have collected the earnings: the contract is read
   * before the sheet says anything of the money. */
  | { at: 'outcome'; ended: Ended; slow: boolean }
  | { at: 'problem'; view: FailureView }

/** Steps of a request that is not sent. */
const UNSENT = new Set<Step['at']>([
  'nothing',
  'review',
  'wallets',
  'signing',
  'elsewhere',
])

/**
 * A writer withdraws their earnings with their own wallet (`Tab.claim`)
 * while Quilltip's withdrawal is off, in the Withdraw sheet: the contract's
 * amount and the fee first, one wallet approval, then Withdrawn once
 * Stellar testnet confirms it and the earnings read back show it. The
 * writer's wallet pays the network fee. Every state changes in place and
 * says what did and did not move.
 */
export function ClaimFlow({
  services,
  address,
  who,
  linked,
  earnings,
  allowed,
  close,
  loadingSaid = false,
}: {
  services: ClaimServices
  /** The writer's verified wallet: it signs, and it receives. */
  address: string
  /** Whether this writer is here. While not, the sheet shows none of their
   * figures; a claim that was sent is followed all the same. */
  who: Here
  /** The wallet linked now: asked before the wallet, and before the send. */
  linked: () => string | null | undefined
  /** The earnings, live: the read back of a confirmed claim. */
  earnings: EarningsView
  /** Quilltip's own withdrawal is still off: asked before the wallet, and
   * before the send. Undefined while that is not read. */
  allowed: () => boolean | undefined
  close: () => void
  /** The sheet has just said "Checking your earnings." while the services
   * loaded, so this flow does not say it again. */
  loadingSaid?: boolean
}) {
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
  const shown = who === 'here' ? step.at : who
  const settle = useSettlingPresses<HTMLDivElement>(
    shown,
    undefined,
    who === 'here' && step.at === 'outcome' && step.ended.end !== 'cancelled'
  )
  // The server's figures now, for the press: never a render's copy.
  const exact = earnings.status === 'ready' ? earnings.exact : null
  const collected = useRef<string | null>(null)
  collected.current = exact?.collected ?? null
  const available = useRef<string | null>(null)
  available.current = exact?.available ?? null
  // A claim this tab sent and has not seen end (session storage), read
  // only: the checking step follows it.
  const pending = peekSentClaim(address, services.now())
  // The review stands from the start, its button busy until the contract is
  // read and the request built, so nothing the writer presses moves as it is
  // ready. Not while a claim is followed.
  const stands =
    who === 'here' &&
    (step.at === 'review' || (step.at === 'checking' && !pending))

  // One step for the focus, from the wait on.
  useStepFocus(stands ? 'review' : shown, message)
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
      /** The claim it ended, once the wallet had approved it. */
      claim?: { sent?: SentRequest; before: string | null }
    ) => {
      if (left.current) return
      if (failure.kind === 'failed' || failure.kind === 'expired')
        return setStep({
          at: 'outcome',
          ended: {
            end: failure.kind,
            sent: claim?.sent,
            before: claim?.before ?? null,
          },
          slow: false,
        })
      const view = claimFailureView(failure)
      if (view) setStep({ at: 'problem', view })
    },
    []
  )

  const asFailure = (error: unknown, fallback: StepFailure): StepFailure =>
    error instanceof StepError ? error.failure : fallback

  /** The network confirmed the claim being followed. */
  const confirmed = useCallback(
    async (hash: string, before: string | null) => {
      // The contract holds nothing more for this claim, so nothing is left
      // to follow. A sheet opened from here reads the contract again and
      // finds it empty.
      clearSentClaim(hash)
      // What it paid, read from the transaction itself, within a short
      // time: a read that hangs never holds the step.
      const paid = await within(
        services.paid(hash),
        AFTER_CONFIRM_READ_MS,
        null
      )
      if (left.current) return
      if (paid === '0' || before === null) {
        // Nothing paid, or nothing to read back against.
        setStep(paid === '0' ? { at: 'already' } : { at: 'confirmed' })
        return
      }
      setStep((s) =>
        s.at === 'sending' ? { ...s, polled: 'SUCCESS', paid } : s
      )
    },
    [services]
  )

  /** Follows a sent claim to its answer: the network's, then the earnings
   * read back (the effect below). */
  const follow = useCallback(
    (hash: string, maxTime: number, before: string | null) => {
      const claim = { sent: { hash, maxTime }, before }
      services
        .poll(hash, maxTime, new AbortController().signal)
        .then((result) => {
          if (result === 'SUCCESS') return confirmed(hash, before)
          // Refused: it can no longer pay. One that ran out of time stays
          // noted until the network has said so too: a reopened sheet
          // follows the same claim.
          if (result === 'FAILED') clearSentClaim(hash)
          fail({ kind: result === 'FAILED' ? 'failed' : 'expired' }, claim)
        })
        .catch(() => fail({ kind: 'expired' }, claim))
    },
    [services, fail, confirmed]
  )

  // Checking: a claim this tab sent is followed, never sent again;
  // otherwise the contract is read and the request built before the review.
  useEffect(() => {
    if (step.at !== 'checking' || who !== 'here') return
    const earlier = sentClaim(address, services.now())
    if (earlier) {
      const before = collectedAt(earlier.hash)
      setStep({
        at: 'sending',
        amount: null,
        hash: earlier.hash,
        before,
        polled: null,
        paid: null,
        slow: false,
        late: false,
      })
      follow(earlier.hash, earlier.maxTime, before)
      return
    }
    const n = ++attempt.current
    const read = available.current
    bounded(services.prepareClaim(address), PREPARE_MS)
      .then(({ amount, prepared }) => {
        if (!isCurrent(n)) return
        setStep(
          prepared
            ? {
                at: 'review',
                prepared,
                preparedAt: services.now(),
                amount,
                read: read ?? available.current,
                note: null,
              }
            : { at: 'nothing' }
        )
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
  }, [step.at, who, address, services, follow, fail])

  // The request is this wallet's only: with another one linked, with nobody
  // known to be signed in, or before Quilltip's own withdrawal is read, the
  // wallet is not asked and nothing is sent. The sheet reads and reviews
  // again once its writer is here.
  const again = useCallback(() => {
    attempt.current++
    setStep({ at: 'checking' })
  }, [])
  const isTheirs = useCallback(
    () => linked() === address && allowed() !== undefined,
    [linked, address, allowed]
  )
  const stillTheirs = useCallback(() => {
    if (isTheirs()) return true
    again()
    return false
  }, [isTheirs, again])
  // The earnings changed since this review was made: another amount, or
  // nothing, is shown first. Reading against reading: the contract can be
  // ahead of what the earnings read, and that is no change. Neither is a
  // reading that is not known.
  const changed = useCallback(
    ({ read }: Ready) =>
      read !== null && available.current !== null && read !== available.current,
    []
  )
  // Signed out before the request is sent: it ends, also with the wallet
  // open. A problem stays for its writer.
  useLayoutEffect(() => {
    if (who === 'signed-out' && UNSENT.has(step.at)) again()
  }, [who, step.at, again])

  // What became of the earnings, after a claim that did not pay them: asked
  // until the network answers. A claim the writer did not approve goes back
  // to its review soon, answer or not.
  const ended = step.at === 'outcome' ? step.ended : null
  useEffect(() => {
    if (!ended) return
    const read = available.current
    if (ended.end === 'cancelled')
      return askNetwork(
        () => services.earningsNow(address),
        true,
        (left) =>
          setStep(
            left === BigInt(0)
              ? { at: 'problem', view: CANCELLED_AND_PAID }
              : typeof left === 'bigint'
                ? {
                    at: 'review',
                    ...ended.review,
                    // It pays what the contract holds, as just read: the
                    // next press need not show it first.
                    amount: left.toString(),
                    read: read ?? ended.review.read,
                    note: `${REQUEST_CANCELLED} ${earningsReady(left)}`,
                  }
                : { at: 'review', ...ended.review, note: REQUEST_CANCELLED }
          )
      )
    const { end, sent, before } = ended
    return askNetwork(
      () => services.earningsNow(address, sent),
      false,
      (left) => {
        if (typeof left === 'bigint') {
          if (sent) clearSentClaim(sent.hash)
          setStep({ at: 'problem', view: claimOutcomeView(end, left) })
        } else if (sent) {
          // Paid by this very claim: only its answer was lost here.
          setStep({
            at: 'sending',
            amount: null,
            hash: sent.hash,
            before,
            polled: null,
            paid: null,
            slow: false,
            late: false,
          })
          void confirmed(sent.hash, before)
        }
      }
    )
  }, [ended, address, services, confirmed])

  /** The writer did not approve the claim: it ends, and the sheet goes back
   * to its review. */
  const cancelled = useCallback((review: Ready) => {
    attempt.current++
    setStep({
      at: 'outcome',
      ended: { end: 'cancelled', review },
      slow: false,
    })
  }, [])

  const sign = useCallback(
    (ready: Ready) => {
      if (!stillTheirs()) return
      // Quilltip's own withdrawal came on: the wallet is not asked.
      if (!allowed()) {
        fail({ kind: 'refused', message: SERVER_WITHDRAWAL_ON, retry: false })
        return
      }
      const n = ++attempt.current
      const { payload, maxTime } = ready.prepared
      const preparedHash = payload.kind === 'tx' ? payload.hash : null
      let before: string | null = null
      setStep({ at: 'signing', ...ready })
      // Cancelled while the wallet was open, no longer known to be this
      // writer's, or Quilltip's own withdrawal came on meanwhile: dropped,
      // never sent (lib/pocket/claim.ts).
      approveWhileOff({
        approve: () =>
          services.approve(ready.prepared, address, undefined, isTheirs),
        drop: (signed) => services.drop(signed),
        allowed: () => allowed() === true,
        current: () => isCurrent(n) && stillTheirs(),
      })
        .then(async (signed) => {
          if (!signed) return
          before = collected.current
          if (preparedHash && before !== null)
            rememberCollected(preparedHash, before)
          setStep({
            at: 'sending',
            amount: ready.amount,
            hash: null,
            before,
            paid: null,
            slow: false,
            late: false,
          })
          // Noted before it is sent (lib/pocket/claim.ts).
          const hash = await sendNotedClaim({
            address,
            preparedHash,
            maxTime,
            ledgerOffset: ready.prepared.ledgerOffset,
            submit: () => services.submit(signed, ready.prepared, isTheirs),
          })
          if (before !== null && hash !== preparedHash)
            rememberCollected(hash, before)
          setStep((s) =>
            s.at === 'sending' ? { ...s, hash, polled: null } : s
          )
          follow(hash, maxTime, before)
        })
        .catch((error) => {
          if (!isCurrent(n)) return
          if (error instanceof ReaderChanged) return again()
          const failure = asFailure(error, {
            kind: 'wallet-failed',
            message: 'Your wallet reported a problem.',
          })
          if (failure.kind === 'cancelled') cancelled(ready)
          else
            fail(failure, {
              ...(preparedHash && { sent: { hash: preparedHash, maxTime } }),
              before,
            })
        })
    },
    [
      address,
      services,
      allowed,
      isTheirs,
      stillTheirs,
      again,
      cancelled,
      fail,
      follow,
    ]
  )

  // Withdrawn: this claim confirmed by the network, and the server's paid
  // figure grown since the press. The poll alone is not enough.
  useEffect(() => {
    if (step.at !== 'sending' || step.polled !== 'SUCCESS') return
    if (step.before === null) return
    if (collectedSince(earnings, step.before) === null) return
    if (step.hash) clearSentClaim(step.hash)
    // The figure only from the transaction's own return value.
    setStep({ at: 'done', paid: step.paid })
  }, [step, earnings])

  const slow = 'slow' in step && step.slow
  const confirmedAt = step.at === 'sending' ? (step.polled ?? null) : null
  const timed = 'slow' in step && !confirmedAt
  useEffect(() => {
    if (!timed || slow) return
    const timer = setTimeout(
      () => setStep((s) => ('slow' in s ? { ...s, slow: true } : s)),
      SLOW_MS
    )
    return () => clearTimeout(timer)
  }, [step.at, timed, slow])
  useEffect(() => {
    if (confirmedAt !== 'SUCCESS') return
    const timer = setTimeout(
      () => setStep((s) => (s.at === 'sending' ? { ...s, late: true } : s)),
      LATE_MS
    )
    return () => clearTimeout(timer)
  }, [confirmedAt])

  // The review a press acted on: a second press on the same review, before
  // the sheet moves on, does nothing. A review shown again (after a
  // decline, or a wallet connected) is a new one and takes a press.
  const pressed = useRef<Step | null>(null)
  const onWithdraw = useCallback(() => {
    if (step.at !== 'review') return
    if (pressed.current === step) return
    pressed.current = step
    if (!stillTheirs()) return
    const now = services.now()
    const ready: Ready = {
      prepared: step.prepared,
      preparedAt: step.preparedAt,
      amount: step.amount,
      read: step.read,
    }
    // Old, near its time bound, or of earnings that changed since: read and
    // built again, shown again first.
    if (
      needsNewRequest(step.prepared, step.preparedAt, now) ||
      changed(ready)
    ) {
      setStep({ at: 'checking' })
      return
    }
    if (!allowed()) {
      fail({ kind: 'refused', message: SERVER_WITHDRAWAL_ON, retry: false })
      return
    }
    const current = services.connection()
    if (!current || current.address !== address) {
      setStep({ at: 'wallets', ...ready, pendingId: null })
      return
    }
    sign(ready)
  }, [step, services, address, allowed, stillTheirs, changed, fail, sign])

  const choose = useCallback(
    (row: WalletRow) => {
      if (step.at !== 'wallets') return
      const ready: Ready = {
        prepared: step.prepared,
        preparedAt: step.preparedAt,
        amount: step.amount,
        read: step.read,
      }
      setStep({ ...step, pendingId: row.id })
      const n = attempt.current
      services
        .connect(row.id)
        .then((c) => {
          if (!isCurrent(n)) return
          madeConnection.current = true
          setConnection(c)
          // Another account than the writer's: refused before the wallet
          // is asked to sign anything.
          if (c.address !== address) {
            fail({
              kind: 'wrong-account',
              expected: address,
              actual: c.address,
            })
            return
          }
          if (changed(ready)) return again()
          // An extension answers in this page: this press asks it to sign.
          // A web wallet opens a window, which needs a fresh press.
          if (
            row.access === 'installed' &&
            !needsNewRequest(ready.prepared, ready.preparedAt, services.now())
          )
            sign(ready)
          else
            setStep({
              at: 'review',
              ...ready,
              note: `${c.walletName} is connected. Tap Withdraw to approve it there.`,
            })
        })
        .catch((error) => {
          // The request it was for ended meanwhile: its end says nothing.
          if (!isCurrent(n)) return
          const failure = asFailure(error, { kind: 'cancelled' })
          if (failure.kind === 'cancelled')
            setStep({ at: 'wallets', ...ready, pendingId: null })
          else fail(failure)
        })
    },
    [step, services, address, changed, again, fail, sign]
  )

  // The dollars "Your earnings" states for the amount under review
  // ("Arrived"), while the contract's amount is the one the earnings read
  // (`withdrawalMoney`, as Quilltip's own withdrawal shows it). Kept from
  // the review on: once the claim is paid, the earnings read back is zero.
  const counted = useRef<{ amount: string; display: string } | null>(null)
  if (step.at === 'review') {
    const money = withdrawalMoney(earnings, step.amount)
    counted.current = money
      ? { amount: step.amount, display: money.display }
      : null
  }

  // Every way on from a problem reads and reviews again: a claim pays what
  // the contract holds then, which can be another amount than the one the
  // writer pressed Withdraw on, or nothing.
  const retry = useCallback(() => {
    if (step.at !== 'problem') return
    if (
      step.view.action === 'connect-again' ||
      step.view.action === 'choose-another'
    ) {
      void services.disconnect()
      setConnection(null)
    }
    setStep({ at: 'checking' })
  }, [step, services])

  // ---------------------------------------------------------------------
  const network = networkName()
  const tokens = (stroops: string) => formatTokenAmount(stroops)
  // "16.2 XLM ($1.95)": XLM leads, as the wallet shows it, with the dollars
  // the page states for this same amount; XLM alone when they are not known.
  const paidOut = (stroops: string) =>
    counted.current?.amount === stroops
      ? `${tokens(stroops)} (${counted.current.display})`
      : tokens(stroops)
  const closeButton = (label = 'Close') => (
    <Button variant="primary" size="l" block onClick={close}>
      {label}
    </Button>
  )

  let body: ReactNode = null
  if (who !== 'here') {
    body = <AwayBody who={who} close={close} />
  } else if (stands) {
    const ready = step.at === 'review' ? step : null
    const fee = ready?.prepared.fee ?? null
    const highFee = fee ? withdrawalFeeWords('earnings', fee) : null
    const feeOver = ready
      ? feeOverWords(ready.prepared.fee, ready.amount)
      : null
    // The room of the amount the earnings read, which the contract's own
    // takes the place of.
    const arrived = exact?.available ?? null
    const arrivedMoney = withdrawalMoney(earnings, arrived)
    body = (
      <div className="qt-add__step">
        <p className="qt-add__lead">{EARNINGS_WITHDRAW_LEAD}</p>
        <Rows
          rows={[
            {
              label: 'Amount',
              value: ready ? paidOut(ready.amount) : FEE_CHECKING,
              room: `${tokens(arrived ?? USUAL_AMOUNT)}${arrivedMoney ? ` (${arrivedMoney.display})` : ''}`,
            },
            { label: 'From', value: 'Your Quilltip earnings' },
            {
              label: 'To',
              value:
                connection?.address === address
                  ? `${connection.walletName} · ${unbroken(address)}`
                  : unbroken(address),
            },
            {
              label: 'Network fee',
              value: fee ? feeRow(fee.stroops, null, fee.paidBy) : FEE_CHECKING,
              spoken: fee ? feeSpoken(fee.stroops, fee.paidBy) : undefined,
              room: feeRow(USUAL_WITHDRAWAL_FEE, null),
            },
          ]}
        />
        {highFee ? <p className="qt-add__body">{highFee}</p> : null}
        <p className="qt-add__fine">
          Withdraws everything that has arrived, as Stellar testnet counts it
          now.
        </p>
        <p className="qt-add__fine">{EARNINGS_PAID_IN_XLM}</p>
        {feeOver ? <p className="qt-add__fine">{feeOver}</p> : null}
        <AskingLine
          says={`Your wallet asks you to approve it on ${network}. Quilltip never holds your wallet’s keys.`}
          waits={ready ? null : 'Checking your earnings.'}
          heard={loadingSaid}
          quiet={Boolean(ready?.note)}
        />
        {ready?.note ? (
          <p className="qt-add__body" role="status">
            {ready.note}
          </p>
        ) : null}
        <div className="qt-add__actions">
          <AskButton
            asks={`review|${ready?.amount}|${address}`}
            variant="primary"
            size="l"
            block
            loading={!ready}
            onClick={onWithdraw}
          >
            Withdraw
          </AskButton>
          <Button data-leaves="" variant="quiet" block onClick={close}>
            Not now
          </Button>
        </div>
      </div>
    )
  } else if (step.at === 'checking') {
    // While a sent claim is followed: the next step says it.
    body = (
      <p className="qt-add__body qt-add__status">
        <Spinner /> Checking your earnings.
      </p>
    )
  } else if (step.at === 'nothing') {
    body = (
      <>
        <p className="qt-add__body" role="status">
          Nothing is ready to withdraw to this wallet on {network} right now.
          Your earnings may have been withdrawn already, or they may be held for
          a wallet you linked before.
        </p>
        {closeButton()}
      </>
    )
  } else if (step.at === 'wallets') {
    body = (
      <WalletChoice
        title={`Withdraw to your ${network} wallet`}
        load={services.wallets}
        pendingId={step.pendingId}
        onChoose={choose}
        onNoWallet={() => setStep({ at: 'elsewhere' })}
        note={`Connect the wallet your earnings go to, ${unbroken(address)}.`}
      />
    )
  } else if (step.at === 'elsewhere') {
    body = (
      <>
        <p className="qt-add__body">
          Withdraw on the device where your wallet is: sign in to Quilltip there
          and open your earnings. Your earnings stay here until then.
        </p>
        {closeButton()}
      </>
    )
  } else if (step.at === 'signing') {
    body = (
      <>
        <p className="qt-add__body" role="status">
          Approve the withdrawal in your wallet. It sends your earnings to{' '}
          {whole(address)} on {network}.
        </p>
        <p className="qt-add__fine">Don’t see the request? Open your wallet.</p>
        <Button
          data-leaves=""
          variant="quiet"
          block
          // This request ends; the sheet does not.
          onClick={() =>
            cancelled({
              prepared: step.prepared,
              preparedAt: step.preparedAt,
              amount: step.amount,
              read: step.read,
            })
          }
        >
          Cancel
        </Button>
      </>
    )
  } else if (step.at === 'sending') {
    const confirmed = step.polled === 'SUCCESS'
    body = (
      <>
        <p className="qt-add__body qt-add__status" role="status">
          {confirmed && step.late ? null : <Spinner />}
          {confirmed
            ? step.late
              ? 'Stellar testnet confirmed it. Your earnings are updating. You need not do anything, and you can close this.'
              : ' Stellar testnet confirmed it. Your earnings show it as soon as Quilltip reads it back.'
            : step.slow
              ? ' Still checking. Stellar testnet is slow right now. You need not do anything: if it went through, your earnings show it, and if it did not, this says so and you can try again.'
              : ` Withdrawing ${step.amount ? paidOut(step.amount) : 'your earnings'}.${step.polled === null ? ' Waiting for Stellar testnet to confirm. You can close this; your earnings update by themselves.' : ''}`}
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
          {slow ? STILL_CHECKING_EARNINGS : CHECKING_EARNINGS}
        </p>
        {/* None for a request the writer did not approve: its review is back
            in a few seconds, and Withdraw would take the place of Close. */}
        {end === 'cancelled' ? null : (
          <Button variant="secondary" block onClick={close}>
            Close
          </Button>
        )}
      </>
    )
  } else if (step.at === 'confirmed') {
    body = (
      <>
        <p className="qt-add__body" role="status">
          Stellar testnet confirmed your withdrawal. Your earnings show it as
          soon as Quilltip reads it back.
        </p>
        {closeButton()}
      </>
    )
  } else if (step.at === 'done') {
    body = (
      <div className="qt-add__step">
        <p className="qt-add__done" role="status">
          <Icon icon={DoneIcon} size={20} />{' '}
          {step.paid
            ? `Withdrawn. ${paidOut(step.paid)} is in your wallet.`
            : `Withdrawn. ${network} confirmed it, and your earnings are in your wallet.`}
        </p>
        <p className="qt-add__fine">
          It went to your wallet {whole(address)} on {network}.
        </p>
        {closeButton('Done')}
      </div>
    )
  } else if (step.at === 'already') {
    body = (
      <>
        <p className="qt-add__body" role="status">
          These earnings were already collected to your wallet. Nothing more was
          sent, and your wallet paid the network fee.
        </p>
        {closeButton()}
      </>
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
      className="qt-add qt-claim"
      ref={settle}
      data-step={step.at}
      data-sheet="earnings-withdraw"
    >
      <div ref={message} className="qt-add__content">
        {body}
      </div>
      <p className="qt-add__foot">{TESTNET_FOOT}</p>
    </div>
  )
}

/** A short address as text that never breaks after its ellipsis (a line
 * may break after "…" otherwise): a word joiner holds the two halves. */
function unbroken(address: string) {
  return shortAddress(address).replace('…', '…\u2060')
}

/** A short address kept on one line where the sheet allows it. */
function whole(address: string) {
  return <span className="qt-add__address">{shortAddress(address)}</span>
}
