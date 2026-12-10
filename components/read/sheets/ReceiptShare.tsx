'use client'

import { useEffect, useRef, useState } from 'react'
import { addressOnThisSite, isShareCode } from '@/lib/share/landing'
import { Button } from '@/system/components/Button'
import { shareLink } from '@/system/shareLink'
import { showToast } from '@/system/toast'
import type { ReceiptProps } from '../receipt'
import {
  LINK_COPIED,
  SHARE_ARTICLE_TITLE,
  SHARE_LINE_NO_LINK,
  SHARE_LINE_READY,
  SHARE_LINE_TITLE,
  shareLineText,
} from '../shareLine'
import { useLineAddress } from '../useLineAddress'

const CARD_WAIT_MS = 650

async function portraitFile(url: string): Promise<File | undefined> {
  if (!navigator.share || !navigator.canShare) return
  const path = new URL(url).pathname
  if (!path.startsWith('/p/') || !isShareCode(path.slice(3))) return
  try {
    const response = await fetch(`${path}/card`, {
      signal: AbortSignal.timeout(CARD_WAIT_MS),
    })
    if (!response.ok || response.headers.get('Content-Type') !== 'image/png')
      return
    return new File([await response.blob()], 'quilltip-line.png', {
      type: 'image/png',
    })
  } catch {
    // A slow or unavailable image still leaves a shareable link.
  }
}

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
  const ready = useRef<{ url: string; file?: File }>(null)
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

  const shareAt = (data: { url: string; file?: File }, afterWait: boolean) => {
    const refused = () => {
      if (!mounted.current) return
      if (afterWait) setAgain(true)
      else showToast({ title: data.url })
    }
    return shareLink(data.url, {
      text: line ? shareLineText(line.text, article.writer.name) : undefined,
      file: data.file,
      copiedTitle: LINK_COPIED,
      onShareRefused: refused,
      onCopyRefused: refused,
    }).finally(() => {
      pending.current = false
    })
  }

  const onShare = () => {
    if (pending.current) return
    setAgain(false)
    if (!line) {
      const url = addressOnThisSite(article.href, window.location.origin)
      if (url) {
        pending.current = true
        void shareAt({ url }, false)
      }
      return
    }
    pending.current = true
    // Ready: the native share or clipboard call runs within this press.
    if (ready.current) return void shareAt(ready.current, false)
    setMaking(true)
    void make().then(async (url) => {
      if (!mounted.current) return
      if (!url) {
        pending.current = false
        setMaking(false)
        showToast({ title: SHARE_LINE_NO_LINK })
        return
      }
      const file = await portraitFile(url)
      if (!mounted.current) return
      ready.current = { url, file }
      setMaking(false)
      void shareAt(ready.current, true)
    })
  }

  const lineLabel = again ? SHARE_LINE_READY : SHARE_LINE_TITLE
  return (
    <Button variant="secondary" block loading={making} onClick={onShare}>
      {line ? lineLabel : SHARE_ARTICLE_TITLE}
    </Button>
  )
}
