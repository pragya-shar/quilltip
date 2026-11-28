'use client'

import '../newcomer.css'
import { use, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { parseIntent } from '@/lib/auth/intent'
import { registerAfterSignIn } from '@/lib/auth/afterSignIn'
import { afterSignInSheet } from '@/components/signin/afterSignInSheet'

import { sheetStack } from '@/shell/sheetStack'
import { openSignIn } from '@/shell/signIn'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { Button } from '@/system/components/Button'
import { FingerprintIcon, LinkIcon, OpenInBrowserIcon } from '@/system/icons'
import type { TipIntent, View } from '../flow'
import { pageFlow } from '../pageFlow'
import { newcomerServices } from '../services'
import { words } from '../words'

export type FirstTipProps = { intent?: unknown } | null | undefined

let services: ReturnType<typeof newcomerServices> | null = null
/** Loaded once per page; the sheet suspends on it the first time. */
const servicesOnce = () => (services ??= newcomerServices())

const IDLE_VIEW: View = { name: 'preparing' }

/** The amount as the button states it ("$1"). */
const short = (amount: { display: string; short?: string }) =>
  amount.short ?? amount.display

/** The first name, for "$1 to Tomás". */
const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name

/**
 * A newcomer's first tip (declared in shell/sheets/newcomer.ts; the tip
 * bar opens it with `openFirstTip(intent)`). One decision with the line as
 * the hero: "Create a passkey and tip $1". The tap goes straight to the
 * system's passkey sheet; after it this sheet closes and the bar carries
 * the wait and the result. It comes back only when something stopped the
 * tip, and then says that nothing was sent.
 */
export default function FirstTipBody({
  props,
  close,
}: SheetBodyProps<FirstTipProps>) {
  const intent = useMemo(() => {
    try {
      const parsed = parseIntent(props?.intent)
      return parsed?.kind === 'tip' ? (parsed as TipIntent) : null
    } catch {
      return null
    }
  }, [props])
  const flow = pageFlow(use(servicesOnce()))
  const view = useSyncExternalStore(flow.subscribe, flow.get, () => IDLE_VIEW)

  useEffect(() => {
    if (intent) flow.open(intent)
  }, [flow, intent])
  // Closed by the reader (Close, Escape, the scrim, a drag): the flow
  // learns it; closed by the flow itself, this does nothing.
  useEffect(() => () => flow.dismiss(), [flow])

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
  const prepared = flow.prepared()
  const gift = prepared ? short(prepared.gift) : null

  const toSignIn = (mode: 'sign-in' | 'create') => {
    close()
    openSignIn(intent, { mode })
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
  const to = <p className="qt-newcomer__to">{words.to(intent.writer)}</p>
  const fine = (
    <p className="qt-newcomer__fine">
      {words.fine}
      <a href="/terms">{words.terms}</a>.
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
    case 'unsupported':
      return (
        <div className="qt-newcomer" data-view="unsupported">
          {to}
          {line}
          {view.why === 'in-app' ? (
            <InAppBrowser />
          ) : (
            <>
              <p className="qt-newcomer__notice">
                <strong>{words.oldLead}</strong>
                {words.oldRest}
              </p>
              <div className="qt-newcomer__actions">
                <Button
                  variant="primary"
                  size="l"
                  block
                  data-autofocus
                  onClick={() => toSignIn('create')}
                >
                  {words.createWithEmail}
                </Button>
                {haveAccount}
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
          <p className="qt-newcomer__notice">{words.accountFailed}</p>
          <div className="qt-newcomer__actions">
            <Button variant="primary" size="l" block onClick={flow.retry}>
              {words.tryAgain}
            </Button>
            <Button variant="quiet" size="l" block onClick={close}>
              {words.notNow}
            </Button>
          </div>
        </div>
      )

    case 'refused': {
      const network = view.reason === 'network'
      const tomorrow = view.reason === 'run-out' || view.reason === 'had-today'
      return (
        <div className="qt-newcomer" data-view="refused">
          <h3 className="qt-newcomer__title" tabIndex={-1} data-autofocus>
            {words.readyTitle}
          </h3>
          <p className="qt-newcomer__notice">
            {words.refused[view.reason]}
            {tomorrow ? <> {words.comesTomorrow}</> : null}
          </p>
          <div className="qt-newcomer__actions">
            {network ? (
              <Button variant="primary" size="l" block onClick={flow.retry}>
                {words.tryTip(tip)}
              </Button>
            ) : (
              <Button
                variant="primary"
                size="l"
                block
                onClick={() => {
                  close()
                  sheetStack.open('add-money', { need: intent.amount })
                }}
              >
                {words.addMoney}
              </Button>
            )}
            <Button variant="quiet" size="l" block onClick={close}>
              {network
                ? words.notNow
                : tomorrow
                  ? words.comeBackTomorrow
                  : words.comeBackLater}
            </Button>
          </div>
        </div>
      )
    }

    case 'have': {
      const busy = !view.ready
      return (
        <div className="qt-newcomer" data-view="have">
          {line}
          <p className="qt-newcomer__have">
            <span className="qt-newcomer__figure">{gift}</span>
            <span>{busy ? words.haveOnItsWay : words.haveYours}</span>
          </p>
          <p className="qt-newcomer__head">{words.approves}</p>
          <ul className="qt-newcomer__does">
            <li>
              <b>{words.approveTip(tip, firstName(intent.writer))[0]}</b>
              {words.approveTip(tip, firstName(intent.writer))[1]}
            </li>
            <li>
              {words.approveGift(gift ?? '')[0]}
              <b>{words.approveGift(gift ?? '')[1]}</b>
              {words.approveGift(gift ?? '')[2]}
            </li>
          </ul>
          <div className="qt-newcomer__actions">
            <button
              type="button"
              className="qt-newcomer__primary"
              data-waiting={busy || undefined}
              data-approving={view.approving || undefined}
              aria-disabled={busy || view.approving || undefined}
              aria-busy={busy || view.approving || undefined}
              onClick={() => flow.approve()}
            >
              {busy ? (
                <span className="qt-newcomer__fill" aria-hidden="true" />
              ) : null}
              <span className="qt-newcomer__primary-words">
                <span>
                  {busy
                    ? words.gettingReady(gift ?? '')
                    : intent.passage
                      ? words.tipThisLine(tip)
                      : words.tipWriter(firstName(intent.writer), tip)}
                </span>
                {busy && view.slow ? <small>{words.slower}</small> : null}
              </span>
            </button>
            <button type="button" className="qt-newcomer__link" onClick={close}>
              {words.notNow}
            </button>
          </div>
        </div>
      )
    }

    case 'no-gift':
    case 'preparing':
    case 'start':
    case 'prompting':
    case 'away':
    default: {
      const twoStep = prepared?.mode === 'two-step'
      const noGift = view.name === 'no-gift' ? view.why : null
      const note = view.name === 'start' ? view.note : null
      const offlineFirst = note === 'offline' && !prepared
      const waiting = view.name === 'preparing' || view.name === 'prompting'
      return (
        <div className="qt-newcomer" data-view={view.name}>
          {to}
          {line}
          {noGift ? (
            <p className="qt-newcomer__notice">
              {noGift === 'paused' ? words.noGiftPaused : words.noGiftRunOut}
              {words.noGiftRest}
            </p>
          ) : (
            <p className="qt-newcomer__notice">
              {twoStep ? (
                <>
                  {words.noticeTwoStep(gift ?? '')[0]}
                  <strong>{words.noticeTwoStep(gift ?? '')[1]}</strong>
                  {words.noticeTwoStep(gift ?? '')[2]}
                </>
              ) : (
                <>
                  {words.notice(gift ?? '', tip)[0]}
                  <strong>{words.notice(gift ?? '', tip)[1]}</strong>
                  {words.notice(gift ?? '', tip)[2]}
                </>
              )}
            </p>
          )}
          <div className="qt-newcomer__actions">
            <Button
              variant="primary"
              size="l"
              block
              icon={FingerprintIcon}
              loading={waiting}
              aria-describedby={note ? 'qt-newcomer-note' : undefined}
              // Straight to the system prompt: nothing awaited first.
              onClick={() => flow.create()}
            >
              {offlineFirst
                ? words.tryAgain
                : view.name === 'prompting'
                  ? words.waitingForPasskey
                  : noGift || twoStep
                    ? words.createOnly
                    : words.create(tip)}
            </Button>
            {note ? (
              <p
                id="qt-newcomer-note"
                className="qt-newcomer__note"
                role="status"
              >
                {
                  words[
                    note === 'cancelled'
                      ? 'cancelled'
                      : note === 'failed'
                        ? 'createFailed'
                        : note === 'exists'
                          ? 'exists'
                          : note === 'offline'
                            ? 'offline'
                            : 'secondTab'
                  ]
                }
              </p>
            ) : null}
            {note === 'failed' ? (
              <Button
                variant="quiet"
                size="l"
                block
                onClick={() => toSignIn('create')}
              >
                {words.useEmail}
              </Button>
            ) : (
              haveAccount
            )}
          </div>
          {fine}
          {wallet}
        </div>
      )
    }
  }
}

/** In an app's own browser: open the system browser on this line. */
function InAppBrowser() {
  const [copied, setCopied] = useState(false)
  const href = typeof window === 'undefined' ? '' : window.location.href
  return (
    <>
      <p className="qt-newcomer__notice">
        <strong>{words.inAppLead}</strong>
        {words.inAppRest}
      </p>
      <div className="qt-newcomer__actions">
        <Button
          variant="primary"
          size="l"
          block
          icon={OpenInBrowserIcon}
          data-autofocus
          onClick={() => window.location.assign(systemBrowserUrl(href))}
        >
          {words.openInBrowser}
        </Button>
        <Button
          variant="quiet"
          size="l"
          block
          icon={LinkIcon}
          onClick={() => {
            void navigator.clipboard?.writeText(href).then(
              () => setCopied(true),
              () => setCopied(false)
            )
          }}
        >
          {words.copyLink}
        </Button>
        <p className="qt-newcomer__note" role="status">
          {copied ? words.linkCopied : ''}
        </p>
      </div>
    </>
  )
}

/**
 * A link that leaves an app's own browser for the system's: Android's
 * intent link opens the default browser; on iOS, Safari's own scheme.
 * Elsewhere the page itself.
 */
export function systemBrowserUrl(
  href: string,
  agent: string = typeof navigator === 'undefined' ? '' : navigator.userAgent
): string {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return href
  }
  if (url.protocol !== 'https:') return href
  if (/Android/i.test(agent))
    return `intent://${url.host}${url.pathname}${url.search}${url.hash}#Intent;scheme=https;end`
  if (/iPhone|iPad|iPod/i.test(agent))
    return `x-safari-https://${url.host}${url.pathname}${url.search}${url.hash}`
  return href
}
