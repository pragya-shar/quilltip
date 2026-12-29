'use client'
import './share.css'

import { useState } from 'react'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { Button } from '@/system/components/Button'
import { CopyLinkChoice } from '@/system/components/CopyLinkChoice'
import { Prose } from '@/system/components/Prose'
import { Text } from '@/system/components/Text'
import { ShareIcon } from '@/system/icons'
import {
  SHARE_LINE_AGAIN,
  SHARE_LINE_CHANGED,
  SHARE_LINE_NOTE,
  SHARE_LINE_NO_LINK,
  shareLineText,
  type ShareLineProps,
} from '../shareLine'
import { useLineAddress, type LineAddress } from '../useLineAddress'

/** Whether this browser can open the system share sheet. */
function canShare(): boolean {
  return (
    typeof navigator !== 'undefined' && typeof navigator.share === 'function'
  )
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

  const shareAt = ({ url, changed }: LineAddress, afterWait: boolean) =>
    navigator
      .share(
        // Not the old words, once the article is known to have others there.
        changed
          ? { url }
          : {
              url,
              text: shareLineText(
                props.passage.text,
                props.writerName,
                props.credit
              ),
            }
      )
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
    void make().then((made) => {
      setMaking(false)
      if (made !== null) void shareAt(made, true)
    })
  }
  // That the link is another one comes before that it is ready.
  const said = failed
    ? SHARE_LINE_NO_LINK
    : address?.changed
      ? SHARE_LINE_CHANGED
      : again
        ? SHARE_LINE_AGAIN
        : ''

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
      {said ? null : (
        <Text as="p" size="ui-s" tone="ink-2">
          {SHARE_LINE_NOTE}
        </Text>
      )}
      <div className="qt-share__foot">
        {/* What went wrong stays with the buttons it is about. */}
        {said ? (
          <Text as="p" size="ui-s" tone="ink-2">
            {said}
          </Text>
        ) : null}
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
            href={address?.url ?? null}
            make={failed ? undefined : async () => (await make())?.url ?? null}
            unavailable={failed ? SHARE_LINE_NO_LINK : undefined}
            primary={!share}
            confirm="label"
          >
            Copy link
          </CopyLinkChoice>
        </div>
      </div>
    </div>
  )
}
