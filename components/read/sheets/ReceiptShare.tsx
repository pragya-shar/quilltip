'use client'

import { useLayoutEffect, useRef, useState } from 'react'
import { addressOnThisSite } from '@/lib/share/landing'
import { Button } from '@/system/components/Button'
import { showToast } from '@/system/toast'
import type { ReceiptProps } from '../receipt'
import {
  SHARE_LINE_NO_LINK,
  SHARE_LINE_TITLE,
  shareLineText,
} from '../shareLine'
import { useLineAddress } from '../useLineAddress'
import { shareReceiptLink } from './shareReceiptLink'

const SHARE_ARTICLE_TITLE = 'Share article'
const SHARE_NOW = 'Share now'
const SHARE_UNCONFIRMED = 'Sharing could not be confirmed'
export const SHARE_ATTEMPT_MS = 8000

export type ShareState = 'pending' | 'shared' | 'released' | 'retry'
type Attempt = { until: number; timer: ReturnType<typeof setTimeout> }

export function ReceiptShare({
  article,
  line,
  peek,
}: Pick<ReceiptProps, 'article' | 'line'> & {
  peek?: { signal: AbortSignal; onShareState: (state: ShareState) => void }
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
      clearTimeout(pending.current?.timer)
      pending.current = null
    },
    []
  )

  const isCurrent = (attempt: Attempt) =>
    pending.current === attempt && !peek?.signal.aborted

  const finish = (attempt: Attempt, state: ShareState) => {
    clearTimeout(attempt.timer)
    pending.current = null
    setMaking(false)
    peek?.onShareState(state)
  }

  const expire = (attempt: Attempt) => {
    if (!isCurrent(attempt)) return
    finish(attempt, 'released')
    showToast({ title: SHARE_UNCONFIRMED })
  }

  const inTime = (attempt: Attempt) => {
    if (!isCurrent(attempt)) return false
    if (Date.now() < attempt.until) return true
    expire(attempt)
    return false
  }

  const shareAt = async (url: string, attempt: Attempt) => {
    let copyRefused = false
    const result = await shareReceiptLink(url, {
      text: line ? shareLineText(line.text, article.writer.name) : undefined,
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
    if (peek?.signal.aborted) return
    setAgain(false)
    const attempt = {
      until: Date.now() + SHARE_ATTEMPT_MS,
      timer: setTimeout(() => expire(attempt), SHARE_ATTEMPT_MS),
    }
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
