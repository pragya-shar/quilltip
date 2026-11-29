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
  // The sheet can close while the browser copies: after that, nothing here
  // changes. A copy that worked still says so, since the toast outlives the
  // sheet. A second press during a copy is ignored before any re-render.
  const mounted = useRef(false)
  const copying = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (!byHand) return
    const input = field.current
    if (!input) return
    // The sheet brings a focused field into view (modalViewport.ts).
    input.focus({ preventScroll: true })
    input.select()
  }, [byHand])

  const copy = async () => {
    if (copying.current) return
    copying.current = true
    setBusy(true)
    const copied = await copyText(href)
    copying.current = false
    const here = mounted.current
    if (here) setBusy(false)
    if (copied) {
      if (here) setByHand(false)
      showToast({
        tone: 'done',
        title: toast?.title ?? COPY_LINK_TOAST.title,
        description: toast?.description ?? COPY_LINK_TOAST.description,
      })
    } else if (here) {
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
