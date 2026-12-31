'use client'

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/system/components/Button'
import { Icon } from '@/system/components/Icon'
import { Spinner } from '@/system/components/Spinner'
import { DoneIcon } from '@/system/icons'
import { shortAddress } from '@/lib/payments/format'
import type { FailureView } from '@/lib/addMoney/failures'
import type {
  AddMoneyServices,
  WalletConnection,
  WalletRow,
} from '@/lib/addMoney/services'
import { TESTNET_FOOT, networkName } from '@/lib/addMoney/words'
import { SUPPORT_PATH } from '@/lib/navigation/supportPath'
import { AppLink } from '@/system/components/AppLink'
import {
  WALLET_WORDS,
  asLinkFailure,
  earningsWalletState,
  linkFailureView,
} from '@/lib/pocket/earningsWallet'
import { usePocketSource } from '@/lib/pocket/source'
import { useSettlingPresses } from '@/hooks/addMoney/useSettlingPresses'
import { useStepFocus } from '@/hooks/addMoney/useStepFocus'
import { AskButton } from './AskButton'
import { WalletChoice } from './WalletChoice'

type Step =
  | { at: 'start'; note: string | null }
  | { at: 'wallets'; pendingId: string | null }
  | { at: 'link'; connection: WalletConnection; busy: boolean }
  /** Linked by the server; waiting for the account's read back. `slow`
   * once it has taken longer than `SLOW_READ_MS`. */
  | { at: 'reading'; address: string; previous: string | null; slow?: true }
  | { at: 'done'; address: string; previous: string | null }
  | { at: 'same'; address: string }
  | { at: 'elsewhere' }
  | { at: 'problem'; view: FailureView }

/** How long the account may take to show a new wallet before the sheet
 * says so and lets the writer leave. */
const SLOW_READ_MS = 20_000

/** A source that does not say: a wallet account. */
const walletAccount = () => false

/**
 * A writer confirms, or replaces, the wallet their earnings go to, in one
 * sheet: what it does (and, for a change, what pauses and what stays
 * safe) before any wallet is asked, the wallet picker, one signed message,
 * then Done once the account's own read back names the new wallet. No
 * money moves and no fee is paid (`lib/pocket/earningsWallet.ts`).
 *
 * The wallet steps are Add money's (`connect`, `link`), so a fixture's
 * emulated wallet drives this sheet too. A passkey account has no wallet
 * to confirm: the sheet says so and offers nothing.
 */
export function EarningsWalletFlow({
  services,
  close,
  from = 'pocket',
}: {
  services: AddMoneyServices
  close: () => void
  /** Opened from an article's tips step: Done says tips can be turned on. */
  from?: 'pocket' | 'write'
}) {
  const reading = services.useReading()
  const source = usePocketSource()
  const passkey = (source.usePasskeyAccount ?? walletAccount)()
  const state = earningsWalletState(reading, passkey)
  const [step, setStep] = useState<Step>({ at: 'start', note: null })
  const madeConnection = useRef(false)
  const left = useRef(false)
  const attempt = useRef(0)
  const isCurrent = (n: number) => !left.current && attempt.current === n
  // Set while the wallet is asked, so two presses in one task sign once.
  const linking = useRef(false)
  const message = useRef<HTMLDivElement>(null)
  const settle = useSettlingPresses<HTMLDivElement>(step.at)
  const shown = step.at === 'start' ? `start-${state.kind}` : step.at
  // The account's first read is no step of its own: focus stays put.
  useStepFocus(shown, message, 'start-loading')
  // Money added from the confirmed wallet, which a change leaves with it.
  const hasBalance =
    !!reading && reading.status !== 'none' && !/^0*$/.test(reading.confirmed)
  const closing = reading?.status === 'closing'

  useEffect(
    () => () => {
      left.current = true
      if (madeConnection.current) void services.disconnect()
    },
    [services]
  )

  const fail = useCallback((error: unknown) => {
    if (left.current) return
    const failure = asLinkFailure(error)
    const view = linkFailureView(failure)
    setStep(
      view
        ? { at: 'problem', view }
        : { at: 'start', note: WALLET_WORDS.nothingLinked }
    )
  }, [])

  const choose = useCallback(
    (row: WalletRow) => {
      const n = ++attempt.current
      setStep({ at: 'wallets', pendingId: row.id })
      services
        .connect(row.id)
        .then((c) => {
          if (!isCurrent(n)) return
          madeConnection.current = true
          // Already this account's earnings wallet: nothing to sign.
          if (state.kind === 'confirmed' && c.address === state.address) {
            setStep({ at: 'same', address: c.address })
            return
          }
          setStep({ at: 'link', connection: c, busy: false })
        })
        .catch((error) => {
          if (!isCurrent(n)) return
          const failure = asLinkFailure(error)
          if (failure.kind === 'cancelled')
            setStep({ at: 'wallets', pendingId: null })
          else fail(error)
        })
    },
    [services, state, fail]
  )

  const link = useCallback(() => {
    if (step.at !== 'link' || step.busy || linking.current) return
    linking.current = true
    const n = ++attempt.current
    const previous = state.kind === 'confirmed' ? state.address : null
    setStep({ ...step, busy: true })
    services
      .link()
      .then((address) => {
        if (!isCurrent(n)) return
        setStep({ at: 'reading', address, previous })
      })
      .catch((error) => isCurrent(n) && fail(error))
      .finally(() => {
        linking.current = false
      })
  }, [step, state, services, fail])

  // Done only once the account's own read back names the new wallet.
  useEffect(() => {
    if (step.at !== 'reading') return
    if (reading?.address === step.address)
      setStep({ at: 'done', address: step.address, previous: step.previous })
  }, [step, reading])

  // A read back that does not come says so, and the writer may leave.
  useEffect(() => {
    if (step.at !== 'reading' || step.slow) return
    const timer = setTimeout(
      () =>
        setStep((now) => (now.at === 'reading' ? { ...now, slow: true } : now)),
      SLOW_READ_MS
    )
    return () => clearTimeout(timer)
  }, [step])

  // A withdrawal of the balance started elsewhere (another tab) before the
  // wallet is asked: back to the start, which says the change must wait.
  useEffect(() => {
    if (!closing) return
    if (step.at === 'wallets' || (step.at === 'link' && !step.busy)) {
      attempt.current++
      setStep({ at: 'start', note: null })
    }
  }, [closing, step])

  // "Nothing was linked" is true of the account it was said over: once the
  // account names another wallet (another tab, an earlier prompt), it goes.
  const shownAddress = useRef(reading?.address)
  useEffect(() => {
    if (reading?.address === shownAddress.current) return
    shownAddress.current = reading?.address
    setStep((now) =>
      now.at === 'start' && now.note ? { at: 'start', note: null } : now
    )
  }, [reading?.address])

  const retry = useCallback(() => {
    if (step.at !== 'problem') return
    void services.disconnect()
    madeConnection.current = false
    setStep(
      step.view.action === 'none'
        ? { at: 'start', note: null }
        : { at: 'wallets', pendingId: null }
    )
  }, [step, services])

  // ---------------------------------------------------------------------
  const network = networkName()
  const closeButton = (label = 'Close') => (
    <Button variant="primary" size="l" block onClick={close}>
      {label}
    </Button>
  )
  // Not while the wallet is asked: the request it has cannot be taken back.
  const cancelButton = (
    <Button
      data-leaves=""
      variant="quiet"
      block
      disabled={step.at === 'link' && step.busy}
      onClick={() => {
        attempt.current++
        setStep({ at: 'start', note: WALLET_WORDS.nothingLinked })
      }}
    >
      Cancel
    </Button>
  )

  let body: ReactNode = null
  if (step.at === 'start') {
    if (state.kind === 'loading') {
      body = (
        <p className="qt-add__body qt-add__status" role="status">
          <Spinner /> Checking your account.
        </p>
      )
    } else if (state.kind === 'signed-out') {
      body = (
        <>
          <p className="qt-add__body">{WALLET_WORDS.signedOut}</p>
          {closeButton()}
        </>
      )
    } else if (state.kind === 'passkey') {
      body = (
        <>
          <p className="qt-add__body">{WALLET_WORDS.passkey}</p>
          {closeButton()}
        </>
      )
    } else if (state.kind === 'confirmed' && closing) {
      body = (
        <>
          <p className="qt-add__body">{WALLET_WORDS.closing(state.address)}</p>
          {closeButton()}
        </>
      )
    } else {
      body = (
        <div className="qt-add__step">
          {step.note ? (
            <p className="qt-add__body" role="status">
              {step.note}
            </p>
          ) : null}
          {state.kind === 'confirmed' ? (
            <>
              <p className="qt-add__body">
                {WALLET_WORDS.change(state.address, network)}
              </p>
              <ul className="qt-add__list">
                {WALLET_WORDS.changeEffects(state.address, hasBalance).map(
                  (line) => (
                    <li key={line}>{line}</li>
                  )
                )}
                <li>
                  {WALLET_WORDS.lostWallet(state.address)}{' '}
                  <AppLink href={SUPPORT_PATH}>Get help</AppLink>
                </li>
              </ul>
            </>
          ) : (
            <p className="qt-add__body">{WALLET_WORDS.intro(network)}</p>
          )}
          <Button
            variant="primary"
            size="l"
            block
            onClick={() => setStep({ at: 'wallets', pendingId: null })}
          >
            {state.kind === 'confirmed'
              ? WALLET_WORDS.chooseAnother
              : WALLET_WORDS.choose}
          </Button>
          <Button data-leaves="" variant="quiet" block onClick={close}>
            Not now
          </Button>
        </div>
      )
    }
  } else if (step.at === 'wallets') {
    body = (
      <WalletChoice
        title={WALLET_WORDS.pickerTitle(network)}
        load={services.wallets}
        pendingId={step.pendingId}
        onChoose={choose}
        onNoWallet={() => setStep({ at: 'elsewhere' })}
      />
    )
  } else if (step.at === 'link') {
    body = (
      <div className="qt-add__step">
        <p className="qt-add__body">
          {step.busy ? (
            WALLET_WORDS.linking
          ) : (
            <>
              {WALLET_WORDS.link}{' '}
              <span className="qt-add__address qt-add__whole">
                {shortAddress(step.connection.address)}
              </span>{' '}
              {WALLET_WORDS.linkTail}
            </>
          )}
        </p>
        <AskButton
          asks={`link|${step.connection.address}`}
          variant="primary"
          size="l"
          block
          loading={step.busy}
          onClick={link}
        >
          {WALLET_WORDS.confirm}
        </AskButton>
        {cancelButton}
      </div>
    )
  } else if (step.at === 'reading') {
    body = step.slow ? (
      <>
        <p className="qt-add__body" role="status">
          {WALLET_WORDS.readingSlow}
        </p>
        {closeButton()}
      </>
    ) : (
      <p className="qt-add__body qt-add__status" role="status">
        <Spinner /> Your wallet is confirmed. Updating your account.
      </p>
    )
  } else if (step.at === 'done') {
    body = (
      <div className="qt-add__step">
        <p className="qt-add__done" role="status">
          <Icon icon={DoneIcon} size={20} />{' '}
          {WALLET_WORDS.done(step.address, network)}
        </p>
        <p className="qt-add__fine">
          {from === 'write'
            ? WALLET_WORDS.doneNextWrite
            : WALLET_WORDS.doneNextPocket(step.previous)}
        </p>
        {closeButton('Done')}
      </div>
    )
  } else if (step.at === 'same') {
    body = (
      <>
        <p className="qt-add__body" role="status">
          {WALLET_WORDS.same(step.address)}
        </p>
        {closeButton('Done')}
      </>
    )
  } else if (step.at === 'elsewhere') {
    body = (
      <>
        <p className="qt-add__body">{WALLET_WORDS.elsewhere}</p>
        {closeButton()}
      </>
    )
  } else if (step.at === 'problem') {
    const label = {
      'try-again': 'Try again',
      'connect-again': 'Connect again',
      'check-again': 'Check again',
      'choose-another': WALLET_WORDS.chooseAnother,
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
      data-sheet="pocket-wallet"
    >
      <div ref={message} className="qt-add__content">
        {body}
      </div>
      <p className="qt-add__foot">{TESTNET_FOOT}</p>
    </div>
  )
}
