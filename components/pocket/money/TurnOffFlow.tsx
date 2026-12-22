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
  isForReaderNow,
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
  TURN_OFF_BODY,
  TURN_OFF_GAP,
  TURN_OFF_NOT_STOPPED,
  TURN_OFF_UNCONFIRMED,
  feeRow,
  feeSpoken,
  fromRow,
  networkName,
  turnOffSigningLine,
} from '@/lib/addMoney/words'
import { useReaderChange } from '@/hooks/addMoney/useReaderChange'
import { useSentRequest } from '@/hooks/addMoney/useSentRequest'
import { useSettlingPresses } from '@/hooks/addMoney/useSettlingPresses'
import { useStepFocus } from '@/hooks/addMoney/useStepFocus'
import { Rows } from './Rows'
import { SignedOutBody } from './SignedOutBody'
import { WalletChoice } from './WalletChoice'

type Step =
  | { at: 'checking' }
  | { at: 'review'; prepared: ReaderRequest; busy: boolean }
  /**
   * The wallet has not confirmed it yet. `stopped`: off in Quilltip; false
   * when Quilltip could not be told, so only the wallet can turn it off.
   */
  | {
      at: 'unconfirmed'
      prepared: ReaderRequest
      note: string | null
      stopped: boolean
    }
  /** The request was old: prepared again before the wallet is asked. */
  | { at: 'refreshing'; stopped: boolean }
  | {
      at: 'wallets'
      prepared: ReaderRequest
      pendingId: string | null
      stopped: boolean
    }
  | { at: 'signing'; prepared: ReaderRequest }
  | { at: 'confirming'; prepared: ReaderRequest }
  | { at: 'done' }
  | { at: 'problem'; view: FailureView }

/**
 * Turn off quick tips for one device. Quilltip stops accepting tips from
 * it at once, on the press; the wallet then records it on the network with
 * one approval that moves no money. A cancelled or failed wallet step does
 * not undo the first part, so this sheet never says "nothing changed".
 */
export function TurnOffFlow({
  services,
  keyId,
  close,
}: {
  services: AddMoneyServices
  keyId: number
  close: () => void
}) {
  const reading = services.useReading()
  const [step, setStep] = useState<Step>({ at: 'checking' })
  const [connection, setConnection] = useState<WalletConnection | null>(() =>
    services.connection()
  )
  const left = useRef(false)
  // Quilltip was told, or the wallet's request was sent.
  const { sent, sending, answered } = useSentRequest(`turn-off ${keyId}`)
  const made = useRef(false)
  // When each request was prepared: an old one is never signed.
  const preparedAt = useRef(new Map<string, number>())
  // Other approvals this browser holds whose stop Quilltip did not take:
  // the wallet turns off one key, so they would still be on.
  const othersOn = useRef(0)
  const message = useRef<HTMLDivElement>(null)
  const settle = useSettlingPresses<HTMLDivElement>(step.at)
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
  const [ended, setEnded] = useState<'no' | 'ended' | null>(null)
  useReaderChange(
    reading,
    step.at !== 'confirming' && step.at !== 'done',
    (now) => {
      if (now.userId) return end()
      left.current = true
      setEnded(sent.current ? 'ended' : 'no')
    }
  )
  useEffect(() => {
    if (ended && userId) close()
  }, [ended, userId, close])
  // Opened signed out: what was sent before is not known. Checked once
  // someone is here.
  const signedOut =
    ended ?? (nobodyHere(reading) && step.at === 'checking' ? 'ended' : null)

  // Focus follows a change of state; on opening it stays on the title.
  useStepFocus(signedOut ? 'signed-out' : step.at, message)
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

  const asFailure = (error: unknown): StepFailure =>
    error instanceof StepError
      ? error.failure
      : { kind: 'refused', message: 'Quilltip could not prepare this.' }

  // The fee comes from the built request, before anything is asked.
  useEffect(() => {
    if (step.at !== 'checking' || !address) return
    let alive = true
    prepareFor(services, { kind: 'turn-off', keyId }, { userId, address })
      .then((prepared) => {
        if (!alive) return
        preparedAt.current.set(prepared.requestId, services.now())
        setStep({ at: 'review', prepared, busy: false })
      })
      .catch((error) => {
        if (!alive) return
        const view = failureView(asFailure(error), {
          balance: null,
          verb: 'approve',
        })
        if (view) setStep({ at: 'problem', view })
      })
    return () => {
      alive = false
    }
  }, [step.at, address, userId, keyId, services])

  /** Prepared again, then shown again: the next press asks the wallet. */
  const refresh = (stopped: boolean) => {
    if (!address) return
    setStep({ at: 'refreshing', stopped })
    prepareFor(services, { kind: 'turn-off', keyId }, { userId, address })
      .then((fresh) => {
        if (left.current) return
        preparedAt.current.set(fresh.requestId, services.now())
        setStep({ at: 'unconfirmed', prepared: fresh, note: null, stopped })
      })
      .catch((error) => {
        if (left.current) return
        const view = failureView(asFailure(error), {
          balance: null,
          verb: 'approve',
        })
        if (view) setStep({ at: 'problem', view })
      })
  }

  const confirm = (prepared: ReaderRequest, stopped: boolean) => {
    const { address } = prepared.reader
    if (
      needsNewRequest(
        prepared,
        preparedAt.current.get(prepared.requestId) ?? 0,
        services.now()
      )
    )
      return refresh(stopped)
    const current = services.connection()
    if (!current || current.address !== address) {
      setStep({ at: 'wallets', prepared, pendingId: null, stopped })
      return
    }
    setStep({ at: 'signing', prepared })
    approveFor(services, prepared)
      .then(async (signed) => {
        if (left.current) return
        setStep({ at: 'confirming', prepared })
        const hash = await sending(() => submitFor(services, signed, prepared))
        const result = await services.poll(
          hash,
          prepared.maxTime,
          new AbortController().signal
        )
        answered()
        if (result === 'SUCCESS') {
          // Off on the network: this browser's copy goes too (Quilltip may
          // not have been told, so its stop did not delete it).
          await services.forgetKey(keyId, address).catch(() => {})
          if (!left.current) setStep({ at: 'done' })
          return
        }
        if (left.current) return
        else setStep({ at: 'unconfirmed', prepared, note: null, stopped })
      })
      .catch((error) => {
        if (left.current) return
        if (error instanceof ReaderChanged) return end()
        const failure = asFailure(error)
        const view =
          failure.kind === 'cancelled'
            ? null
            : failureView(failure, { balance: null, verb: 'approve' })
        setStep({
          at: 'unconfirmed',
          prepared,
          note: view?.body ?? null,
          stopped,
        })
      })
  }

  const turnOff = (prepared: ReaderRequest) => {
    if (step.at !== 'review' || step.busy) return
    if (!reading) return
    // Quilltip stops the key at once, for whoever is signed in.
    if (!isForReaderNow(services, prepared)) return end()
    const { address } = prepared.reader
    setStep({ ...step, busy: true })
    // Quilltip is told now, before the wallet is asked.
    sent.current = true
    // Turning this device off stops every live approval this browser
    // holds; another device's row stops that one only.
    const here = reading.keys.find((k) => k.keyId === keyId)?.here ?? false
    const ids = here
      ? [
          keyId,
          ...reading.keys
            .filter((k) => k.here && !k.revoked && k.keyId !== keyId)
            .map((k) => k.keyId),
        ]
      : [keyId]
    // When Quilltip cannot be told (it is catching up with Stellar
    // testnet, say), the wallet can still turn it off on the network.
    void Promise.allSettled(
      ids.map((id) => services.stopKey(id, address))
    ).then((results) => {
      if (left.current) return
      if (
        results.some(
          (r) => r.status === 'rejected' && r.reason instanceof ReaderChanged
        )
      )
        return end()
      othersOn.current = results.filter(
        (r, i) => r.status === 'rejected' && ids[i] !== keyId
      ).length
      confirm(
        prepared,
        results.every((r) => r.status === 'fulfilled')
      )
    })
  }

  const choose = (
    row: WalletRow,
    prepared: ReaderRequest,
    stopped: boolean
  ) => {
    setStep({ at: 'wallets', prepared, pendingId: row.id, stopped })
    services
      .connect(row.id)
      .then((c) => {
        if (left.current) return
        made.current = true
        setConnection(c)
        const expected = prepared.reader.address
        if (c.address !== expected) {
          const view = failureView(
            { kind: 'wrong-account', expected, actual: c.address },
            { balance: null, verb: 'approve' }
          )
          setStep({
            at: 'unconfirmed',
            prepared,
            note: view?.body ?? null,
            stopped,
          })
          return
        }
        setStep({ at: 'unconfirmed', prepared, note: null, stopped })
      })
      .catch(() => {
        if (left.current) return
        setStep({ at: 'unconfirmed', prepared, note: null, stopped })
      })
  }

  const network = networkName()
  const price = reading?.priceUsd ?? null
  const feeCentsOf = (prepared: ReaderRequest) =>
    price ? (Number(prepared.fee.stroops) / 1e7) * price * 100 : null
  const walletRow = (prepared: ReaderRequest) => [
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
      show: prepared.fee.paidBy === 'wallet',
      value: feeRow(
        prepared.fee.stroops,
        feeCentsOf(prepared),
        prepared.fee.paidBy
      ),
      spoken: feeSpoken(
        prepared.fee.stroops,
        prepared.fee.paidBy,
        feeCentsOf(prepared)
      ),
    },
  ]

  let body: ReactNode = null
  if (signedOut) body = <SignedOutBody sent={signedOut} close={close} />
  else if (
    step.at === 'checking' ||
    step.at === 'refreshing' ||
    step.at === 'confirming'
  ) {
    body = (
      <p className="qt-add__body qt-add__status" role="status">
        <Spinner />{' '}
        {step.at === 'confirming'
          ? `Waiting for ${network} to confirm.`
          : 'Checking.'}
      </p>
    )
  } else if (step.at === 'review') {
    body = (
      <div className="qt-add__step">
        <p className="qt-add__body">{TURN_OFF_BODY}</p>
        <p className="qt-add__fine">{TURN_OFF_GAP}</p>
        <Rows rows={walletRow(step.prepared)} />
        <div className="qt-add__actions">
          <Button
            variant="primary"
            size="l"
            block
            loading={step.busy}
            onClick={() => turnOff(step.prepared)}
          >
            Turn off quick tips
          </Button>
          <Button variant="quiet" block disabled={step.busy} onClick={close}>
            Not now
          </Button>
        </div>
      </div>
    )
  } else if (step.at === 'unconfirmed') {
    body = (
      <div className="qt-add__step">
        <p className="qt-add__body">
          {step.stopped ? TURN_OFF_UNCONFIRMED : TURN_OFF_NOT_STOPPED}
        </p>
        {step.note ? <p className="qt-add__fine">{step.note}</p> : null}
        <Rows rows={walletRow(step.prepared)} />
        <div className="qt-add__actions">
          <Button
            variant="primary"
            size="l"
            block
            onClick={() => confirm(step.prepared, step.stopped)}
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
    const { prepared, stopped } = step
    body = (
      <WalletChoice
        title={`Confirm with your ${network} wallet`}
        load={services.wallets}
        pendingId={step.pendingId}
        onChoose={(row) => choose(row, prepared, stopped)}
        onNoWallet={() =>
          setStep({ at: 'unconfirmed', prepared, note: null, stopped })
        }
      />
    )
  } else if (step.at === 'signing') {
    body = (
      <>
        <p className="qt-add__body" role="status">
          {turnOffSigningLine(network)}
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
            : 'Quick tips are off for this device.'}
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
