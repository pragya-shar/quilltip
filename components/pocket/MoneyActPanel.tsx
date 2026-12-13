'use client'

import { useEffect, useRef, type ReactNode } from 'react'
import { Button } from '@/system/components/Button'
import { Spinner } from '@/system/components/Spinner'
import { focusDestination } from '@/system/inputModality'

/** The action and the status it gives way to share one focus stop. */
export function MoneyActPanel({
  action,
  message,
  announcement,
  busy,
  failed,
  onAction,
  children,
}: {
  action: string | null
  message: string
  announcement?: string
  busy: boolean
  failed: boolean
  onAction: () => void
  children?: ReactNode
}) {
  const replacement = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const target = button.current ?? replacement.current
    if (document.activeElement?.closest('dialog button, dialog a')) return
    focusDestination(target)
  }, [action])

  return (
    <div className="qt-pocket__act" data-phase={failed ? 'failed' : undefined}>
      {children}
      <div
        ref={replacement}
        role={action ? undefined : 'group'}
        tabIndex={action ? undefined : -1}
        aria-label={action ? undefined : 'Withdrawal status'}
        data-autofocus={action ? undefined : ''}
      >
        <p
          role="status"
          aria-label="Withdrawal update"
          aria-live="polite"
          aria-atomic="true"
          className={children ? 'qt-visually-hidden' : 'qt-pocket__act-message'}
        >
          {busy ? <Spinner /> : null}
          <span aria-hidden={announcement ? true : undefined}>{message}</span>
          {announcement ? (
            <span className="qt-visually-hidden">{announcement}</span>
          ) : null}
        </p>
      </div>
      {action ? (
        <Button
          ref={(node) => {
            button.current = node
          }}
          data-autofocus=""
          variant="primary"
          size="l"
          block
          onClick={onAction}
        >
          {action}
        </Button>
      ) : null}
    </div>
  )
}
