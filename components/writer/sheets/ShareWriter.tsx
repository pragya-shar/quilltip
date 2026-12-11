'use client'

import './shareWriter.css'
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@/system/components/Button'
import { QrCode } from '@/system/components/QrCode'
import { shareAddress, shareDeadline } from '@/system/shareAttempt'
import { showToast } from '@/system/toast'
import type { SheetBodyProps } from '@/shell/sheets'
import type { WriterShareProps } from '../shareSheet'
import { useScreenWakeLock } from './useScreenWakeLock'

type Attempt = ReturnType<typeof shareDeadline>

export default function ShareWriter({
  props: { name, href },
  close,
  open = true,
  footer,
}: SheetBodyProps<WriterShareProps>) {
  const { host, pathname, origin } = new URL(href, window.location.origin)
  const url = `${origin}${pathname}`
  const action = useRef<HTMLButtonElement>(null)
  const pending = useRef<Attempt | null>(null)
  const [sharing, setSharing] = useState(false)
  const nativeShare = typeof navigator.share === 'function'
  useScreenWakeLock(open)

  useLayoutEffect(() => {
    // A slow body can arrive after the sheet focused its title.
    const focused = document.activeElement
    const dialog = action.current?.closest('dialog[open]')
    if (open && dialog?.querySelector('[data-modal-title]') === focused)
      action.current?.focus({ preventScroll: true })
  }, [open, footer])

  useLayoutEffect(
    () => () => {
      pending.current?.end()
      pending.current = null
    },
    [open]
  )

  const share = async () => {
    if (!open || pending.current?.current()) return
    setSharing(true)
    const attempt = shareDeadline(() => {
      pending.current = null
      setSharing(false)
      showToast({ title: 'Sharing could not be confirmed' })
    })
    pending.current = attempt
    const result = await shareAddress(url, {
      title: name,
      deadline: attempt,
      copyOnRefusal: true,
      canUseSelection: attempt.current,
    })
    if (!attempt.current()) return
    attempt.end()
    pending.current = null
    setSharing(false)

    if (result === 'shared' || result === 'copied') close()
    if (result === 'copied') showToast({ title: 'Link copied', tone: 'done' })
    if (result === 'refused') showToast({ title: url })
  }

  return (
    <div className="qt-writer-share">
      <QrCode value={url} label={`QR code for ${name}'s page`} mark />
      <p
        className="qt-modal__title qt-writer-share__name"
        dir="auto"
        aria-hidden="true"
      >
        {name}
      </p>
      <p className="qt-writer-share__address" dir="ltr">
        {host}
        {pathname}
      </p>
      {footer &&
        createPortal(
          <Button
            ref={(button) => {
              action.current = button
            }}
            data-autofocus=""
            variant="primary"
            block
            loading={sharing}
            onClick={() => void share()}
          >
            {nativeShare ? 'Share link' : 'Copy link'}
          </Button>,
          footer
        )}
    </div>
  )
}
