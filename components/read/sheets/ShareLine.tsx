'use client'
import './share.css'

import { useMutation } from 'convex/react'
import { useEffect, useState } from 'react'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { addressOnThisSite, isShareCode, sharePath } from '@/lib/share/landing'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { Button } from '@/system/components/Button'
import { CopyLinkChoice } from '@/system/components/CopyLinkChoice'
import { Prose } from '@/system/components/Prose'
import { Text } from '@/system/components/Text'
import { useLateFlag } from '@/system/components/useLateFlag'
import { ShareIcon } from '@/system/icons'
import {
  SHARE_CODE_WAIT_MS,
  SHARE_LINE_NOTE,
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
 * A line's own address. The code is asked for as the sheet opens, so it is
 * ready before the reader presses: `navigator.share` and the clipboard must
 * run inside the press itself (WebKit drops the user activation across an
 * awaited call). Null while it is made. A failure (offline, an article too
 * long to share, a rate limit) or a wait past `SHARE_CODE_WAIT_MS` gives the
 * article's own link with the line's anchor; nothing is shown about it, and
 * nothing is counted.
 */
function useLineAddress(props: ShareLineProps): string | null {
  const create = useMutation(api.shares.create)
  const [address, setAddress] = useState<string | null>(null)
  useEffect(() => {
    let settled = false
    // Only an address on this site is ever shared or copied; a path that
    // would leave it is refused, and the sheet keeps waiting.
    const settle = (path: string) => {
      const address = addressOnThisSite(path, window.location.origin)
      if (settled || !address) return
      settled = true
      setAddress(address)
    }
    const timer = setTimeout(
      () => settle(props.fallbackHref),
      SHARE_CODE_WAIT_MS
    )
    create({
      articleId: props.articleId as Id<'articles'>,
      passage: {
        startOffset: props.passage.startOffset,
        endOffset: props.passage.endOffset,
      },
    }).then(
      ({ code }) =>
        settle(isShareCode(code) ? sharePath(code) : props.fallbackHref),
      () => settle(props.fallbackHref)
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
 * Share this line: the line as itself with its writer and article, one
 * sentence, then Share (the system sheet, where the browser has one) and
 * Copy link. Both ignore presses until the address is made and show a
 * spinner only after 300 ms. No image, no supporter number, nothing about
 * who shares. A lazily loaded sheet body (`SHARE_SHEET`).
 */
export default function ShareLine({ props }: SheetBodyProps<ShareLineProps>) {
  const address = useLineAddress(props)
  const waitShown = useLateFlag(address === null)
  const [share] = useState(canShare)

  const onShare = () => {
    if (address === null) return
    // Called in the press, never after an await. A cancel or a refusal
    // changes nothing here; Copy link stays.
    navigator
      .share({
        url: address,
        text: shareLineText(props.passage.text, props.writerName),
      })
      .catch(() => {})
  }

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
        {SHARE_LINE_NOTE}
      </Text>
      <div className="qt-share__actions" data-count={share ? 2 : 1}>
        {share ? (
          <Button
            variant="primary"
            block
            icon={ShareIcon}
            unavailable={address === null}
            loading={waitShown}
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
