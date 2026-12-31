'use client'

import '../newcomer.css'
import { useEffect, useLayoutEffect, useMemo } from 'react'
import { parseIntent } from '@/lib/auth/intent'
import { registerAfterSignIn } from '@/lib/auth/afterSignIn'
import { supersededMessage } from '@/lib/auth/supersededCopy'
import { afterSignInSheet } from '@/components/signin/afterSignInSheet'

import { sheetStack } from '@/shell/sheetStack'
import { openSignIn } from '@/shell/signIn'
import { useBalanceReading } from '@/shell/balance'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { Button } from '@/system/components/Button'
import { TextLink } from '@/system/components/TextLink'
import { FingerprintIcon } from '@/system/icons'
import { focusDestination } from '@/system/inputModality'
import { SAVED_TIP_DAYS, savedWords } from '@/shell/savedTipWords'
import type { TipIntent, View } from '../flow'
import type { NewcomerServices, Offer } from '../services'
import type { pageFlow } from '../pageFlow'
import { practiceHereAfterSignIn } from '../practiceHere'
import { InAppBrowser } from '../InAppBrowser'
import { AccountWait } from './AccountWait'
import { AgainPress } from './AgainPress'
import { StartPress } from './StartPress'
import { words, type Refusal } from '../words'

export type FirstTipProps =
  | {
      intent?: unknown
      /** The line's anchor (`s-{p}-{k}`), when the tip is for a line. */
      anchor?: unknown
      /** The article's title: the sheet names a tip under way by it. */
      articleTitle?: unknown
      /** The writer's payee as the page shows it. */
      payTo?: unknown
      /** Opened for a signed-in press whose practice key was refused. */
      refused?: unknown
      /** That press's reader, as the press read them. */
      user?: unknown
      /** A signed-in passkey reader whose practice money never started:
       * the same start, with no passkey. */
      signedIn?: unknown
      /** Opened by the first tip itself, to say what became of it: no press
       * stands behind this opening. */
      byItself?: unknown
    }
  | null
  | undefined

/** A line's anchor, `s-{paragraph}-{sentence}`. */
const LINE_ANCHOR = /^s-\d{1,5}-\d{1,4}$/

/** Why a press for this phone's key was refused: any reason with a sentence
 * (`words.refused`). One left out would show the start of a new account. */
type HereRefusal = Exclude<Refusal, 'network'>
const hereRefusal = (value: unknown): HereRefusal | null =>
  typeof value === 'string' &&
  value !== 'network' &&
  Object.hasOwn(words.refused, value)
    ? (value as HereRefusal)
    : null

/** The amount as the button states it ("$1"). */
const short = (amount: { display: string; short?: string }) =>
  amount.short ?? amount.display

/** The press that opened the sheet. Null: built by hand, or lost. */
export function pressedTip(props: FirstTipProps): TipIntent | null {
  try {
    const parsed = parseIntent(props?.intent)
    return parsed?.kind === 'tip' ? (parsed as TipIntent) : null
  } catch {
    return null
  }
}

/** What the first tip's sheet (./FirstTipBody) shows for `view`. */
export function FirstTip({
  props,
  close,
  live,
  flow,
  view,
  sheetDrawn,
}: SheetBodyProps<FirstTipProps> & {
  live: NewcomerServices
  flow: ReturnType<typeof pageFlow>
  view: View
  /** Whether the reader has seen this opening (./FirstTipBody). */
  sheetDrawn?: { readonly current: boolean }
}) {
  const pressed = useMemo(() => pressedTip(props), [props])
  // Only a well-formed anchor (lib/tiptap/readAnchors' shape), and only
  // for a line tip.
  const anchor =
    pressed?.passage &&
    typeof props?.anchor === 'string' &&
    LINE_ANCHOR.test(props.anchor)
      ? props.anchor
      : null

  const refusedHere = hereRefusal(props?.refused)
  const pressedBy =
    typeof props?.user === 'string'
      ? props.user
      : props?.user === null
        ? null
        : undefined
  const signedIn = props?.signedIn === true
  const articleTitle =
    typeof props?.articleTitle === 'string' ? props.articleTitle : null
  const payTo = typeof props?.payTo === 'string' ? props.payTo : null
  // Before the first paint: the sheet is never seen in a view the flow has
  // not opened. Drawn first and opened after, its primary stood ready for a
  // moment, and a press in that moment was dropped with no word.
  useLayoutEffect(() => {
    if (!pressed) return
    if (refusedHere) flow.refusedHere(pressed, refusedHere, pressedBy)
    else
      flow.open(pressed, {
        signedIn,
        ...(articleTitle ? { articleTitle } : {}),
        ...(anchor ? { anchor } : {}),
        ...(payTo ? { payTo } : {}),
      })
  }, [
    flow,
    pressed,
    refusedHere,
    pressedBy,
    signedIn,
    articleTitle,
    anchor,
    payTo,
  ])
  // What the sheet shows and what is sent are one thing: a tip under way
  // keeps its own line and amount; otherwise this press.
  const intent = pressed ? flow.shown(pressed) : null
  // Closed by the reader (Close, Escape, the scrim, a drag): the flow
  // learns it; closed by the flow itself, this does nothing.
  // Only this sheet's own close: an old sheet unmounting after this one
  // opened closes nothing here.
  // In the same step as the opening above, and after it: a body that goes
  // as another comes in one commit is dismissed before that one opens.
  // Later, its dismiss would close the new opening and let its lock go.
  useLayoutEffect(() => {
    const sheet = {}
    flow.sheetShown(sheet)
    return () => flow.dismiss(sheet)
  }, [flow])
  // The live answer may change while the sheet is open.
  useEffect(() => flow.watch(), [flow])
  // The view changed in the open sheet, and the button that had the focus went
  // with it: the focus goes to the new view's title, or to the sheet's. On the
  // page behind, Safari's Tab reaches nothing here. Never to a button: the key
  // that brought the change may still be down.
  useEffect(() => {
    const sheet = document
      .querySelector('.qt-newcomer')
      ?.closest<HTMLElement>('dialog[open]')
    if (!sheet || sheet.contains(document.activeElement)) return
    focusDestination(
      sheet.querySelector<HTMLElement>('.qt-newcomer__title') ??
        sheet.querySelector<HTMLElement>('[data-modal-title]')
    )
  }, [view])
  // Signed in from another tab while this sheet waits (that tab made the
  // account): nothing is left to do here. The sheet closes, and the line
  // stays chosen for this tab's own next press.
  const { auth, available } = useBalanceReading()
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
  // Signed out meanwhile: a start the session's refusal made offers the
  // passkey again.
  useEffect(() => {
    if (auth === 'signed-out') flow.sessionChanged()
  }, [auth, flow])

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
  const offer: (Partial<Offer> & Pick<Offer, 'mode' | 'gift'>) | null =
    flow.offer()
  // The network costs too much for a first gift now: this press saves the
  // tip, and every word before it says so.
  const saves = offer?.mode === 'save'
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
  // Pressed on another article than the first tip's: a view about that tip
  // names it, and its way on is that article, whose bar shows the tip.
  const elsewhere = pressed !== null && pressed.articleId !== intent.articleId
  const named = elsewhere ? (
    <p className="qt-newcomer__named">
      {words.tipFor(tip, intent.writer, flow.intentTitle())}
    </p>
  ) : null
  // On the first tip's own line, when it was a line.
  const firstAnchor = flow.intentAnchor()
  const back = (
    <Button
      variant="primary"
      size="l"
      block
      href={firstAnchor ? `${intent.path}#${firstAnchor}` : intent.path}
      onClick={close}
    >
      {words.backTo(flow.intentTitle())}
    </Button>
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
      {saves ? savedWords.wallet : words.wallet}
    </button>
  )

  /** "Not open yet" ends once there is money beside this sheet: the account
   * opened after the page stopped waiting for it. */
  const reasonNow = (reason: Refusal): Refusal =>
    reason === 'not-open' && available && available.cents > 0
      ? 'unanswered'
      : reason

  /** A refusal's title: the account is called ready only where it is. */
  const refusedTitle = (reason: Refusal) =>
    reason === 'account-failed' || reason === 'account-fee'
      ? words.accountFailedTitle
      : reasonNow(reason) === 'not-open'
        ? words.notOpenTitle
        : reasonNow(reason) === 'unanswered' || reason === 'network'
          ? words.notSentTitle
          : words.readyTitle

  /** A refusal's sentence: a sign-in's own cause when it has one, with
   * "Sign in to send it." only where the sheet offers the sign-in. */
  const reasonWords = (refusal: Extract<View, { name: 'refused' }>) =>
    refusal.reason === 'sign-in-again' && refusal.why
      ? !elsewhere && flow.canSignInAgain()
        ? `${words.signInAgainWhy[refusal.why]} ${words.signInToSend}`
        : words.signInAgainWhy[refusal.why]
      : refusal.reason === 'connection-limit' && refusal.resetAt
        ? words.connectionLimitUntil(refusal.resetAt)
        : words.refused[reasonNow(refusal.reason)]

  // Opened for a press's refusal: nothing is drawn until the flow has it
  // (its effect), never the start for a moment.
  if (refusedHere && view.name === 'preparing') return null

  switch (view.name) {
    case 'still-opening': {
      // The tip under way, named; never this press.
      const first = flow.intent() ?? intent
      const firstTip = short(first.amount)
      const stillSending = saves
        ? savedWords.stillSaving({
            amount: firstTip,
            writer: first.writer,
            title: flow.intentTitle(),
          })
        : first.passage && pressed?.articleId === first.articleId
          ? words.stillSendingLine(firstTip)
          : words.stillSendingElsewhere(
              firstTip,
              first.writer,
              flow.intentTitle()
            )
      return (
        <div className="qt-newcomer" data-view="still-opening">
          {/* Read with the button focus lands on: a live region that
              mounts with its words may not be announced. */}
          <p className="qt-newcomer__notice" id="qt-newcomer-still">
            <strong>{stillSending}</strong>
            {words.stillOpeningRest}
          </p>
          <div className="qt-newcomer__actions">
            <Button
              variant="primary"
              size="l"
              block
              data-autofocus
              aria-describedby="qt-newcomer-still"
              onClick={close}
            >
              {words.keepReading}
            </Button>
          </div>
        </div>
      )
    }

    case 'superseded':
      return (
        <div className="qt-newcomer" data-view="superseded">
          {to}
          {line}
          <p className="qt-newcomer__notice" id="qt-newcomer-superseded">
            {supersededMessage('tip', view.reason, view.created)}
          </p>
          <div className="qt-newcomer__actions">
            <Button
              variant="primary"
              size="l"
              block
              data-autofocus
              aria-describedby="qt-newcomer-superseded"
              onClick={close}
            >
              {words.keepReading}
            </Button>
          </div>
        </div>
      )

    case 'page-retired':
      return (
        <div className="qt-newcomer" data-view="page-retired">
          {to}
          {line}
          <p className="qt-newcomer__notice" id="qt-newcomer-page-retired">
            {words.pageRetired}
          </p>
          <div className="qt-newcomer__actions">
            <Button
              variant="primary"
              size="l"
              block
              data-autofocus
              aria-describedby="qt-newcomer-page-retired"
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
          <p className="qt-newcomer__notice" id="qt-newcomer-other-tab">
            <strong>{words.otherTabLead}</strong>
            {words.otherTabRest}
          </p>
          <div className="qt-newcomer__actions">
            <Button
              variant="primary"
              size="l"
              block
              data-autofocus
              aria-describedby="qt-newcomer-other-tab"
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
            {/* Not known yet is never a failure: the wait's own name. */}
            {view.reason === 'unknown' ||
            view.reason === 'expired' ||
            flow.retrySignsIn()
              ? words.opening
              : words.accountFailedTitle}
          </h3>
          {named}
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
                {flow.retryEnded() ? null : elsewhere ? (
                  back
                ) : flow.retrySignsIn() ? (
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
                  // Sent again with no prompt between: held when it comes.
                  <AgainPress
                    key="account-failed"
                    sheetDrawn={sheetDrawn}
                    onPress={flow.retry}
                  >
                    {words.tryAgain}
                  </AgainPress>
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
          <p className="qt-newcomer__notice">{words.passkeyNotUsed}</p>
          <div className="qt-newcomer__actions">
            {/* The passkey prompt again, inside this tap. */}
            <Button
              variant="primary"
              size="l"
              block
              icon={FingerprintIcon}
              onClick={flow.retry}
            >
              {words.tryAgain}
            </Button>
            <Button variant="quiet" size="l" block onClick={close}>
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
                  // The passkey prompt inside this tap, with no passkey
                  // named: never a form first.
                  if (live.signInAnyPasskey) {
                    flow.signInHere()
                    return
                  }
                  close()
                  // Signing in, never creating an account: an account is
                  // known for this reader.
                  openSignIn(pressed ?? undefined, { mode: 'sign-in' })
                }}
              >
                {words.signInPasskey}
              </Button>
            ) : null}
          </div>
          <p className="qt-newcomer__fine">{words.savedElsewhere}</p>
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
      // Asked to be saved, and it was not, or that is not known.
      const saveRefused = view.reason in savedWords.refused
      if (!elsewhere && (saves || saveRefused)) {
        // The network is cheap again: the same tip, in the usual way.
        const cheaper = view.reason === 'save-closed' && offer?.mode === 'grant'
        const unknown = view.reason === 'network'
        const confirms =
          view.reason === 'sign-in-again' && flow.canSignInAgain()
        if (saveRefused || unknown || confirms || view.reason === 'price')
          return (
            <div className="qt-newcomer" data-view="refused">
              <h3 className="qt-newcomer__title" tabIndex={-1} data-autofocus>
                {unknown
                  ? savedWords.unknownTitle
                  : confirms
                    ? savedWords.confirmTitle
                    : savedWords.notSavedTitle}
              </h3>
              <p className="qt-newcomer__notice">
                {unknown
                  ? savedWords.unknown
                  : confirms
                    ? savedWords.confirm
                    : cheaper
                      ? savedWords.cheaper
                      : words.refused[view.reason]}
              </p>
              <div className="qt-newcomer__actions">
                {confirms ? (
                  // The system's prompt is the reader's own second step.
                  <Button
                    variant="primary"
                    size="l"
                    block
                    icon={FingerprintIcon}
                    onClick={flow.retry}
                  >
                    {words.confirmPasskey}
                  </Button>
                ) : unknown || cheaper ? (
                  <AgainPress
                    key={`saved-${view.reason}`}
                    sheetDrawn={sheetDrawn}
                    onPress={flow.retry}
                  >
                    {cheaper && gift
                      ? words.getGift(gift, tip)
                      : words.tryAgain}
                  </AgainPress>
                ) : null}
                <Button
                  variant={unknown || confirms || cheaper ? 'quiet' : 'primary'}
                  size="l"
                  block
                  onClick={close}
                >
                  {words.keepReading}
                </Button>
              </div>
            </div>
          )
      }
      // Too expensive by the time it was asked for: the same tip can be
      // saved, from the account that is there now.
      if (
        saves &&
        gift &&
        !elsewhere &&
        (view.reason === 'fee' || view.reason === 'account-fee')
      ) {
        const notice = savedWords.noticeNow(
          tip,
          gift,
          offer.days ?? SAVED_TIP_DAYS
        )
        return (
          <div className="qt-newcomer" data-view="refused">
            <h3 className="qt-newcomer__title" tabIndex={-1} data-autofocus>
              {words.notSentTitle}
            </h3>
            <p className="qt-newcomer__notice">
              {notice[0]}
              <strong>{notice[1]}</strong>
              {notice[2]}
            </p>
            <div className="qt-newcomer__actions">
              <AgainPress
                key="save-now"
                sheetDrawn={sheetDrawn}
                onPress={flow.retry}
              >
                {savedWords.save(tip)}
              </AgainPress>
              <Button variant="quiet" size="l" block onClick={close}>
                {words.notNow}
              </Button>
            </div>
          </div>
        )
      }
      // On this article only (from another, the way back replaces Try
      // again). The account's deploy failed: one Try again (the server deploys it
      // once more), then only Keep reading.
      if (
        !elsewhere &&
        (view.reason === 'account-failed' || view.reason === 'account-fee')
      )
        return (
          <div className="qt-newcomer" data-view="refused">
            <h3 className="qt-newcomer__title" tabIndex={-1} data-autofocus>
              {words.accountFailedTitle}
            </h3>
            <p className="qt-newcomer__notice">{words.refused[view.reason]}</p>
            <div className="qt-newcomer__actions">
              {flow.accountRetried() ? null : (
                <AgainPress
                  key={`account-${view.reason}`}
                  sheetDrawn={sheetDrawn}
                  onPress={flow.retry}
                >
                  {words.tryAgain}
                </AgainPress>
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
      // A press past the key's renewal window: one passkey sign-in, with the
      // account's own passkey, then this phone's key.
      if (view.reason === 'sign-in-again' && view.why === 'renewal') {
        const renewal = flow.renewal()
        // No passkey of this account to name here: the sign-in sheet, with
        // this phone's key at its end, as "I have an account".
        const noPasskey = Boolean(renewal?.looked && !renewal.found)
        return (
          <div className="qt-newcomer" data-view="refused">
            <h3 className="qt-newcomer__title" tabIndex={-1} data-autofocus>
              {words.renewalTitle}
            </h3>
            <p className="qt-newcomer__notice">
              {noPasskey ? words.renewalSignIn : words.renewal}
            </p>
            <div className="qt-newcomer__actions">
              {noPasskey ? (
                <Button
                  variant="primary"
                  size="l"
                  block
                  onClick={() => toSignIn('sign-in')}
                >
                  {words.signIn}
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="l"
                  block
                  icon={FingerprintIcon}
                  // Still looking up the passkey, or signing in with it.
                  loading={!renewal?.looked || renewal.busy}
                  onClick={flow.retry}
                >
                  {words.confirmPasskey}
                </Button>
              )}
              <Button variant="quiet" size="l" block onClick={close}>
                {words.keepReading}
              </Button>
            </div>
          </div>
        )
      }
      // The account is there; this tip needs a fresh sign-in.
      if (!elsewhere && view.reason === 'sign-in-again')
        return (
          <div className="qt-newcomer" data-view="refused">
            <h3 className="qt-newcomer__title" tabIndex={-1} data-autofocus>
              {words.readyTitle}
            </h3>
            <p className="qt-newcomer__notice">{reasonWords(view)}</p>
            <div className="qt-newcomer__actions">
              {flow.canSignInAgain() ? (
                <Button
                  variant="primary"
                  size="l"
                  block
                  icon={FingerprintIcon}
                  onClick={flow.retry}
                >
                  {words.signInAndTip(tip)}
                </Button>
              ) : null}
              <Button
                variant={flow.canSignInAgain() ? 'quiet' : 'primary'}
                size="l"
                block
                onClick={close}
              >
                {words.keepReading}
              </Button>
            </div>
          </div>
        )
      const refusedWords = elsewhere
        ? words.yourFirstTip(reasonWords(view))
        : reasonWords(view)
      // Nothing to add or retry here. (Practice money on another phone: this
      // phone gets its key after a passkey sign-in from this sheet; the
      // article bar's own press does not ask for it.)
      if (
        view.reason === 'device' ||
        view.reason === 'key-unprotected' ||
        view.reason === 'elsewhere' ||
        view.reason === 'rate-limited' ||
        view.reason === 'connection-limit' ||
        view.reason === 'price' ||
        view.reason === 'empty' ||
        view.reason === 'not-passkey' ||
        view.reason === 'refused' ||
        view.reason === 'account-in-use' ||
        view.reason === 'other-account' ||
        view.reason === 'reader-changed'
      )
        return (
          <div className="qt-newcomer" data-view="refused">
            <h3 className="qt-newcomer__title" tabIndex={-1} data-autofocus>
              {view.reason === 'other-account'
                ? words.otherAccountTitle
                : view.reason === 'reader-changed'
                  ? words.readerChangedTitle
                  : view.reason === 'connection-limit'
                    ? words.notSentTitle
                    : words.readyTitle}
            </h3>
            {named}
            <p className="qt-newcomer__notice">{refusedWords}</p>
            <div className="qt-newcomer__actions">
              <Button variant="primary" size="l" block onClick={close}>
                {words.keepReading}
              </Button>
            </div>
          </div>
        )
      // Practice money could not be checked: asked again on Try again.
      // So is a fee above what Quilltip pays.
      const later = view.reason === 'retry-later' || view.reason === 'fee'
      // Never for a press for this phone's key: no run stands behind it here,
      // and the next press on the bar asks again.
      const network =
        !refusedHere &&
        (view.reason === 'network' ||
          view.reason === 'unanswered' ||
          view.reason === 'not-open' ||
          later)
      const phones = view.reason === 'phones-today'
      const tomorrow =
        view.reason === 'run-out' || view.reason === 'had-today' || phones
      return (
        <div className="qt-newcomer" data-view="refused">
          <h3 className="qt-newcomer__title" tabIndex={-1} data-autofocus>
            {refusedTitle(view.reason)}
          </h3>
          {named}
          <p className="qt-newcomer__notice">
            {refusedWords}
            {tomorrow ? (
              <> {phones ? words.worksTomorrow : words.comesTomorrow}</>
            ) : null}
          </p>
          <div className="qt-newcomer__actions">
            {/* A passkey reader adds no money of their own, and practice
                money is what was refused: no Add money here. */}
            {network && elsewhere ? (
              <>
                {back}
                <Button variant="quiet" size="l" block onClick={close}>
                  {words.keepReading}
                </Button>
              </>
            ) : network ? (
              <>
                <AgainPress
                  key={`again-${view.reason}`}
                  sheetDrawn={sheetDrawn}
                  onPress={flow.retry}
                >
                  {words.tryTip(tip)}
                </AgainPress>
                <Button variant="quiet" size="l" block onClick={close}>
                  {later ? words.keepReading : words.notNow}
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
      const slow = view.name === 'prompting' ? view.slow : undefined
      // The notice never states a sum that is not true for this tip, and
      // none at all until the figure is known. A signed-in start is known
      // from the sheet's props before the flow's open has run.
      const asGift =
        flow.signedInStart() || (signedIn && view.name === 'preparing')
      const opened = !flow.unopened()
      // No answer from the server (offline, a limit, or another failure):
      // the primary asks again, and sends nothing.
      const offlineFirst = flow.asksAgain()
      // Pressed: the same button stays, busy, and keeps the focus.
      const askingAgain = view.name === 'preparing' && view.again === true
      // Busy once pressed: from the press while the sheet prepares (it
      // acts when the answer comes), and while the system's sheet is up.
      // Before the press the primary takes it, and shows that it did.
      const waiting =
        (view.name === 'preparing' && view.held === true) ||
        askingAgain ||
        view.name === 'prompting'
      // Above what a first tip can be (an old link, a stale tab): the
      // amount stays as asked, the primary is off, and one sentence says
      // the limit, with the way back to the amount.
      const limit = flow.firstTipLimit()
      const over = Boolean(limit && intent.amount.cents > limit.cents)
      const overWords = limit
        ? (saves ? savedWords : words).overLimit(short(limit))
        : ''
      // A signed-in start's primary names the gift ("Get $5 and tip $1"):
      // while the sheet prepares, a placeholder of its size, never a
      // passkey's words, and nothing to press: no press is held for it, so
      // it shows only once a press on it sends. Its group says it is busy.
      const giftNotReady = asGift && view.name === 'preparing' && !askingAgain
      // Its place is held from the first paint: until the offer is read,
      // bars stand where the usual sentence will, and nothing moves when it
      // comes. They state nothing: the sentence only measures them.
      const unread =
        !offer && view.name === 'preparing'
          ? asGift
            ? words.noticeReady('$5', tip, opened)
            : words.notice('$5', tip)
          : null
      const notice =
        !offer || !gift
          ? null
          : saves
            ? over
              ? savedWords.noticeOver
              : savedWords.notice(tip, gift, offer.days ?? SAVED_TIP_DAYS)
            : over
              ? asGift
                ? words.noticeReadyOver(gift, opened)
                : words.noticeOver(gift)
              : intent.amount.cents === offer.gift.cents
                ? asGift
                  ? words.noticeReadyAll(gift, opened)
                  : words.noticeAll(gift)
                : asGift
                  ? words.noticeReady(gift, tip, opened)
                  : words.notice(gift, tip)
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
          ) : unread ? (
            <p
              className="qt-newcomer__notice"
              data-unread=""
              aria-hidden="true"
            >
              <span data-words={unread[0]} />
              <strong data-words={unread[1]} />
              <span data-words={unread[2]} />
            </p>
          ) : null}
          <div
            className="qt-newcomer__actions"
            aria-busy={giftNotReady || undefined}
          >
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
                    : note === 'cancelled' && saves
                      ? savedWords.cancelled
                      : note
                        ? words[
                            note === 'cancelled'
                              ? 'cancelled'
                              : note === 'failed'
                                ? 'createFailed'
                                : note === 'exists'
                                  ? 'exists'
                                  : note === 'not-started'
                                    ? 'notStarted'
                                    : note === 'page-retired'
                                      ? 'pageRetired'
                                      : note === 'signed-in'
                                        ? 'signedIn'
                                        : note === 'storage'
                                          ? 'storage'
                                          : note === 'tap-again'
                                            ? 'tapAgain'
                                            : note === 'lost'
                                              ? 'lost'
                                              : note === 'timed-out'
                                                ? 'timedOut'
                                                : 'offline'
                          ]
                        : slow === 'device'
                          ? (saves ? savedWords : words).passkeyLook
                          : slow === 'server'
                            ? words.passkeyAnswered
                            : ''}
            </p>
            <StartPress
              // "Try again" sends nothing: it asks for the offer again.
              gift={asGift && !offlineFirst && !askingAgain}
              notReady={giftNotReady}
              sheetDrawn={sheetDrawn}
              icon={asGift ? undefined : FingerprintIcon}
              loading={waiting}
              describedBy={
                note
                  ? 'qt-newcomer-note'
                  : over
                    ? 'qt-newcomer-over'
                    : undefined
              }
              unavailable={over ? overWords : undefined}
              // Straight to the system prompt: nothing awaited first.
              onPress={() => flow.create()}
            >
              {offlineFirst || askingAgain
                ? words.tryAgain
                : view.name === 'prompting'
                  ? words.waitingForPasskey
                  : saves
                    ? (asGift ? savedWords.save : savedWords.create)(tip)
                    : asGift && gift
                      ? words.getGift(gift, tip)
                      : words.create(tip)}
            </StartPress>

            {over ? (
              <Button variant="quiet" size="l" block onClick={close}>
                {words.changeAmount}
              </Button>
            ) : null}
            {note === 'not-started' ? (
              <Button variant="quiet" size="l" block onClick={close}>
                {words.keepReading}
              </Button>
            ) : null}
            {/* Signed in already: no sign-in, no other account to make. */}
            {slow === 'device' ? (
              // In the place of "I have an account", so nothing moves.
              <div className="qt-newcomer__ways">
                {view.name === 'prompting' && view.again ? (
                  <Button size="l" block onClick={flow.promptAgain}>
                    {words.tryAgain}
                  </Button>
                ) : null}
                <Button
                  variant="quiet"
                  size="l"
                  block
                  onClick={flow.cancelPrompt}
                >
                  {words.cancel}
                </Button>
              </div>
            ) : slow === 'server' ? (
              <Button variant="quiet" size="l" block onClick={close}>
                {words.keepReading}
              </Button>
            ) : asGift ? null : (
              haveAccount
            )}
          </div>
          {/* A reader with a wallet can tip at once at any price: where the
              tip would only be saved, that way stands before the fine print. */}
          {!asGift && saves ? wallet : null}
          {asGift ? fine : finePasskey}
          {asGift || saves ? null : wallet}
        </div>
      )
    }
  }
}
