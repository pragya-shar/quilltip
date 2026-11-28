import type { ReactNode } from 'react'
import { Skeleton } from '@/system/components/Skeleton'

/**
 * The editor's screen: a top bar (Close, the save status, Read it,
 * Publish) over the writing column. While the editor's code loads, Close
 * is a plain link to the desk and the column holds its space.
 */
export function EditorFrame({
  close,
  status,
  actions,
  children,
}: {
  close: ReactNode
  status?: ReactNode
  actions?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="qt-write">
      <header className="qt-write__top">
        {close}
        <div className="qt-write__status">{status}</div>
        {actions ? <div className="qt-write__actions">{actions}</div> : null}
      </header>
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
