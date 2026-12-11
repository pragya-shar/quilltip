'use client'

import { useEffect, useRef, useState } from 'react'
import { addressOnThisSite } from '@/lib/share/landing'
import { rescueFocus } from '@/system/focusRescue'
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

export type ShareState = 'pending' | 'shared' | 'cancelled' | 'dismissed'

export function ReceiptShare({
  article,
  line,
  peek,
}: Pick<ReceiptProps, 'article' | 'line'> & {
  peek?: { expiresAt: number; onShareState: (state: ShareState) => void }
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
  const chip = useRef<HTMLButtonElement>(null)
  const ready = useRef<string>(null)
  const pending = useRef(false)
  const mounted = useRef(false)
  const [making, setMaking] = useState(false)
  const [again, setAgain] = useState(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (!peek || !again) return
    const onTap = (event: MouseEvent) => {
      if ((event.target as Element | null)?.closest('.qt-read__peek')) return
      rescueFocus(chip.current)
      peek.onShareState('dismissed')
    }
    document.addEventListener('click', onTap, true)
    return () => document.removeEventListener('click', onTap, true)
  }, [again, peek])

  const shareAt = (url: string) => {
    pending.current = true
    return shareReceiptLink(url, {
      text: line ? shareLineText(line.text, article.writer.name) : undefined,
      onRefused: (method) => {
        if (!mounted.current) return
        setAgain(true)
        if (method === 'copy') showToast({ title: url })
      },
    }).then((result) => {
      pending.current = false
      if (!mounted.current || !peek || result === 'refused') return
      if (result === 'shared' || Date.now() >= peek.expiresAt)
        rescueFocus(chip.current)
      peek.onShareState(result)
    })
  }

  const onShare = () => {
    if (pending.current) return
    setAgain(false)
    if (!line) {
      const url = addressOnThisSite(article.href, window.location.origin)
      if (url) {
        peek?.onShareState('pending')
        void shareAt(url)
      }
      return
    }
    peek?.onShareState('pending')
    // Ready: the native share or clipboard call runs within this press.
    if (ready.current) return void shareAt(ready.current)
    pending.current = true
    setMaking(true)
    void make().then((url) => {
      if (!mounted.current) return
      if (!url) {
        pending.current = false
        setMaking(false)
        peek?.onShareState('cancelled')
        showToast({ title: SHARE_LINE_NO_LINK })
        return
      }
      ready.current = url
      setMaking(false)
      void shareAt(url)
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
          ref={chip}
          type="button"
          className="qt-read__chip qt-read__share-peek"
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
