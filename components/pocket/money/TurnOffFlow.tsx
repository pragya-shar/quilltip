'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/system/components/Button'
import { Icon } from '@/system/components/Icon'
import { Spinner } from '@/system/components/Spinner'
import { DoneIcon } from '@/system/icons'
import { failureView, type FailureView } from '@/lib/addMoney/failures'
import { needsNewRequest } from '@/lib/addMoney/freshness'
import {
  ReaderChanged,
  approveFor,
  followedAt,
  isForReaderNow,
  nobodyHere,
  prepareFor,
  submitFor,
  type ReaderRequest,
} from '@/lib/addMoney/requestReader'
import type { Sender } from '@/lib/addMoney/devices'
import {
  StepError,
  type AddMoneyServices,
  type StepFailure,
  type WalletConnection,
  type WalletRow,
} from '@/lib/addMoney/services'
import {
  FEE_CHECKING,
  FEE_NOT_KNOWN,
  FEE_TOO_HIGH,
  TURN_OFF_BODY,
  TURN_OFF_BODY_ALONE,
  TURN_OFF_GAP,
  TURN_OFF_GAP_ALONE,
  TURN_OFF_NOT_STOPPED,
  turnOffNotRecorded,
  turnOffSigningLine,
  turnOffStillOn,
  turnOffUnconfirmed,
  turnedOff,
  type WhichDevice,
} from '@/lib/addMoney/turnOffWords'
import { feeRow, feeSpoken, fromRow, networkName } from '@/lib/addMoney/words'
import { useReaderChange } from '@/hooks/addMoney/useReaderChange'
import { useSettlingPresses } from '@/hooks/addMoney/useSettlingPresses'
import { useStepFocus } from '@/hooks/addMoney/useStepFocus'
import { Held } from './Held'
import { Rows } from './Rows'
import { SignedOutBody } from './SignedOutBody'
import { WalletChoice } from './WalletChoice'

/** Whether Quilltip stopped every approval the press was for: `unanswered`
 * when at least one had no answer, and none was known to be refused. */
type Stop = 'stopped' | 'refused' | 'unanswered'

type Step =
  | { at: 'checking' }
  | { at: 'review'; reader: Sender; busy: boolean }
  /** The network has not recorded it yet. */
  | { at: 'unconfirmed'; reader: Sender; stop: Stop; note: string | null }
  | {
      at: 'wallets'
      prepared: ReaderRequest
      pendingId: string | null
      stop: Stop
    }
  | { at: 'signing'; prepared: ReaderRequest }
  | { at: 'confirming'; prepared: ReaderRequest; polled?: null }
  | { at: 'done' }
  | { at: 'problem'; view: FailureView }

/** What the wallet can be asked for. It is built beside the sheet: a node
 * that is slow, silent or too dear holds back no press. */
type Request =
  | { is: 'building' }
  | { is: 'ready'; prepared: ReaderRequest }
  | { is: 'refused'; why: StepFailure }

/** A fee as the network usually asks for this: its row keeps the room for
 * it from the start, so what comes in its place moves no button. */
const USUAL_FEE = '214213'

/**
 * Turn off quick tips for one device. Quilltip stops accepting tips from
 * it at once, on the press, which waits for nothing from the network; the
 * wallet then records it there with one approval that moves no money. A
 * cancelled or failed wallet step, or a network that cannot be asked now,
 * does not undo the first part, so this sheet never says "nothing changed".
 */
export function TurnOffFlow({
  services,
  keyId,
  device,
  close,
}: {
  services: AddMoneyServices
  keyId: number
  device: WhichDevice
  close: () => void
}) {
  const reading = services.useReading()
  const [step, setStep] = useState<Step>({ at: 'checking' })
  const [request, setRequest] = useState<Request>({ is: 'building' })
  /** The latest request asked for: an earlier one's answer is not used. */
  const builds = useRef(0)
  const [connection, setConnection] = useState<WalletConnection | null>(() =>
    services.connection()
  )
  const left = useRef(false)
  const made = useRef(false)
  // When each request was prepared: an old one is never signed.
  const preparedAt = useRef(new Map<string, number>())
  // Other approvals this browser holds whose stop Quilltip did not take:
  // the wallet turns off one key, so they would still be on.
  const othersOn = useRef(0)
  const message = useRef<HTMLDivElement>(null)
  /** Why the wallet cannot be asked now. */
  const why = request.is === 'refused' ? request.why : null
  // What the reader reads and can press: also what changes under a step.
  const shown =
    step.at !== 'unconfirmed'
      ? step.at
      : step.stop === 'stopped'
        ? why
          ? 'off-not-recorded'
          : 'off'
        : request.is === 'ready'
          ? 'wallet-only'
          : 'still-on'
  const settle = useSettlingPresses<HTMLDivElement>(shown)
  const address = reading?.address ?? null
  const userId = reading?.userId ?? null
  // Another account, nobody, or another wallet, before the wallet's answer
  // is sent: the key this sheet names is not theirs, and one of theirs can
  // have the same number. So the sheet ends, and nothing is sent.
  const end = () => {
    left.current = true
    close()
  }
  // Nobody: nothing more is asked or sent either, and the sheet says so. It
  // closes once someone signs in, as its key may not be theirs.
  const [ended, setEnded] = useState(false)
  useReaderChange(
    reading,
    step.at !== 'confirming' && step.at !== 'done',
    (now) => {
      if (now.userId) return end()
      left.current = true
      setEnded(true)
    }
  )
  useEffect(() => {
    if (ended && userId) close()
  }, [ended, userId, close])
  // Opened signed out: checked once someone is here. A request that is sent
  // is followed.
  const followed = followedAt(step)
  const signedOut = ended || (nobodyHere(reading) && !followed)

  // Focus follows a change of state; on opening it stays on the title.
  useStepFocus(signedOut ? 'signed-out' : shown, message)
  useEffect(() => {
    // Loaded while the sheet is read: the press opens the wallet at once.
    if (step.at === 'review' || step.at === 'unconfirmed') void services.warm()
  }, [step.at, services])
  useEffect(
    () => () => {
      left.current = true
      builds.current++
      if (made.current) void services.disconnect()
    },
    [services]
  )

  const asFailure = (error: unknown): StepFailure =>
    error instanceof StepError
      ? error.failure
      : { kind: 'refused', message: 'Quilltip could not prepare this.' }

  /** The request the wallet would be asked for, with its fee. */
  const build = (reader: Sender) => {
    const mine = ++builds.current
    setRequest({ is: 'building' })
    prepareFor(services, { kind: 'turn-off', keyId }, reader)
      .then((prepared) => {
        if (mine !== builds.current) return
        preparedAt.current.set(prepared.requestId, services.now())
        setRequest({ is: 'ready', prepared })
      })
      .catch((error) => {
        if (mine !== builds.current) return
        setRequest({ is: 'refused', why: asFailure(error) })
      })
  }

  // The approvals a press here is for: turning this device off stops every
  // live approval this browser holds; another device's row that one only.
  const others = (reading?.keys ?? []).filter(
    (k) => k.here && !k.revoked && k.keyId !== keyId
  )
  const key = reading?.keys.find((k) => k.keyId === keyId)
  const ids = [keyId, ...(key?.here ? others.map((k) => k.keyId) : [])]

  // Nothing is stopped by opening the sheet. Off already, by Quilltip's own
  // list, and nothing else for the press to stop: only the wallet is left.
  useEffect(() => {
    if (step.at !== 'checking' || !address) return
    const reader = { userId, address }
    setStep(
      key?.revoked && ids.length === 1
        ? { at: 'unconfirmed', reader, stop: 'stopped', note: null }
        : { at: 'review', reader, busy: false }
    )
    build(reader)
  }, [step.at, address]) // eslint-disable-line react-hooks/exhaustive-deps

  // Offline before the press: the stop could not go out either.
  useEffect(() => {
    if (step.at !== 'review' || step.busy || why?.kind !== 'offline') return
    const view = failureView(why, { balance: null, verb: 'approve' })
    if (view) setStep({ at: 'problem', view })
  }, [step, why])

  const confirm = (prepared: ReaderRequest, stop: Stop) => {
    const { reader } = prepared
    // Not recorded yet: the wallet can be asked again.
    const unconfirmed = (note: string | null = null) =>
      setStep({ at: 'unconfirmed', reader, stop, note })
    if (
      needsNewRequest(
        prepared,
        preparedAt.current.get(prepared.requestId) ?? 0,
        services.now()
      )
    ) {
      // Built again and shown again: the next press asks the wallet.
      unconfirmed()
      build(reader)
      return
    }
    const current = services.connection()
    if (!current || current.address !== reader.address) {
      setStep({ at: 'wallets', prepared, pendingId: null, stop })
      return
    }
    setStep({ at: 'signing', prepared })
    approveFor(services, prepared)
      .then(async (signed) => {
        if (left.current) return
        setStep({ at: 'confirming', prepared })
        const hash = await submitFor(services, signed, prepared)
        if (!left.current) setStep({ at: 'confirming', prepared, polled: null })
        const result = await services.poll(
          hash,
          prepared.maxTime,
          new AbortController().signal
        )
        if (result === 'SUCCESS') {
          // Off on the network: this browser's copy goes too (Quilltip may
          // not have been told, so its stop did not delete it).
          await services.forgetKey(keyId, reader.address).catch(() => {})
          if (!left.current) setStep({ at: 'done' })
          return
        }
        if (!left.current) unconfirmed()
      })
      .catch((error) => {
        if (left.current) return
        if (error instanceof ReaderChanged) return end()
        const failure = asFailure(error)
        const view =
          failure.kind === 'cancelled'
            ? null
            : failureView(failure, { balance: null, verb: 'approve' })
        unconfirmed(view?.body)
      })
  }

  const turnOff = (reader: Sender) => {
    if (step.at === 'review' && step.busy) return
    if (!reading) return
    // Quilltip stops the key at once, for whoever is signed in.
    if (!isForReaderNow(services, { reader })) return end()
    // The wallet is asked in this press only with the fee on the screen.
    const seen = request
    if (step.at !== 'review' && why) build(reader)
    setStep({ at: 'review', reader, busy: true })
    // When Quilltip cannot be told (it is catching up with Stellar
    // testnet, say), the wallet can still turn it off on the network.
    void Promise.allSettled(
      ids.map((id) => services.stopKey(id, reader.address))
    ).then((results) => {
      if (left.current) return
      const failed = results.flatMap((r) =>
        r.status === 'rejected' ? [r.reason as unknown] : []
      )
      if (failed.some((why) => why instanceof ReaderChanged)) return end()
      othersOn.current = results.filter(
        (r, i) => r.status === 'rejected' && ids[i] !== keyId
      ).length
      const stop: Stop =
        failed.length === 0
          ? 'stopped'
          : failed.some(refusedIt)
            ? 'refused'
            : 'unanswered'
      if (seen.is === 'ready') confirm(seen.prepared, stop)
      else setStep({ at: 'unconfirmed', reader, stop, note: null })
    })
  }

  const choose = (row: WalletRow, prepared: ReaderRequest, stop: Stop) => {
    const { reader } = prepared
    const back = (note: string | null = null) =>
      setStep({ at: 'unconfirmed', reader, stop, note })
    setStep({ at: 'wallets', prepared, pendingId: row.id, stop })
    services
      .connect(row.id)
      .then((c) => {
        if (left.current) return
        made.current = true
        setConnection(c)
        if (c.address === reader.address) return back()
        const view = failureView(
          {
            kind: 'wrong-account',
            expected: reader.address,
            actual: c.address,
          },
          { balance: null, verb: 'approve' }
        )
        back(view?.body)
      })
      .catch(() => {
        if (!left.current) back()
      })
  }

  const network = networkName()
  const price = reading?.priceUsd ?? null
  const feeCents = (stroops: string) =>
    price ? (Number(stroops) / 1e7) * price * 100 : null
  const fee = request.is === 'ready' ? request.prepared.fee : null
  const usual = feeRow(USUAL_FEE, feeCents(USUAL_FEE))
  const rows = [
    {
      label: 'Wallet',
      value: fromRow(
        connection?.address === address ? connection.walletName : null,
        address ?? ''
      ),
    },
    {
      label: 'Network fee',
      // Only a wallet reader pays it, and only a wallet's prompt shows it.
      show: fee ? fee.paidBy === 'wallet' : services.signer === 'wallet',
      value: (
        <Held as="span" room={usual}>
          {fee
            ? feeRow(fee.stroops, feeCents(fee.stroops), fee.paidBy)
            : request.is === 'building'
              ? FEE_CHECKING
              : why?.kind === 'fee-too-high'
                ? FEE_TOO_HIGH
                : FEE_NOT_KNOWN}
        </Held>
      ),
      spoken: fee
        ? feeSpoken(fee.stroops, fee.paidBy, feeCents(fee.stroops))
        : undefined,
    },
  ]

  let body: ReactNode = null
  if (signedOut) body = <SignedOutBody close={close} />
  else if (step.at === 'checking' || step.at === 'confirming') {
    body = (
      <p className="qt-add__body qt-add__status" role="status">
        <Spinner />{' '}
        {followed
          ? `Waiting for ${network} to confirm.`
          : step.at === 'confirming'
            ? 'Turning off.'
            : 'Checking.'}
      </p>
    )
  } else if (step.at === 'review') {
    body = (
      <div className="qt-add__step">
        <Held className="qt-add__body" room={TURN_OFF_BODY}>
          {why ? TURN_OFF_BODY_ALONE : TURN_OFF_BODY}
        </Held>
        <Held className="qt-add__fine" room={TURN_OFF_GAP}>
          {why ? TURN_OFF_GAP_ALONE : TURN_OFF_GAP}
        </Held>
        <Rows rows={rows} />
        <div className="qt-add__actions">
          <Button
            variant="primary"
            size="l"
            block
            loading={step.busy}
            onClick={() => turnOff(step.reader)}
          >
            Turn off quick tips
          </Button>
          <Button variant="quiet" block disabled={step.busy} onClick={close}>
            Not now
          </Button>
        </div>
      </div>
    )
  } else if (step.at === 'unconfirmed' && step.stop === 'stopped' && why) {
    const { reader } = step
    body = (
      <div className="qt-add__step">
        <p className="qt-add__body">{turnOffNotRecorded(device, why)}</p>
        <p className="qt-add__fine">{TURN_OFF_GAP_ALONE}</p>
        <div className="qt-add__actions">
          <Button variant="primary" size="l" block onClick={close}>
            Done
          </Button>
          <Button variant="quiet" block onClick={() => build(reader)}>
            Try again
          </Button>
        </div>
      </div>
    )
  } else if (step.at === 'unconfirmed' && shown === 'still-on') {
    const { reader, stop } = step
    body = (
      <div className="qt-add__step">
        <p className="qt-add__body">
          {turnOffStillOn(device, stop === 'refused')}
        </p>
        <div className="qt-add__actions">
          <Button
            variant="primary"
            size="l"
            block
            onClick={() => turnOff(reader)}
          >
            Try again
          </Button>
          <Button variant="quiet" block onClick={close}>
            Not now
          </Button>
        </div>
      </div>
    )
  } else if (step.at === 'unconfirmed') {
    const { stop } = step
    body = (
      <div className="qt-add__step">
        <p className="qt-add__body">
          {stop === 'stopped'
            ? turnOffUnconfirmed(device)
            : TURN_OFF_NOT_STOPPED}
        </p>
        {step.note ? <p className="qt-add__fine">{step.note}</p> : null}
        <Rows rows={rows} />
        <div className="qt-add__actions">
          <Button
            variant="primary"
            size="l"
            block
            loading={request.is === 'building'}
            onClick={() => {
              if (request.is === 'ready') confirm(request.prepared, stop)
            }}
          >
            Confirm in wallet
          </Button>
          <Button variant="quiet" block onClick={close}>
            Done
          </Button>
        </div>
      </div>
    )
  } else if (step.at === 'wallets') {
    const { prepared, stop } = step
    body = (
      <WalletChoice
        title={`Confirm with your ${network} wallet`}
        load={services.wallets}
        pendingId={step.pendingId}
        onChoose={(row) => choose(row, prepared, stop)}
        onNoWallet={() =>
          setStep({
            at: 'unconfirmed',
            reader: prepared.reader,
            stop,
            note: null,
          })
        }
      />
    )
  } else if (step.at === 'signing') {
    body = (
      <>
        <p className="qt-add__body" role="status">
          {turnOffSigningLine(device, network)}
        </p>
        <p className="qt-add__fine">Don’t see the request? Open your wallet.</p>
      </>
    )
  } else if (step.at === 'done') {
    body = (
      <div className="qt-add__step">
        <p className="qt-add__done">
          <Icon icon={DoneIcon} size={20} />{' '}
          {othersOn.current > 0
            ? 'This approval is off. Another approval on this device is still on: turn it off in Balance.'
            : turnedOff(device)}
        </p>
        <Button variant="primary" size="l" block onClick={close}>
          Done
        </Button>
      </div>
    )
  } else if (step.at === 'problem') {
    body = (
      <>
        <p className="qt-add__body">{step.view.body}</p>
        <Button
          variant="primary"
          size="l"
          block
          onClick={() => setStep({ at: 'checking' })}
        >
          Try again
        </Button>
        <Button variant="quiet" block onClick={close}>
          Cancel
        </Button>
      </>
    )
  }

  return (
    <div className="qt-add" ref={settle} data-step={step.at}>
      <div ref={message} className="qt-add__content">
        {body}
      </div>
    </div>
  )
}

/** Quilltip answered, and refused the stop. */
const refusedIt = (why: unknown): boolean =>
  why instanceof StepError &&
  why.failure.kind === 'refused' &&
  !why.failure.unreached
