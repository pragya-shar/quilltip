'use client'

import { useEffect, useRef, useState } from 'react'
import { useConvex } from 'convex/react'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { normalizePassageText } from '@/lib/passages/sentences'
import { isShareCode, sharePath } from '@/lib/share/landing'
import type { PublishedSentence } from '@/lib/drafts/shareLine'
import { canShareSheet, shareArticle } from '@/lib/drafts/shareArticle'
import { Button } from '@/system/components/Button'
import { CopyLinkChoice } from '@/system/components/CopyLinkChoice'
import { ShareIcon } from '@/system/icons'
import { sheetStack } from '@/shell/sheetStack'

/** Only make a sentence address on request. The writer has already
 * published. A failed share must never prompt a second publication, or
 * silently copy the whole article instead of the sentence. */
export function PublishedLinks({
  articleId,
  title,
  url,
  passage,
  compact = false,
}: {
  /** On the article itself, the author only needs the sentence link. */
  compact?: boolean
  articleId: string
  title: string
  url: string
  passage?: PublishedSentence | null
}) {
  const convex = useConvex()
  const [native] = useState(() => canShareSheet())
  const [ready, setReady] = useState<string | null>(null)
  const [message, setMessage] = useState('')
  const pending = useRef<Promise<string | null> | null>(null)
  const [sharing, setSharing] = useState(false)
  const [making, setMaking] = useState(false)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])

  // A dismissed sheet can stay mounted until its exit animation ends.
  const active = () => {
    if (!live.current || document.visibilityState === 'hidden') return false
    const top = sheetStack
      .get()
      .filter((entry) => entry.open)
      .at(-1)
    return compact ? !top : top?.id === 'write-publish'
  }

  const make = (): Promise<string | null> => {
    if (pending.current) return pending.current
    if (!passage || !active()) return Promise.resolve(null)
    setMessage('')
    setMaking(true)
    const { startOffset, endOffset, text } = passage
    let expired = false
    const address = async () => {
      const { code } = await convex.mutation(api.shares.create, {
        articleId: articleId as Id<'articles'>,
        passage: { startOffset, endOffset },
      })
      if (!active() || expired || !isShareCode(code)) return null
      const resolved = await convex.query(api.shares.resolve, { code })
      const line = resolved?.passage
      if (
        resolved?.status !== 'exact' ||
        resolved.article.id !== articleId ||
        !line ||
        line.startOffset !== startOffset ||
        line.endOffset !== endOffset ||
        normalizePassageText(line.text) !== normalizePassageText(text)
      )
        return null
      return new URL(sharePath(code), window.location.origin).href
    }
    let timer: ReturnType<typeof setTimeout>
    const limit = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        expired = true
        resolve(null)
      }, 5000)
    })
    pending.current = Promise.race([address(), limit])
      .catch(() => null)
      .then((href) => {
        clearTimeout(timer)
        pending.current = null
        if (!live.current) return null
        setMaking(false)
        if (!active()) return null
        if (href) setReady(href)
        else
          setMessage(
            compact
              ? 'We couldn’t link to this line. Try again.'
              : 'We couldn’t link to this line. Try again or copy the article link.'
          )
        return href
      })
    return pending.current
  }

  const share = async () => {
    if (sharing || pending.current || !passage) return
    setSharing(true)
    setMessage('')
    const href = ready ?? (await make())
    if (href && active()) {
      const result = await shareArticle(href, {
        title,
        line: passage.text,
      }).catch(() => 'failed')
      if (live.current && result === 'failed')
        setMessage('Your line link is ready. Share again or copy it.')
    }
    if (live.current) setSharing(false)
  }

  return (
    <div className="qt-write-publish__actions">
      {passage && native && !compact ? (
        <Button
          variant="primary"
          size="l"
          block
          icon={ShareIcon}
          unavailable={making}
          loading={sharing}
          onClick={() => void share()}
        >
          Share the line
        </Button>
      ) : null}
      {passage ? (
        <CopyLinkChoice
          unavailable={sharing ? 'Sharing the line' : undefined}
          href={ready}
          make={make}
          primary={compact || !native}
          toast={{ title: 'Line link copied.' }}
        >
          Copy line link
        </CopyLinkChoice>
      ) : null}
      {message ? (
        <p className="qt-write-publish__note" role="status">
          {message}
        </p>
      ) : null}
      {compact ? null : (
        <CopyLinkChoice
          unavailable={
            sharing || making ? 'Preparing the line link' : undefined
          }
          href={url}
          primary={!passage}
          toast={{
            title: 'Article link copied.',
            description: 'It opens at the beginning.',
          }}
        >
          Copy article link
        </CopyLinkChoice>
      )}
    </div>
  )
}
