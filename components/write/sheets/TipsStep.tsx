'use client'

import { useEffect, useRef, useState } from 'react'
import { useConvex, useQuery } from 'convex/react'
import { Button } from '@/system/components/Button'
import { Icon } from '@/system/components/Icon'
import { Notice } from '@/system/components/Notice'
import { TestnetNote } from '@/system/components/TestnetNote'
import { DoneIcon } from '@/system/icons'
import { focusDestination } from '@/system/inputModality'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import {
  PHASE_WORDS,
  tipsState,
  type RegistrarPhase,
  type RegistrarResult,
} from '@/lib/drafts/tipsRegistrar'

const shorten = (address: string) =>
  `${address.slice(0, 4)}…${address.slice(-4)}`

/**
 * After publishing: tips are turned on here, on the writer's press, in
 * their own wallet. Every state says what is true: off until turned on,
 * what the wallet is asked to approve, checking until the account has
 * confirmed it, on once it has. A refusal or a failure leaves the article
 * published with tips off and offers the action again. Publishing never
 * depended on it.
 */
export function TipsStep({
  articleId,
  title,
  onGo,
}: {
  articleId: string
  title: string
  onGo: () => void
}) {
  const convex = useConvex()
  const registration = useQuery(api.chain.articles.getRegistration, {
    articleId: articleId as Id<'articles'>,
  })
  const link = useQuery(api.walletLink.getMyWalletLink)
  const [phase, setPhase] = useState<RegistrarPhase | null>(null)
  const [result, setResult] = useState<RegistrarResult | null>(null)
  const running = useRef(false)
  const heading = useRef<HTMLParagraphElement>(null)
  useEffect(() => focusDestination(heading.current), [])

  const recorded = tipsState(registration)
  // While this sheet's own request runs, or after it ended without sending
  // anything, the account's open record is that request: the step shows
  // the local outcome, not "checking".
  const endedUnsent =
    result !== null && result.status !== 'submitted' && phase === null
  const state =
    recorded.kind === 'confirming' && (phase !== null || endedUnsent)
      ? ({ kind: 'off' } as const)
      : recorded
  const address =
    link?.state === 'verified' && link.address ? shorten(link.address) : null

  const turnOn = async () => {
    // One request at a time; the account refuses a second while one is open.
    if (running.current || state.kind !== 'off') return
    running.current = true
    setResult(null)
    setPhase('preparing')
    try {
      const { default: registerTips } = await import('./tips/registerTips')
      setResult(await registerTips({ articleId, convex, onPhase: setPhase }))
    } catch {
      setResult({
        status: 'failed',
        title: 'Tips were not turned on',
        detail: 'Something stopped the request. Nothing was signed.',
      })
    } finally {
      running.current = false
      setPhase(null)
    }
  }

  // The account's record decides once a request was sent: never guessed.
  const sent = result?.status === 'submitted'
  let words: string
  if (phase)
    words =
      phase === 'signing'
        ? `Approve in your wallet: turn on tips for “${title.trim() || 'Untitled'}”, paid to ${address ?? 'your receiving address'}.`
        : PHASE_WORDS[phase]
  else if (state.kind === 'on') words = 'On. You keep 97.5% of every tip.'
  else if (state.kind === 'confirming' || (sent && state.kind === 'off'))
    words = 'Checking that tips are on. This can take a minute.'
  else if (state.kind === 'review')
    words = 'Quilltip is checking this request. Tips stay off until it is done.'
  else if (state.kind === 'not-here')
    words = 'Off for this article. They cannot be turned on here yet.'
  else if (state.kind === 'loading') words = ''
  else words = 'Tips are off for this article until you turn them on.'

  // The button stays while the wallet is asked (busy, ignoring presses),
  // so focus has somewhere to come back to.
  const offerAction = state.kind === 'off' && !sent
  return (
    <div className="qt-write-publish">
      <p className="qt-write-live__title" ref={heading} tabIndex={-1}>
        <Icon icon={DoneIcon} size={20} />
        Published.
      </p>
      <div className="qt-write-publish__rows">
        <div className="qt-write-publish__row" aria-live="polite">
          <span className="qt-write-publish__row-title">Tips</span>
          <span className="qt-write-publish__row-text">{words}</span>
          {offerAction && address ? (
            <span className="qt-write-publish__row-text">
              They go to your receiving address {address}. Your wallet asks you
              to approve this once, from that address.
            </span>
          ) : null}
        </div>
      </div>
      {result?.status === 'cancelled' && state.kind === 'off' ? (
        <Notice tone="info" live>
          Nothing was signed. Your article is published; tips are off.
        </Notice>
      ) : null}
      {result?.status === 'failed' && state.kind === 'off' ? (
        <Notice tone="failure" live title={result.title}>
          {result.detail} Your article is published; tips are off.
        </Notice>
      ) : null}
      <TestnetNote />
      <div className="qt-write-publish__actions">
        {offerAction ? (
          <Button
            variant="primary"
            size="l"
            block
            loading={phase !== null}
            onClick={() => void turnOn()}
          >
            {result ? 'Try again: turn on tips' : 'Turn on tips'}
          </Button>
        ) : null}
        <Button
          variant={offerAction ? 'secondary' : 'primary'}
          size="l"
          block
          onClick={onGo}
          disabled={phase !== null}
        >
          Go to your article
        </Button>
      </div>
    </div>
  )
}
