'use client'

import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { Skeleton } from '@/system/components/Skeleton'
import { PushedHeader } from '@/shell/PushedHeader'

/**
 * The editor's screen: a top bar (the shell's Close, then the save status,
 * Read it, Publish) over the writing column. Close first stores the draft
 * (`onClose`, bounded by the shell), then goes back to where the writer
 * came from, or to the desk. While the editor's code loads, Close is a
 * plain link to the desk and the column holds its space.
 */
export function EditorFrame({
  onClose,
  status,
  actions,
  covered = false,
  children,
}: {
  onClose?: () => Promise<void>
  status?: ReactNode
  actions?: ReactNode
  /** Hides status and top-bar actions (Read it, Publish) while keeping Close
   * visible and interactive during a sign-in re-check. */
  covered?: boolean
  children?: ReactNode
}) {
  const statusRef = useRef<HTMLDivElement>(null)
  const actionsRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    for (const el of [statusRef.current, actionsRef.current]) {
      if (!el) continue
      el.inert = covered
      if (covered) el.setAttribute('inert', '')
      else el.removeAttribute('inert')
    }
  }, [covered])
  return (
    <div className="qt-write">
      <div className="qt-write__top">
        <PushedHeader
          fallbackHref="/write"
          backLabel="Close the editor"
          variant="close"
          onBack={onClose}
          actions={
            <>
              <div
                ref={statusRef}
                className="qt-write__status qt-write__top-hidden"
                data-covered={covered || undefined}
                aria-hidden={covered || undefined}
              >
                {status}
              </div>
              {actions ? (
                <div
                  ref={actionsRef}
                  className="qt-write__actions qt-write__top-hidden"
                  data-covered={covered || undefined}
                  aria-hidden={covered || undefined}
                >
                  {actions}
                </div>
              ) : null}
            </>
          }
        />
      </div>
      {children ?? (
        <div
          className="qt-write__column"
          aria-busy="true"
          aria-label="Opening the editor"
        >
          <Skeleton shape="block" height="2.75rem" width="70%" />
          <Skeleton />
          <Skeleton />
          <Skeleton width="60%" />
        </div>
      )}
    </div>
  )
}
