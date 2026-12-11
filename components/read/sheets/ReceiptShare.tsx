'use client'

import { useEffect, useRef, useState } from 'react'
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

export function ReceiptShare({
  article,
  line,
}: Pick<ReceiptProps, 'article' | 'line'>) {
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

  const shareAt = (url: string) => {
    pending.current = true
    return shareReceiptLink(url, {
      text: line ? shareLineText(line.text, article.writer.name) : undefined,
      onRefused: (method) => {
        if (!mounted.current) return
        setAgain(true)
        if (method === 'copy') showToast({ title: url })
      },
    }).finally(() => {
      pending.current = false
    })
  }

  const onShare = () => {
    if (pending.current) return
    setAgain(false)
    if (!line) {
      const url = addressOnThisSite(article.href, window.location.origin)
      if (url) void shareAt(url)
      return
    }
    // Ready: the native share or clipboard call runs within this press.
    if (ready.current) return void shareAt(ready.current)
    pending.current = true
    setMaking(true)
    void make().then((url) => {
      if (!mounted.current) return
      if (!url) {
        pending.current = false
        setMaking(false)
        showToast({ title: SHARE_LINE_NO_LINK })
        return
      }
      ready.current = url
      setMaking(false)
      void shareAt(url)
    })
  }

  const initialLabel = line ? SHARE_LINE_TITLE : SHARE_ARTICLE_TITLE
  return (
    <>
      <Button variant="secondary" block loading={making} onClick={onShare}>
        {again ? SHARE_NOW : initialLabel}
      </Button>
      <span className="qt-visually-hidden" role="status">
        {again ? SHARE_NOW : ''}
      </span>
    </>
  )
}
