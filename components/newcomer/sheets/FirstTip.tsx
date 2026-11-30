'use client'

import '../newcomer.css'
import { use, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { parseIntent } from '@/lib/auth/intent'
import { registerAfterSignIn } from '@/lib/auth/afterSignIn'
import { afterSignInSheet } from '@/components/signin/afterSignInSheet'

import { sheetStack } from '@/shell/sheetStack'
import { openSignIn } from '@/shell/signIn'
import { useBalanceReading } from '@/shell/balance'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { Button } from '@/system/components/Button'
import { TextLink } from '@/system/components/TextLink'
import { FingerprintIcon } from '@/system/icons'
import type { TipIntent, View } from '../flow'
import { pageFlow } from '../pageFlow'
import { practiceHereAfterSignIn } from '../practiceHere'
import { InAppBrowser } from '../InAppBrowser'
import { newcomerServices, servicesInstalled } from '../services'
import dynamic from 'next/dynamic'

/** The live services' hand-over from React: only with the live services. */
const LiveBridge = dynamic(() => import('../live/LiveBridge'), { ssr: false })
import { words } from '../words'

export type FirstTipProps =
  | {
      intent?: unknown
      /** The line's anchor (`s-{p}-{k}`), when the tip is for a line. */
      anchor?: unknown
      /** Opened for a signed-in press whose practice key was refused. */
      refused?: unknown
      /** A signed-in passkey reader whose practice money never started:
       * the same start, with no passkey. */
      signedIn?: unknown
    }
  | null
  | undefined

/** A line's anchor, `s-{paragraph}-{sentence}`. */
const LINE_ANCHOR = /^s-\d{1,5}-\d{1,4}$/

const HERE_REFUSALS = [
  'run-out',
  'had-today',
  'phones-today',
  'paused',
  'elsewhere',
  'rate-limited',
  'price',
] as const
type HereRefusal = (typeof HERE_REFUSALS)[number]
const hereRefusal = (value: unknown): HereRefusal | null =>
  HERE_REFUSALS.find((r) => r === value) ?? null

let services: ReturnType<typeof newcomerServices> | null = null
/** Loaded once per page; the sheet suspends on it the first time. */
const servicesOnce = () => (services ??= newcomerServices())

const IDLE_VIEW: View = { name: 'preparing' }

/** The amount as the button states it ("$1"). */
const short = (amount: { display: string; short?: string }) =>
  amount.short ?? amount.display

/**
 * A newcomer's first tip (declared in shell/sheets/newcomer.ts; the tip
 * bar opens it with `openFirstTip(intent)`). One decision with the line as
 * the hero: "Create a passkey and tip $1". The tap goes straight to the
 * system's passkey sheet; after it this sheet closes and the bar carries
 * the wait and the result. It comes back only when something stopped the
 * tip, and then says that nothing was sent.
 */
export default function FirstTipBody(body: SheetBodyProps<FirstTipProps>) {
  return (
    <>
      {servicesInstalled() ? null : <LiveBridge />}
      <FirstTipView {...body} />
    </>
  )
}

function FirstTipView({ props, close }: SheetBodyProps<FirstTipProps>) {
  const pressed = useMemo(() => {
    try {
      const parsed = parseIntent(props?.intent)
      return parsed?.kind === 'tip' ? (parsed as TipIntent) : null
    } catch {
      return null
    }
  }, [props])
  // Only a well-formed anchor (lib/tiptap/readAnchors' shape), and only
  // for a line tip.
  const anchor =
    pressed?.passage &&
    typeof props?.anchor === 'string' &&
    LINE_ANCHOR.test(props.anchor)
      ? props.anchor
      : null
  const live = use(servicesOnce())
  const flow = pageFlow(live)
  const view = useSyncExternalStore(flow.subscribe, flow.get, () => IDLE_VIEW)

  const refusedHere = hereRefusal(props?.refused)
  const signedIn = props?.signedIn === true
  useEffect(() => {
    if (!pressed) return
    if (refusedHere) flow.refusedHere(pressed, refusedHere)
    else flow.open(pressed, { signedIn })
  }, [flow, pressed, refusedHere, signedIn])
  // What the sheet shows and what is sent are one thing: a tip under way
  // keeps its own line and amount; otherwise this press.
  const intent = pressed ? flow.shown(pressed) : null
  // Closed by the reader (Close, Escape, the scrim, a drag): the flow
  // learns it; closed by the flow itself, this does nothing.
  useEffect(() => () => flow.dismiss(), [flow])
  // The live answer may change while the sheet is open.
  useEffect(() => flow.watch(), [flow])
  // Signed in from another tab while this sheet waits (that tab made the
  // account): nothing is left to do here. The sheet closes, and the line
  // stays chosen for this tab's own next press.
  const auth = useBalanceReading().auth
  // Only a sheet opened by a signed-out press waits for one; a sheet
  // opened for a signed-in reader's refusal is already that reader's.
  // (From the props, known at render: the flow learns them in an effect.)
  const waiting =
    !refusedHere &&
    !signedIn &&
    (view.name === 'start' ||
      view.name === 'other-tab' ||
      view.name === 'preparing' ||
      view.name === 'no-gift')
  useEffect(() => {
    if (auth === 'signed-in' && waiting) close()
  }, [auth, waiting, close])

  if (!intent) {
    // Built by hand, or lost: the reader still has a way in.
    return (
      <div className="qt-newcomer">
        <Button
          variant="primary"
          size="l"
          block
          onClick={() => {
            close()
            openSignIn(null)
          }}
        >
          Sign in
        </Button>
      </div>
    )
  }

  const tip = short(intent.amount)
  const offer = flow.offer()
  const gift = offer ? short(offer.gift) : null

  const toSignIn = (mode: 'sign-in' | 'create') => {
    close()
    // "I have an account": a reader with practice money on another phone
    // gets its key here at the sign-in, with no prompt of its own; the
    // tip waits for its own press.
    const remove =
      mode === 'sign-in'
        ? registerAfterSignIn(practiceHereAfterSignIn(live))
        : null
    openSignIn(intent, { mode })
    if (remove) afterSignInSheet(remove)
  }
  const toWallet = () => {
    // An account first (email), then Add money's wallet route, with the
    // tip's amount as what is needed.
    let signedIn = false
    const remove = registerAfterSignIn({
      name: 'first-tip-wallet',
      run: () => {
        signedIn = true
        return null
      },
    })
    close()
    openSignIn(intent, { mode: 'create' })
    afterSignInSheet(() => {
      remove()
      if (signedIn) sheetStack.open('add-money', { need: intent.amount })
    })
  }

  const line = intent.passage ? (
    <p className="qt-newcomer__line">
      <span>{intent.passage.text}</span>
    </p>
  ) : null
  const to = (
    <p className="qt-newcomer__to" title={intent.writer}>
      {words.to(intent.writer)}
    </p>
  )
  const fine = (
    <p className="qt-newcomer__fine">
      {words.fine}
      <TextLink href="/terms">{words.terms}</TextLink>.
    </p>
  )
  // Where the press makes a passkey: where the phone keeps it, first.
  const finePasskey = (
    <p className="qt-newcomer__fine">
      {words.savesPasskey} {words.fine}
      <TextLink href="/terms">{words.terms}</TextLink>.
    </p>
  )
  const haveAccount = (
    <Button variant="quiet" size="l" block onClick={() => toSignIn('sign-in')}>
      {words.haveAccount}
    </Button>
  )
  const wallet = (
    <button type="button" className="qt-newcomer__link" onClick={toWallet}>
      {words.wallet}
    </button>
  )

  switch (view.name) {
    case 'still-opening':
      return (
        <div className="qt-newcomer" data-view="still-opening">
          <p className="qt-newcomer__notice" role="status">
            <strong>{words.stillOpeningLead}</strong>
            {words.stillOpeningRest}
          </p>
          <div className="qt-newcomer__actions">
            <Button
              variant="primary"
              size="l"
              block
              data-autofocus
              onClick={close}
            >
              {words.keepReading}
            </Button>
          </div>
        </div>
      )

    case 'other-tab':
      return (
        <div className="qt-newcomer" data-view="other-tab">
          {to}
          {line}
          <p className="qt-newcomer__notice" role="status">
            <strong>{words.otherTabLead}</strong>
            {words.otherTabRest}
          </p>
          <div className="qt-newcomer__actions">
            <Button
              variant="primary"
              size="l"
              block
              data-autofocus
              onClick={close}
            >
              {words.keepReading}
            </Button>
          </div>
        </div>
      )

    case 'unsupported':
      return (
        <div className="qt-newcomer" data-view="unsupported">
          {to}
          {line}
          {view.why === 'in-app' ? (
            <InAppBrowser anchor={anchor} />
          ) : (
            <>
              <p className="qt-newcomer__notice">
                <strong>{words.oldLead}</strong>
              </p>
              {/* No email route: an account by email has no way to tip
                  without a wallet. */}
              <div className="qt-newcomer__actions">
                <Button
                  variant="primary"
                  size="l"
                  block
                  data-autofocus
                  onClick={toWallet}
                >
                  {words.useWallet}
                </Button>
                <Button variant="quiet" size="l" block onClick={close}>
                  {words.keepReading}
                </Button>
              </div>
            </>
          )}
          {fine}
        </div>
      )

    case 'account-failed':
      return (
        <div className="qt-newcomer" data-view="account-failed">
          <h3 className="qt-newcomer__title" tabIndex={-1} data-autofocus>
            {words.accountFailedTitle}
          </h3>
          <p className="qt-newcomer__notice">
            {view.reason === 'paused'
              ? words.accountsPaused
              : flow.retrySignsIn()
                ? words.accountUnconfirmed
                : view.reason === 'expired'
                  ? words.accountExpired
                  : words.accountFailed}
          </p>
          <div className="qt-newcomer__actions">
            {view.reason === 'paused' ? (
              <>
                <Button variant="primary" size="l" block onClick={toWallet}>
                  {words.useWallet}
                </Button>
                <Button variant="quiet" size="l" block onClick={close}>
                  {words.keepReading}
                </Button>
              </>
            ) : (
              <>
                {/* A passkey sign-in may run from this tap: nothing awaited.
                    A registration that Try again cannot send or sign in
                    with offers no Try again: a new passkey could make a
                    second account. */}
                {flow.retryEnded() ? null : flow.retrySignsIn() ? (
                  <Button
                    variant="primary"
                    size="l"
                    block
                    icon={FingerprintIcon}
                    onClick={flow.retry}
                  >
                    {words.signInAndTip(tip)}
                  </Button>
                ) : (
                  <Button variant="primary" size="l" block onClick={flow.retry}>
                    {words.tryAgain}
                  </Button>
                )}
                <Button variant="quiet" size="l" block onClick={close}>
                  {words.keepReading}
                </Button>
              </>
            )}
          </div>
        </div>
      )

    case 'account-wait':
      return (
        <AccountWait
          retryAt={view.retryAt}
          tip={tip}
          onRetry={flow.retry}
          onClose={close}
        />
      )

    case 'account-elsewhere':
      return (
        <div className="qt-newcomer" data-view="account-elsewhere">
          <h3 className="qt-newcomer__title" tabIndex={-1} data-autofocus>
            {words.readyTitle}
          </h3>
          <p className="qt-newcomer__notice">{words.elsewhere}</p>
          <div className="qt-newcomer__actions">
            <Button variant="primary" size="l" block onClick={close}>
              {words.keepReading}
            </Button>
            {/* A sign-in with no passkey named: the system may offer a
                nearby phone, where this browser has that route. */}
            {live.nearbyPhone?.() ? (
              <Button
                variant="quiet"
                size="l"
                block
                icon={FingerprintIcon}
                onClick={() => {
                  close()
                  openSignIn(pressed ?? undefined)
                }}
              >
                {words.signInPasskey}
              </Button>
            ) : null}
          </div>
        </div>
      )

    case 'network-full':
      return (
        <div className="qt-newcomer" data-view="network-full">
          <h3 className="qt-newcomer__title" tabIndex={-1} data-autofocus>
            {words.accountFailedTitle}
          </h3>
          <p className="qt-newcomer__notice">{words.networkFull}</p>
          <div className="qt-newcomer__actions">
            <Button variant="primary" size="l" block onClick={close}>
              {words.keepReading}
            </Button>
          </div>
        </div>
      )

    case 'refused': {
      // The account's deploy failed: one Try again (the server deploys it
      // once more), then only Keep reading.
      if (view.reason === 'account-failed')
        return (
          <div className="qt-newcomer" data-view="refused">
            <h3 className="qt-newcomer__title" tabIndex={-1} data-autofocus>
              {words.accountFailedTitle}
            </h3>
            <p className="qt-newcomer__notice">
              {words.refused['account-failed']}
            </p>
            <div className="qt-newcomer__actions">
              {flow.accountRetried() ? null : (
                <Button variant="primary" size="l" block onClick={flow.retry}>
                  {words.tryAgain}
                </Button>
              )}
              <Button
                variant={flow.accountRetried() ? 'primary' : 'quiet'}
                size="l"
                block
                onClick={close}
              >
                {words.keepReading}
              </Button>
            </div>
          </div>
        )
      // The account is there; this tip needs a fresh sign-in.
      if (view.reason === 'sign-in-again')
        return (
          <div className="qt-newcomer" data-view="refused">
            <h3 className="qt-newcomer__title" tabIndex={-1} data-autofocus>
              {words.readyTitle}
            </h3>
            <p className="qt-newcomer__notice">
              {words.refused['sign-in-again']}
            </p>
            <div className="qt-newcomer__actions">
              <Button
                variant="primary"
                size="l"
                block
                icon={FingerprintIcon}
                onClick={flow.retry}
              >
                {words.signInAndTip(tip)}
              </Button>
              <Button variant="quiet" size="l" block onClick={close}>
                {words.keepReading}
              </Button>
            </div>
          </div>
        )
      // Nothing to add or retry here: the next tip press brings the way on
      // (practice money on another phone: this phone gets its key on that
      // press, with no prompt).
      if (
        view.reason === 'device' ||
        view.reason === 'elsewhere' ||
        view.reason === 'rate-limited' ||
        view.reason === 'price' ||
        view.reason === 'empty' ||
        view.reason === 'not-passkey'
      )
        return (
          <div className="qt-newcomer" data-view="refused">
            <h3 className="qt-newcomer__title" tabIndex={-1} data-autofocus>
              {words.readyTitle}
            </h3>
            <p className="qt-newcomer__notice">{words.refused[view.reason]}</p>
            <div className="qt-newcomer__actions">
              <Button variant="primary" size="l" block onClick={close}>
                {words.keepReading}
              </Button>
            </div>
          </div>
        )
      const network = view.reason === 'network'
      const phones = view.reason === 'phones-today'
      const tomorrow =
        view.reason === 'run-out' || view.reason === 'had-today' || phones
      return (
        <div className="qt-newcomer" data-view="refused">
          <h3 className="qt-newcomer__title" tabIndex={-1} data-autofocus>
            {words.readyTitle}
          </h3>
          <p className="qt-newcomer__notice">
            {words.refused[view.reason]}
            {tomorrow ? (
              <> {phones ? words.worksTomorrow : words.comesTomorrow}</>
            ) : null}
          </p>
          <div className="qt-newcomer__actions">
            {/* A passkey reader adds no money of their own, and practice
                money is what was refused: no Add money here. */}
            {network ? (
              <>
                <Button variant="primary" size="l" block onClick={flow.retry}>
                  {words.tryTip(tip)}
                </Button>
                <Button variant="quiet" size="l" block onClick={close}>
                  {words.notNow}
                </Button>
              </>
            ) : (
              <Button variant="primary" size="l" block onClick={close}>
                {words.keepReading}
              </Button>
            )}
          </div>
        </div>
      )
    }

    case 'no-gift':
      // No first tip with a passkey now, known before the press: no
      // passkey is asked for. A wallet is this tip's way, or the reader
      // keeps reading; an existing account remains.
      return (
        <div className="qt-newcomer" data-view="no-gift">
          {to}
          {line}
          <p className="qt-newcomer__notice">
            <strong>
              {view.why === 'key' ? words.noKeyLead : words.noGiftLead}
            </strong>
            {words.noGiftRest}
          </p>
          <div className="qt-newcomer__actions">
            <Button variant="primary" size="l" block onClick={toWallet}>
              {words.useWallet}
            </Button>
            <Button variant="quiet" size="l" block onClick={close}>
              {words.keepReading}
            </Button>
          </div>
          {fine}
          {haveAccount}
        </div>
      )

    case 'preparing':
    case 'start':
    case 'prompting':
    case 'away':
    default: {
      const note = view.name === 'start' ? view.note : null
      // No challenge yet (offline, or a limit): the primary asks again.
      const offlineFirst =
        (note === 'offline' || Boolean(note?.startsWith('busy-'))) &&
        !flow.prepared()
      const waiting = view.name === 'preparing' || view.name === 'prompting'
      // Above what a first tip can be (an old link, a stale tab): the
      // amount stays as asked, the primary is off, and one sentence says
      // the limit, with the way back to the amount.
      const limit = flow.firstTipLimit()
      const over = Boolean(limit && intent.amount.cents > limit.cents)
      const overWords = limit ? words.overLimit(short(limit)) : ''
      // The notice never states a sum that is not true for this tip, and
      // none at all until the figure is known.
      const asGift = flow.signedInStart()
      const notice =
        !offer || !gift
          ? null
          : over
            ? (asGift ? words.noticeReadyOver : words.noticeOver)(gift)
            : intent.amount.cents === offer.gift.cents
              ? (asGift ? words.noticeReadyAll : words.noticeAll)(gift)
              : (asGift ? words.noticeReady : words.notice)(gift, tip)
      return (
        <div className="qt-newcomer" data-view={view.name}>
          {to}
          {line}
          {notice ? (
            <p className="qt-newcomer__notice">
              {notice[0]}
              <strong>{notice[1]}</strong>
              {notice[2]}
            </p>
          ) : null}
          <div className="qt-newcomer__actions">
            {over ? (
              <p id="qt-newcomer-over" className="qt-newcomer__note">
                {overWords}
              </p>
            ) : null}
            {/* Above the primary: in a sheet that grows from the bottom,
                a line here moves neither the primary nor what is under it. */}
            <p
              id="qt-newcomer-note"
              className="qt-newcomer__note"
              role="status"
            >
              {note === 'busy-network'
                ? words.busy.network
                : note === 'busy-requests'
                  ? words.busy.requests
                  : note === 'busy-shared'
                    ? words.busy.shared
                    : note
                      ? words[
                          note === 'cancelled'
                            ? 'cancelled'
                            : note === 'failed'
                              ? 'createFailed'
                              : note === 'exists'
                                ? 'exists'
                                : note === 'lost'
                                  ? 'lost'
                                  : note === 'timed-out'
                                    ? 'timedOut'
                                    : 'offline'
                        ]
                      : ''}
            </p>
            <Button
              variant="primary"
              size="l"
              block
              icon={asGift ? undefined : FingerprintIcon}
              loading={waiting}
              aria-describedby={
                note
                  ? 'qt-newcomer-note'
                  : over
                    ? 'qt-newcomer-over'
                    : undefined
              }
              unavailable={over ? overWords : undefined}
              // Straight to the system prompt: nothing awaited first.
              onClick={() => flow.create()}
            >
              {offlineFirst
                ? words.tryAgain
                : view.name === 'prompting'
                  ? words.waitingForPasskey
                  : asGift && gift
                    ? words.getGift(gift, tip)
                    : words.create(tip)}
            </Button>

            {over ? (
              <Button variant="quiet" size="l" block onClick={close}>
                {words.changeAmount}
              </Button>
            ) : null}
            {/* Signed in already: no sign-in, no other account to make. */}
            {asGift ? null : haveAccount}
          </div>
          {asGift ? fine : finePasskey}
          {asGift ? null : wallet}
        </div>
      )
    }
  }
}

/**
 * The sign-in with the saved passkey found no account yet, while a late
 * answer may still make it: the same sign-in once its time has come. No
 * countdown; the change is said once, politely.
 */
function AccountWait({
  retryAt,
  tip,
  onRetry,
  onClose,
}: {
  retryAt: number
  tip: string
  onRetry: () => void
  onClose: () => void
}) {
  const [ready, setReady] = useState(() => Date.now() >= retryAt)
  useEffect(() => {
    if (ready) return
    const id = setTimeout(() => setReady(true), retryAt - Date.now())
    return () => clearTimeout(id)
  }, [ready, retryAt])
  return (
    <div className="qt-newcomer" data-view="account-wait">
      <h3 className="qt-newcomer__title" tabIndex={-1} data-autofocus>
        {words.accountFailedTitle}
      </h3>
      <p className="qt-newcomer__notice">
        {words.notYetLead}
        <span role="status" aria-live="polite">
          {ready ? words.notYetNow : words.notYetWait}
        </span>
      </p>
      <div className="qt-newcomer__actions">
        <Button
          variant="primary"
          size="l"
          block
          icon={FingerprintIcon}
          unavailable={ready ? undefined : words.notYetWait.trim()}
          onClick={onRetry}
        >
          {words.signInAndTip(tip)}
        </Button>
        <Button variant="quiet" size="l" block onClick={onClose}>
          {words.keepReading}
        </Button>
      </div>
    </div>
  )
}
