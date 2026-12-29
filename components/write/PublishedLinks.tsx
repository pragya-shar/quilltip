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
  contentVersion,
  title,
  url,
  passage,
  compact = false,
}: {
  /** On the article itself, the author only needs the sentence link. */
  compact?: boolean
  articleId: string
  /** Only a fresh publication with a known edition can offer a line. */
  contentVersion?: number
  title: string
  url: string
  passage?: PublishedSentence | null
}) {
  const convex = useConvex()
  const [native] = useState(() => canShareSheet())
  const [ready, setReady] = useState<string | null>(null)
  const [message, setMessage] = useState('')
  // A failed clipboard write can leave a copy-by-hand field. Remove
  // that address too as soon as its sentence is no longer verified.
  const [copyVersion, resetCopy] = useState(0)
  const copied = useRef(false)
  const stopWatching = useRef<(() => void) | null>(null)
  const pending = useRef<Promise<string | null> | null>(null)
  const [sharing, setSharing] = useState(false)
  const [making, setMaking] = useState(false)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
      stopWatching.current?.()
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
    if (!passage || contentVersion === undefined || !active())
      return Promise.resolve(null)
    setMessage('')
    copied.current = false
    setMaking(true)
    const { startOffset, endOffset, text } = passage
    let expired = false
    const address = async () => {
      if (!convex.connectionState().isWebSocketConnected) return null
      const input = {
        articleId: articleId as Id<'articles'>,
        passage: { startOffset, endOffset },
        text,
        repeated: passage.repeated === true,
        contentVersion,
      }
      const { code } = await convex.mutation(api.shares.create, input)
      if (!active() || expired || !isShareCode(code)) return null
      const href = new URL(sharePath(code), window.location.origin).href
      // Keep the result live so a second gesture can share synchronously
      // on Safari. Stop offering a hand copy or retry after an edit.
      const watch = convex.watchQuery(api.shares.resolve, { code })
      return new Promise<string | null>((answer) => {
        let offered = false
        const stop = () => {
          if (stopWatching.current !== stop) return
          stopWatching.current = null
          unwatch()
          disconnect()
          answer(null)
          if (offered && live.current) {
            setReady(null)
            resetCopy((v) => v + 1)
            // A connection change after a confirmed copy says nothing
            // about the validity of the link already on the clipboard.
            setMessage(
              copied.current && !convex.connectionState().isWebSocketConnected
                ? ''
                : 'Check this line again before sharing.'
            )
          }
        }
        const check = () => {
          if (
            !live.current ||
            expired ||
            !convex.connectionState().isWebSocketConnected
          )
            return stop()
          try {
            const resolved = watch.localQueryResult()
            if (resolved === undefined && !offered) return
            const line = resolved?.passage
            if (
              (resolved?.status !== 'exact' && resolved?.status !== 'moved') ||
              resolved.article.id !== articleId ||
              resolved.article.contentVersion !== contentVersion ||
              !line ||
              line.startOffset !== startOffset ||
              line.endOffset !== endOffset ||
              normalizePassageText(line.text) !== normalizePassageText(text)
            )
              return stop()
            offered = true
            answer(href)
          } catch {
            stop()
          }
        }
        const unwatch = watch.onUpdate(check)
        const disconnect = convex.subscribeToConnectionState(() => {
          if (!convex.connectionState().isWebSocketConnected) stop()
        })
        stopWatching.current = stop
        check()
      })
    }
    let timer: ReturnType<typeof setTimeout>
    const limit = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        expired = true
        stopWatching.current?.()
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
        if (!active()) {
          stopWatching.current?.()
          return null
        }
        if (href && !stopWatching.current) return null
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
    copied.current = false
    setSharing(true)
    setMessage('')
    const href = ready ?? (await make())
    if (href && active()) {
      const watching = stopWatching.current
      const result = await shareArticle(href, {
        title,
        line: passage.text,
      }).catch(() => 'failed')
      if (
        active() &&
        watching &&
        watching === stopWatching.current &&
        result === 'failed'
      )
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
          linkRevision={copyVersion}
          onCopied={(ok) => {
            copied.current = ok
          }}
          unavailable={sharing ? 'Sharing the line' : undefined}
          href={ready}
          make={make}
          primary={compact || !native}
          confirm="label"
          copiedLabel="Line link copied"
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
          confirm="label"
          copiedLabel="Article link copied"
        >
          Copy article link
        </CopyLinkChoice>
      )}
    </div>
  )
}
