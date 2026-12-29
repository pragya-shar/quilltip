'use client'

import { useLayoutEffect, useRef, useState } from 'react'
import { addressOnThisSite } from '@/lib/share/landing'
import { Button } from '@/system/components/Button'
import { ShareIcon } from '@/system/icons'
import { shareAddress, shareDeadline } from '@/system/shareAttempt'
import { showToast } from '@/system/toast'
import type { SentReceipt } from './receipt'
import {
  SHARE_LINE_NO_LINK,
  SHARE_LINE_TITLE,
  shareLineText,
} from './shareLine'
import { useLineAddress } from './useLineAddress'
import { writtenBy } from './writtenBy'

const SHARE_ARTICLE_TITLE = 'Share article'
const SHARE_NOW = 'Share now'
const SHARE_UNCONFIRMED = 'Sharing could not be confirmed'
type Attempt = ReturnType<typeof shareDeadline>

/**
 * Share, first among a receipt's actions: the line's own address (or the
 * article's) in the system's share, or copied where there is none. A press
 * whose address took too long to make shares on the next press.
 */
export function ReceiptShare({
  article,
  line,
}: Pick<SentReceipt, 'article' | 'line'>) {
  const { make } = useLineAddress(
    line
      ? {
          articleId: article.id,
          contentVersion: article.version.contentVersion ?? 0,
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
    []
  )

  const isCurrent = (attempt: Attempt) => pending.current === attempt

  const finish = (attempt: Attempt) => {
    attempt.end()
    pending.current = null
    setMaking(false)
  }

  const expire = (attempt: Attempt) => {
    if (!isCurrent(attempt)) return
    finish(attempt)
    showToast({ title: SHARE_UNCONFIRMED })
  }

  const inTime = (attempt: Attempt) => isCurrent(attempt) && attempt.current()

  const shareAt = async (url: string, attempt: Attempt) => {
    let copyRefused = false
    const result = await shareAddress(url, {
      text: line
        ? shareLineText(line.text, writtenBy(article), article.credit)
        : undefined,
      deadline: attempt,
      canUseSelection: () => inTime(attempt),
      onRefused: (method) => {
        copyRefused = method === 'copy'
      },
    })
    if (!inTime(attempt)) return
    if (result === 'refused') {
      setAgain(true)
      finish(attempt)
      if (copyRefused) showToast({ title: url })
    } else {
      finish(attempt)
      if (result === 'copied') showToast({ tone: 'done', title: 'Link copied' })
    }
  }

  const onShare = () => {
    if (pending.current && inTime(pending.current)) return
    setAgain(false)
    const attempt: Attempt = shareDeadline(() => expire(attempt))
    pending.current = attempt
    setMaking(true)
    // Ready: the native share or clipboard call runs within this press.
    const prepared = line
      ? ready.current
      : addressOnThisSite(article.href, window.location.origin)
    if (prepared) return void shareAt(prepared, attempt)
    const address = line ? make() : Promise.resolve(null)
    void address.then((url) => {
      if (!inTime(attempt)) return
      if (!url) {
        finish(attempt)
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
      <Button
        variant="primary"
        size="l"
        icon={ShareIcon}
        loading={making}
        onClick={onShare}
      >
        {label}
      </Button>
      <span className="qt-visually-hidden" role="status">
        {again ? SHARE_NOW : ''}
      </span>
    </>
  )
}
