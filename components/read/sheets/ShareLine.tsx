'use client'
import './share.css'

import { useMutation } from 'convex/react'
import { useEffect, useRef, useState } from 'react'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { addressOnThisSite, isShareCode, sharePath } from '@/lib/share/landing'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { Button } from '@/system/components/Button'
import { CopyLinkChoice } from '@/system/components/CopyLinkChoice'
import { Prose } from '@/system/components/Prose'
import { Text } from '@/system/components/Text'
import { ShareIcon } from '@/system/icons'
import {
  SHARE_CODE_WAIT_MS,
  SHARE_LINE_AGAIN,
  SHARE_LINE_NOTE,
  SHARE_LINE_NO_LINK,
  shareLineText,
  type ShareLineProps,
} from '../shareLine'

/** Whether this browser can open the system share sheet. */
function canShare(): boolean {
  return (
    typeof navigator !== 'undefined' && typeof navigator.share === 'function'
  )
}

/**
 * A line's own address, made on the reader's first Share or Copy link
 * press (opening the sheet makes no share row), once per opening. A failure
 * (offline, an article too long to share, a rate limit) or a wait past
 * `SHARE_CODE_WAIT_MS` gives the article's own link with the line's anchor;
 * nothing is said about it, and nothing is counted. Only an address on this
 * site is ever shared or copied: when the fallback would leave it too, the
 * answer is null and the sheet says so.
 */
function useLineAddress(props: ShareLineProps) {
  const create = useMutation(api.shares.create)
  const [address, setAddress] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const made = useRef<Promise<string | null> | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const make = () => {
    made.current ??= new Promise<string>((resolve) => {
      // The first answer wins: the code, or the fallback after the wait.
      const timer = setTimeout(
        () => resolve(props.fallbackHref),
        SHARE_CODE_WAIT_MS
      )
      const answer = (path: string) => {
        clearTimeout(timer)
        resolve(path)
      }
      create({
        articleId: props.articleId as Id<'articles'>,
        passage: {
          startOffset: props.passage.startOffset,
          endOffset: props.passage.endOffset,
        },
      }).then(
        ({ code }) =>
          answer(isShareCode(code) ? sharePath(code) : props.fallbackHref),
        () => answer(props.fallbackHref)
      )
    }).then((path) => {
      const origin = window.location.origin
      const answer =
        addressOnThisSite(path, origin) ??
        addressOnThisSite(props.fallbackHref, origin)
      if (mounted.current) {
        if (answer) setAddress(answer)
        else setFailed(true)
      }
      return answer
    })
    return made.current
  }
  return { address, failed, make }
}

/**
 * Share this line: the line as itself with its writer and article, one
 * sentence, then Share (the system sheet, where the browser has one) and
 * Copy link. The first press makes the line's address; a browser that
 * drops the press's permission while it is made (WebKit, after a slow
 * answer) shares on the next press, with the address ready. No image, no
 * supporter number, nothing about who shares. A lazily loaded sheet body
 * (`SHARE_SHEET`).
 */
export default function ShareLine({ props }: SheetBodyProps<ShareLineProps>) {
  const { address, failed, make } = useLineAddress(props)
  const [share] = useState(canShare)
  const [making, setMaking] = useState(false)
  // The browser refused a share that came after the wait for the address
  // (the press's permission ended): the address is ready now, and one more
  // press shares at once.
  const [again, setAgain] = useState(false)

  const shareAt = (url: string, afterWait: boolean) =>
    navigator
      .share({ url, text: shareLineText(props.passage.text, props.writerName) })
      .catch((error: unknown) => {
        // The reader's own cancel says nothing. Copy link stays either way.
        if (afterWait && (error as Error)?.name !== 'AbortError') setAgain(true)
      })

  const onShare = () => {
    setAgain(false)
    // Ready: called in the press, never after an await.
    if (address !== null) return void shareAt(address, false)
    if (making || failed) return
    setMaking(true)
    void make().then((url) => {
      setMaking(false)
      if (url !== null) void shareAt(url, true)
    })
  }
  const said = failed ? SHARE_LINE_NO_LINK : again ? SHARE_LINE_AGAIN : ''

  return (
    <div className="qt-share">
      <figure className="qt-share__line">
        <Prose variant="line">
          <blockquote>
            <p>“{props.passage.text}”</p>
          </blockquote>
        </Prose>
        <figcaption>
          <Text size="ui-s" tone="ink-3">
            {props.writerName} · {props.articleTitle}
          </Text>
        </figcaption>
      </figure>
      <Text as="p" size="ui-s" tone="ink-2">
        {said || SHARE_LINE_NOTE}
      </Text>
      {/* Present from the start, so the words are heard when they come. */}
      <span className="qt-visually-hidden" role="status">
        {said}
      </span>
      <div className="qt-share__actions" data-count={share ? 2 : 1}>
        {share ? (
          <Button
            variant="primary"
            block
            icon={ShareIcon}
            unavailable={failed ? SHARE_LINE_NO_LINK : false}
            loading={making}
            onClick={onShare}
          >
            Share
          </Button>
        ) : null}
        <CopyLinkChoice
          href={address}
          make={failed ? undefined : make}
          unavailable={failed ? SHARE_LINE_NO_LINK : undefined}
          primary={!share}
          confirm="label"
        >
          Copy link
        </CopyLinkChoice>
      </div>
    </div>
  )
}
