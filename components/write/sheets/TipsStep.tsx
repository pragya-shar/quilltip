'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useConvex } from 'convex/react'
import { Button } from '@/system/components/Button'
import { Icon } from '@/system/components/Icon'
import { Notice } from '@/system/components/Notice'
import { DoneIcon, LinkIcon, ShareIcon } from '@/system/icons'
import { focusDestination } from '@/system/inputModality'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { useSteadyQuery } from '@/lib/convex/useSteadyQuery'
import {
  needsRequestDetail,
  SET_UP_TIPS,
  tipsState,
  tipsStepView,
  type LedgerRead,
  type MoveStep,
  type RegistrarPhase,
  type RegistrarResult,
} from '@/lib/drafts/tipsRegistrar'
import { useSettlingPresses } from '@/hooks/write/useSettlingPresses'
import { useMyPasskeyAccount } from '@/hooks/write/passkeyTips'
import { useSessionQuery } from '@/hooks/write/useSessionQuery'
import { PasskeyTips } from './PasskeyTips'
import { loadRegistrar } from './tips/registrar'
import {
  canShareSheet,
  copyLink,
  shareArticle,
  shownAddress,
} from '@/lib/drafts/shareArticle'
import { showToast } from '@/system/toast'
import { sheetStack } from '@/shell/sheetStack'
import { warmSheet } from '@/shell/sheets/preload'
import { WALLET_SHEET } from '@/components/pocket/walletSheet'

const ACTION_WORDS = {
  'turn-on': 'Turn on tips',
  'try-again': 'Try again: turn on tips',
  move: 'Move tips to your wallet',
  accept: 'Accept the move',
} as const

const shorten = (address: string) =>
  `${address.slice(0, 4)}…${address.slice(-4)}`

/**
 * After publishing: tips are turned on here, on the writer's press, in
 * their own wallet. Every state says what is true (`tipsStepView`): off
 * until turned on, what the wallet is asked to approve and its fee,
 * checking until the account has confirmed it, on once it has, paused when
 * the address tips go to is no longer confirmed. A refusal, a failure or a
 * request that did not complete leaves the article published with tips off
 * and offers the action again. Going to the article is always possible,
 * as the last and quietest action. Just published, the sheet also shows the
 * line card, Share the line (the system's share sheet) and Copy link.
 */
export function TipsStep({
  articleId,
  title,
  path,
  onGo,
  line = null,
  card = null,
  permanentCopy = null,
}: {
  articleId: string
  title: string
  /** The article's address on this site, once known. */
  path: string | null
  onGo: () => void
  /** The share line, sent with the link by Share the line. */
  line?: string | null
  /** The line card, just published. */
  card?: ReactNode
  permanentCopy?: string | null
}) {
  const convex = useConvex()
  const id = articleId as Id<'articles'>
  const registration = useSteadyQuery(api.publishing.registrationState, {
    articleId: id,
  })
  // The request's own record, only where the step needs it (a request in
  // progress: was it sent, and until when; tips paused: where they go).
  const detail = useSteadyQuery(
    api.chain.articles.getRegistration,
    needsRequestDetail(registration) ? { articleId: id } : 'skip'
  )
  const link = useSessionQuery(api.walletLink.getMyWalletLink)
  // A writer whose account is a passkey account turns tips on with it
  // (PasskeyTips); no passkey, or a sign-in-only one beside a wallet: here.
  const passkey = useMyPasskeyAccount()
  const passkeyWriter =
    passkey.stage === 'setting-up' ||
    passkey.stage === 'ready' ||
    passkey.stage === 'failed'
  const [phase, setPhase] = useState<RegistrarPhase | null>(null)
  const [fee, setFee] = useState<string | null>(null)
  const [result, setResult] = useState<RegistrarResult | null>(null)
  // Which request `phase` and `result` are of: turning tips on, or a step
  // of moving a paused article to the confirmed address.
  const [run, setRun] = useState<'turn-on' | MoveStep>('turn-on')
  const [now, setNow] = useState(() => Date.now())
  const running = useRef(false)
  const request = useRef<AbortController | null>(null)
  const heading = useRef<HTMLParagraphElement>(null)
  useEffect(() => focusDestination(heading.current), [])
  // Leaving mid-request stops it: no further step starts, a wallet choice
  // still open closes, and the wallet is never asked to sign.
  useEffect(() => () => request.current?.abort(), [])

  // A move waiting for its acceptance is offered only once the network's
  // own latest ledger says it is still open (`moveState`): the account's
  // indexer can be behind. Read again at its last ledger, and after each
  // acceptance pressed.
  const liveUntil =
    detail?.canAccept === true
      ? (detail.registration?.pendingAuthorLiveUntil ?? null)
      : null
  const [reread, setReread] = useState(0)
  const [ledger, setLedger] = useState<{
    of: string
    read: LedgerRead
  } | null>(null)
  const readKey = liveUntil === null ? null : `${liveUntil}|${reread}`
  useEffect(() => {
    if (readKey === null) return
    let live = true
    loadRegistrar()
      .then((registrars) => registrars.latestLedger())
      .then(
        (read) => live && setLedger({ of: readKey, read }),
        () => live && setLedger({ of: readKey, read: null })
      )
    return () => {
      live = false
    }
  }, [readKey])
  const ledgerRead: LedgerRead | undefined =
    readKey === null
      ? undefined
      : ledger?.of === readKey
        ? ledger.read
        : 'reading'
  useEffect(() => {
    if (typeof ledgerRead !== 'number' || liveUntil === null) return
    if (ledgerRead > liveUntil) return
    // Ledgers close about every five seconds.
    const timer = setTimeout(
      () => setReread((n) => n + 1),
      Math.max(5_000, (liveUntil - ledgerRead + 1) * 5_000)
    )
    return () => clearTimeout(timer)
  }, [ledgerRead, liveUntil])

  const recorded = tipsState(registration, detail ?? undefined, now, ledgerRead)
  // A request prepared but not sent stops blocking at its time bound.
  const until = recorded.kind === 'unfinished' ? recorded.until : null
  useEffect(() => {
    if (until === null) return
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.max(0, until - Date.now()) + 500
    )
    return () => clearTimeout(timer)
  }, [until])

  const address =
    link?.state === 'verified' && link.address ? shorten(link.address) : null
  const view = tipsStepView({
    recorded,
    phase,
    result,
    feeStroops: fee,
    title,
    address,
    noWallet: link?.state === 'none',
    run,
  })
  // A second tap never presses what a result put in the first one's place.
  const settle = useSettlingPresses<HTMLDivElement>(
    `${view.action ?? ''}|${view.busy}`
  )

  const start = async () => {
    // One request at a time; the account refuses a second while one is open.
    const action = view.action
    if (running.current || action === null) return
    running.current = true
    const controller = new AbortController()
    request.current = controller
    const next =
      action === 'move' ? 'propose' : action === 'accept' ? 'accept' : 'turn-on'
    setRun(next)
    setResult(null)
    setFee(null)
    setPhase('preparing')
    try {
      const registrars = await loadRegistrar()
      const registrar =
        next === 'propose'
          ? registrars.proposeMove
          : next === 'accept'
            ? registrars.acceptMove
            : registrars.default
      setResult(
        await registrar({
          articleId,
          convex,
          signal: controller.signal,
          to:
            link?.state === 'verified' && link.address
              ? link.address
              : undefined,
          onPhase: (next, detail) => {
            setPhase(next)
            if (detail) setFee(detail.feeStroops)
          },
        })
      )
    } catch {
      setResult({
        status: 'failed',
        code: null,
        title:
          next === 'turn-on'
            ? 'Tips were not turned on'
            : 'Tips were not moved',
        detail: 'Something stopped the request. Nothing was signed.',
      })
    } finally {
      running.current = false
      if (request.current === controller) request.current = null
      if (next === 'accept') setReread((n) => n + 1)
      setNow(Date.now())
      setPhase(null)
    }
  }

  const url = path ? new URL(path, window.location.origin).href : null
  const [sheet] = useState(() => canShareSheet())
  const said = (outcome: string) => {
    if (outcome === 'copied') showToast({ title: 'Link copied.' })
    else if (outcome === 'failed')
      showToast({
        title: 'The link could not be copied. Copy the address above.',
        tone: 'info',
      })
  }
  const share = async () => {
    if (url) said(await shareArticle(url, { title, line }))
  }
  const copy = async () => {
    if (url) said(await copyLink(url))
  }

  return (
    <div className="qt-write-publish" ref={settle}>
      <p className="qt-write-live__title" ref={heading} tabIndex={-1}>
        <Icon icon={DoneIcon} size={20} />
        Published
      </p>
      {permanentCopy ? (
        <p className="qt-write-publish__note" role="status">
          {permanentCopy}
        </p>
      ) : null}
      {url ? (
        <>
          <p className="qt-write-publish__address">{shownAddress(url)}</p>
          {card}
          <div className="qt-write-publish__actions">
            {sheet ? (
              <Button
                variant="primary"
                size="l"
                block
                icon={ShareIcon}
                onClick={() => void share()}
              >
                Share the line
              </Button>
            ) : null}
            <Button
              variant={sheet ? 'secondary' : 'primary'}
              size="l"
              block
              icon={LinkIcon}
              onClick={() => void copy()}
            >
              Copy link
            </Button>
          </div>
        </>
      ) : null}
      {passkey.stage === undefined ? null : passkeyWriter ? (
        <PasskeyTips
          articleId={articleId}
          registration={registration}
          recorded={recorded.kind}
          title={title}
          stage={passkey.stage}
          retryAccount={passkey.retry}
        />
      ) : (
        <>
          <div className="qt-write-publish__rows">
            <div className="qt-write-publish__row" aria-live="polite">
              <span className="qt-write-publish__row-title">Tips</span>
              <span className="qt-write-publish__row-text">{view.words}</span>
              {view.action && view.where ? (
                <span className="qt-write-publish__row-text">{view.where}</span>
              ) : null}
            </div>
          </div>
          {view.notice ? (
            <Notice tone={view.notice.tone} live title={view.notice.title}>
              {view.notice.text}
            </Notice>
          ) : null}
          {view.wallet ? (
            <div className="qt-write-publish__actions">
              {/* Opens the Pocket's earnings wallet sheet over this step;
              closing it returns here, where Turn on tips then shows. Set
              up tips is quiet: a newcomer is not pressed toward a wallet. */}
              <Button
                variant={view.wallet === SET_UP_TIPS ? 'quiet' : 'primary'}
                size="l"
                block
                {...warmSheet(WALLET_SHEET)}
                onClick={() => sheetStack.open(WALLET_SHEET, { from: 'write' })}
              >
                {view.wallet}
              </Button>
            </div>
          ) : null}
          {view.action ? (
            <div className="qt-write-publish__actions">
              {/* The button stays while the wallet is asked (busy, ignoring
              presses), so focus has somewhere to come back to. */}
              <Button
                variant="secondary"
                size="l"
                block
                loading={view.busy}
                onClick={() => void start()}
              >
                {ACTION_WORDS[view.action]}
              </Button>
              {view.foot ? (
                <p className="qt-write-publish__note">{view.foot}</p>
              ) : null}
            </div>
          ) : null}
          {/* After the action: the way on when it cannot help. */}
          {view.fix ? (
            <Button
              variant={view.action ? 'quiet' : 'secondary'}
              href={view.fix.href}
            >
              {view.fix.label}
            </Button>
          ) : null}
        </>
      )}
      {/* Last and quiet: the way to the article, known address or not. */}
      <Button variant="quiet" size="l" block onClick={onGo}>
        Go to your article
      </Button>
    </div>
  )
}
