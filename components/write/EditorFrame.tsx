import type { ReactNode } from 'react'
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
  children,
}: {
  onClose?: () => Promise<void>
  status?: ReactNode
  actions?: ReactNode
  children?: ReactNode
}) {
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
              <div className="qt-write__status">{status}</div>
              {actions ? (
                <div className="qt-write__actions">{actions}</div>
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
