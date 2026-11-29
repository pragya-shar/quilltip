'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { copyText } from '../clipboard'
import { showToast } from '../toast'
import { Button } from './Button'
import { TextField } from './TextField'

export const COPY_LINK_TOAST = {
  title: 'Link copied',
  description: 'It opens on this line.',
} as const

export const COPY_BY_HAND_LABEL = 'Copy this link'

type CopyLinkChoiceProps = {
  /** The absolute address to copy. */
  href: string
  primary?: boolean
  /** The toast after a copy. Defaults to `COPY_LINK_TOAST`. */
  toast?: { title?: string; description?: string }
  /** Told whether the copy worked. */
  onCopied?: (copied: boolean) => void
  children: ReactNode
}

/**
 * A choice that copies a link. After a copy, a toast says so. When the
 * browser refuses the copy, the link shows in a read-only field, focused and
 * selected, for a copy by hand; there is no toast then.
 */
export function CopyLinkChoice({
  href,
  primary,
  toast,
  onCopied,
  children,
}: CopyLinkChoiceProps) {
  const [byHand, setByHand] = useState(false)
  const [busy, setBusy] = useState(false)
  const field = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!byHand) return
    const input = field.current
    if (!input) return
    // The sheet brings a focused field into view (modalViewport.ts).
    input.focus({ preventScroll: true })
    input.select()
  }, [byHand])

  const copy = async () => {
    if (busy) return
    setBusy(true)
    const copied = await copyText(href)
    setBusy(false)
    if (copied) {
      setByHand(false)
      showToast({
        tone: 'done',
        title: toast?.title ?? COPY_LINK_TOAST.title,
        description: toast?.description ?? COPY_LINK_TOAST.description,
      })
    } else {
      setByHand(true)
    }
    onCopied?.(copied)
  }

  return (
    <div className="qt-choice">
      <Button
        variant={primary ? 'primary' : 'secondary'}
        block
        loading={busy}
        onClick={() => void copy()}
      >
        {children}
      </Button>
      {byHand ? (
        <TextField
          ref={field}
          className="qt-choice__by-hand"
          label={COPY_BY_HAND_LABEL}
          value={href}
          readOnly
          onFocus={(event) => event.currentTarget.select()}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
        />
      ) : null}
    </div>
  )
}
