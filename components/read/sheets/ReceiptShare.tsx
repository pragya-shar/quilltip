'use client'

import { useLayoutEffect, useRef, useState } from 'react'
import { addressOnThisSite } from '@/lib/share/landing'
import { Button } from '@/system/components/Button'
import { shareAddress, shareDeadline } from '@/system/shareAttempt'
import { showToast } from '@/system/toast'
import type { ReceiptProps } from '../receipt'
import {
  SHARE_LINE_NO_LINK,
  SHARE_LINE_TITLE,
  shareLineText,
} from '../shareLine'
import { useLineAddress } from '../useLineAddress'

const SHARE_ARTICLE_TITLE = 'Share article'
const SHARE_NOW = 'Share now'
const SHARE_UNCONFIRMED = 'Sharing could not be confirmed'
export type ShareState = 'pending' | 'shared' | 'released' | 'retry'
type Attempt = ReturnType<typeof shareDeadline>

export function ReceiptShare({
  article,
  line,
  peek,
  open = true,
}: Pick<ReceiptProps, 'article' | 'line'> & {
  peek?: { signal: AbortSignal; onShareState: (state: ShareState) => void }
  open?: boolean
}) {
  const { make } = useLineAddress(
    line
      ? {
          articleId: article.id,
          passage: line,
          fallbackHref: line.anchor
            ? `${article.href}#${line.anchor}`
            : article.href,
        }
      : null
  )
  const ready = useRef<string>(null)
  const pending = useRef<Attempt | null>(null)
  const [making, setMaking] = useState(false)
  const [again, setAgain] = useState(false)
  useLayoutEffect(
    () => () => {
      pending.current?.end()
      pending.current = null
    },
    [open]
  )

  const isCurrent = (attempt: Attempt) =>
    pending.current === attempt && !peek?.signal.aborted

  const finish = (attempt: Attempt, state: ShareState) => {
    attempt.end()
    pending.current = null
    setMaking(false)
    peek?.onShareState(state)
  }

  const expire = (attempt: Attempt) => {
    if (!isCurrent(attempt)) return
    finish(attempt, 'released')
    showToast({ title: SHARE_UNCONFIRMED })
  }

  const inTime = (attempt: Attempt) => isCurrent(attempt) && attempt.current()

  const shareAt = async (url: string, attempt: Attempt) => {
    let copyRefused = false
    const result = await shareAddress(url, {
      text: line ? shareLineText(line.text, article.writer.name) : undefined,
      deadline: attempt,
      canUseSelection: () => inTime(attempt),
      onRefused: (method) => {
        copyRefused = method === 'copy'
      },
    })
    if (!inTime(attempt)) return
    if (result === 'refused') {
      setAgain(true)
      finish(attempt, 'retry')
      if (copyRefused) showToast({ title: url })
    } else {
      finish(attempt, result === 'cancelled' ? 'released' : 'shared')
      if (result === 'copied') showToast({ tone: 'done', title: 'Link copied' })
    }
  }

  const onShare = () => {
    if (pending.current && inTime(pending.current)) return
    if (!open || peek?.signal.aborted) return
    setAgain(false)
    const attempt: Attempt = shareDeadline(() => expire(attempt))
    pending.current = attempt
    setMaking(true)
    peek?.onShareState('pending')
    // Ready: the native share or clipboard call runs within this press.
    const prepared = line
      ? ready.current
      : addressOnThisSite(article.href, window.location.origin)
    if (prepared) return void shareAt(prepared, attempt)
    const address = line ? make() : Promise.resolve(null)
    void address.then((url) => {
      if (!inTime(attempt)) return
      if (!url) {
        finish(attempt, 'released')
        showToast({ title: SHARE_LINE_NO_LINK })
        return
      }
      ready.current = url
      void shareAt(url, attempt)
    })
  }

  const label = again
    ? SHARE_NOW
    : line
      ? SHARE_LINE_TITLE
      : SHARE_ARTICLE_TITLE
  return (
    <>
      {peek ? (
        <button
          type="button"
          className="qt-read__chip"
          aria-busy={making || undefined}
          aria-disabled={making || undefined}
          onClick={onShare}
        >
          {label}
        </button>
      ) : (
        <Button variant="secondary" block loading={making} onClick={onShare}>
          {label}
        </Button>
      )}
      <span className="qt-visually-hidden" role="status">
        {again ? SHARE_NOW : ''}
      </span>
    </>
  )
}
