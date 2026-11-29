'use client'

import { useMutation } from 'convex/react'
import { useEffect, useState } from 'react'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { sharePath } from '@/lib/share/landing'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { Button } from '@/system/components/Button'
import { CopyLinkChoice } from '@/system/components/CopyLinkChoice'
import { Prose } from '@/system/components/Prose'
import { Text } from '@/system/components/Text'
import { ShareIcon } from '@/system/icons'
import {
  SHARE_CODE_WAIT_MS,
  SHARE_LINE_NOTE,
  shareLineText,
  type ShareLineProps,
} from '../shareLine'

/** This site's address for a path. */
function absolute(path: string): string {
  return new URL(path, window.location.origin).href
}

/** Whether this browser can open the system share sheet. */
function canShare(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function'
}

/**
 * A line's own address. The code is asked for as the sheet opens, so it is
 * ready before the reader presses: `navigator.share` must run inside the
 * press itself (WebKit drops the user activation across an awaited call).
 * Null while it is made. A failure (offline, an article too long to share,
 * a rate limit) or a wait past `SHARE_CODE_WAIT_MS` gives the article's own
 * link with the line's anchor; nothing is shown about it, and nothing is
 * counted.
 */
function useLineAddress(props: ShareLineProps): string | null {
  const create = useMutation(api.shares.create)
  const line = props.kind === 'line' ? props : null
  const [address, setAddress] = useState<string | null>(() =>
    line ? null : absolute(props.kind === 'line' ? '' : props.href)
  )
  useEffect(() => {
    if (!line) return
    let settled = false
    const settle = (path: string) => {
      if (settled) return
      settled = true
      setAddress(absolute(path))
    }
    const timer = setTimeout(() => settle(line.fallbackHref), SHARE_CODE_WAIT_MS)
    create({
      articleId: line.articleId as Id<'articles'>,
      passage: {
        startOffset: line.passage.startOffset,
        endOffset: line.passage.endOffset,
      },
    }).then(
      ({ code }) => settle(sharePath(code)),
      () => settle(line.fallbackHref)
    )
    return () => {
      settled = true
      clearTimeout(timer)
    }
    // One code per opening of the sheet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return address
}

/**
 * Share: a line, an article or a writer's page. A line shows as itself
 * with its writer and article, then Share (the system sheet, where the
 * browser has one) and Copy link. No image, no supporter number, nothing
 * about who shares. A lazily loaded sheet body (`SHARE_SHEET`).
 */
export default function ShareLine({ props }: SheetBodyProps<ShareLineProps>) {
  const address = useLineAddress(props)
  const [share] = useState(canShare)

  const onShare = () => {
    if (address === null) return
    const data: ShareData =
      props.kind === 'line'
        ? { url: address, text: shareLineText(props.passage.text, props.writerName) }
        : { url: address }
    // Called in the press, never after an await. A cancel or a refusal
    // changes nothing here; Copy link stays.
    navigator.share(data).catch(() => {})
  }

  return (
    <div className="qt-share">
      {props.kind === 'line' ? (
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
      ) : null}
      {props.kind === 'line' ? (
        <Text as="p" size="ui-s" tone="ink-2">
          {SHARE_LINE_NOTE}
        </Text>
      ) : null}
      <div className="qt-share__actions" data-count={share ? 2 : 1}>
        {share ? (
          <Button
            variant="primary"
            block
            icon={ShareIcon}
            loading={address === null}
            onClick={onShare}
          >
            Share
          </Button>
        ) : null}
        <CopyLinkChoice href={address} primary={!share} confirm="label">
          Copy link
        </CopyLinkChoice>
      </div>
    </div>
  )
}
