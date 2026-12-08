'use client'

import { useEffect, useState } from 'react'
import { useQuery } from 'convex/react'
import { Button } from '@/system/components/Button'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import type { RegistrationState } from '@/lib/drafts/tipsRegistrar'
import {
  ACCOUNT_SLOW_MS,
  passkeyTipsView,
  type PasskeyStage,
} from '@/lib/drafts/passkeyTips'
import {
  usePasskeyTipsClosed,
  useTurnOnTips,
  useWriterPasskeyAvailability,
  type TipsArticle,
} from '@/hooks/write/passkeyTips'

/**
 * The tips block for a passkey writer (lib/drafts/passkeyTips): the
 * account opening, tips off with one Turn on tips, the one passkey approval,
 * checking, on; and every way it can stop, with the article published
 * throughout. Turn on tips calls the request from the tap itself, so the
 * passkey prompt opens with nothing awaited first.
 */
export function PasskeyTips({
  articleId,
  title,
  stage,
  retryAccount,
  registration,
}: {
  articleId: string
  /** The article's registration state, as the Tips step reads it. */
  registration: RegistrationState | null | undefined
  title: string
  stage: PasskeyStage
  retryAccount: () => Promise<boolean>
}) {
  const availability = useWriterPasskeyAvailability()
  // This page cannot sign for the account: not available, nothing loads.
  const closed = usePasskeyTipsClosed()
  // The article as published: the request hashes exactly what is shown.
  const row = useQuery(
    api.articles.getArticleById,
    availability?.turnOnTips && stage === 'ready' && closed === false
      ? { id: articleId as Id<'articles'> }
      : 'skip'
  ) as
    | {
        _id: string
        authorId: string
        title: string
        content: unknown
        contentVersion?: number
        published?: boolean
      }
    | null
    | undefined
  const article: TipsArticle | null =
    row?.published && row.contentVersion !== undefined
      ? {
          id: row._id,
          authorId: row.authorId,
          title: row.title,
          content: row.content,
          contentVersion: row.contentVersion,
        }
      : null
  const tips = useTurnOnTips(article)

  // An account that is still opening past ACCOUNT_SLOW_MS is said to be
  // slow; counted from when this block first saw it opening.
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (stage !== 'setting-up') {
      setSlow(false)
      return
    }
    const timer = setTimeout(() => setSlow(true), ACCOUNT_SLOW_MS)
    return () => clearTimeout(timer)
  }, [stage])
  const [retryRefused, setRetryRefused] = useState(false)
  const [retrying, setRetrying] = useState(false)

  const view = passkeyTipsView({
    stage,
    availability,
    registration,
    tips: tips.state,
    title,
    slow,
    retryRefused,
    closed: closed === true,
  })
  if (!view || view.words === null) return null

  const press = () => {
    const action = view.action
    if (!action) return
    switch (action.kind) {
      case 'turn-on':
        // From the tap, synchronously: the prompt needs nothing awaited.
        if (!action.waits) tips.run()
        return
      case 'retry':
        tips.retry()
        return
      case 'retry-account':
        if (retrying) return
        setRetrying(true)
        void retryAccount().then((ok) => {
          setRetrying(false)
          if (!ok) setRetryRefused(true)
        })
        return
    }
  }

  return (
    <>
      <div className="qt-write-publish__rows">
        <div className="qt-write-publish__row" aria-live="polite">
          <span className="qt-write-publish__row-title">Tips</span>
          <span className="qt-write-publish__row-text">{view.words}</span>
        </div>
      </div>
      {view.action || view.busy ? (
        <div className="qt-write-publish__actions">
          <Button
            variant="secondary"
            size="l"
            block
            loading={view.busy || retrying}
            unavailable={view.action?.kind === 'turn-on' && view.action.waits}
            onClick={press}
          >
            {view.action?.label ?? 'Turn on tips'}
          </Button>
        </div>
      ) : null}
    </>
  )
}
