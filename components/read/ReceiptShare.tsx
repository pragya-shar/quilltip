'use client'

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { addressOnThisSite } from '@/lib/share/landing'
import { Button } from '@/system/components/Button'
import { ShareIcon } from '@/system/icons'
import { shareAddress, shareDeadline } from '@/system/shareAttempt'
import { dismissToast, showToast } from '@/system/toast'
import type { SentReceipt } from './receipt'
import {
  SHARE_LINE_CHANGED,
  SHARE_LINE_NO_LINK,
  SHARE_LINE_TITLE,
  shareLineText,
} from './shareLine'
import { useLineAddress, type LineAddress } from './useLineAddress'
import { writtenBy } from './writtenBy'

const SHARE_ARTICLE_TITLE = 'Share article'
const SHARE_NOW = 'Share now'
const SHARE_UNCONFIRMED = 'Sharing could not be confirmed'
type Attempt = ReturnType<typeof shareDeadline>

/**
 * Share, first among a receipt's actions: the line's own address (or the
 * article's) in the system's share, or copied where there is none. A press
 * whose address took too long to make shares on the next press. Once the
 * line is known to have changed in the article, the button is the article's,
 * the tipped words are not handed over, and the reader is told once. So they
 * are when the article is not public any more. From then on no address made
 * before is copied, shown or confirmed.
 */
export function ReceiptShare({
  article,
  line,
}: Pick<SentReceipt, 'article' | 'line'>) {
  const { address, failed, make, now } = useLineAddress(
    line
      ? {
          articleId: article.id,
          contentVersion: article.version.contentVersion ?? 0,
          passage: line,
          articleHref: article.href,
        }
      : null
  )
  const pending = useRef<Attempt | null>(null)
  const [making, setMaking] = useState(false)
  const [again, setAgain] = useState(false)
  const changed = address?.changed ?? false
  const answer = failed
    ? SHARE_LINE_NO_LINK
    : changed
      ? SHARE_LINE_CHANGED
      : null
  /** The toast that shows a link for a copy by hand. */
  const byHand = useRef<number | null>(null)
  useEffect(() => {
    if (!answer || byHand.current === null) return
    dismissToast(byHand.current)
    byHand.current = null
  }, [answer])
  const told = useRef<string | null>(null)
  // Once the system's share, which covers the page, is gone.
  useEffect(() => {
    if (making || told.current === answer) return
    told.current = answer
    if (answer) showToast({ title: answer })
  }, [answer, making])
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

  /** Whether this address is still the one to give: the server's answer can
   * come while the browser copies. An article's receipt asks nothing. */
  const stands = (url: string) => now() === undefined || now()?.url === url

  const shareAt = async (to: LineAddress, attempt: Attempt) => {
    let copyRefused = false
    const result = await shareAddress(to.url, {
      text:
        line && !to.changed
          ? shareLineText(line.text, writtenBy(article), article.credit)
          : undefined,
      deadline: attempt,
      canUseSelection: () => inTime(attempt) && stands(to.url),
      onRefused: (method) => {
        copyRefused = method === 'copy'
      },
    })
    if (!inTime(attempt)) return
    finish(attempt)
    if (result === 'refused') {
      const url = stands(to.url) ? to.url : now()?.url
      if (!url) return
      setAgain(true)
      if (copyRefused) byHand.current = showToast({ title: url })
    } else if (result === 'copied' && stands(to.url))
      showToast({ tone: 'done', title: 'Link copied' })
  }

  const onShare = () => {
    if (pending.current && inTime(pending.current)) return
    setAgain(false)
    if (failed) return void showToast({ title: SHARE_LINE_NO_LINK })
    const attempt: Attempt = shareDeadline(() => expire(attempt))
    pending.current = attempt
    setMaking(true)
    // Ready: the native share or clipboard call runs within this press.
    if (address) return void shareAt(address, attempt)
    const url = line
      ? null
      : addressOnThisSite(article.href, window.location.origin)
    if (url) return void shareAt({ url, changed: false }, attempt)
    void make().then((made) => {
      if (!inTime(attempt)) return
      // Why is said above, once the attempt has ended.
      if (made) void shareAt(made, attempt)
      else finish(attempt)
    })
  }

  const label = again
    ? SHARE_NOW
    : line && !changed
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
