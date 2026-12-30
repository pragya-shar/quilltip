import type { ReactNode } from 'react'
import { Held } from './Held'

/**
 * Ruled rows, label left and figure right in tabular figures, for what a
 * request will do: From, Network fee, Your balance after.
 */
export function Rows({
  rows,
}: {
  rows: {
    label: string
    value: ReactNode
    spoken?: string
    show?: boolean
    /** The longest usual value of a figure that is still being read: the row
     * keeps that room, so nothing below it moves as the figure comes. */
    room?: string
  }[]
}) {
  return (
    <dl className="qt-add__facts">
      {rows
        .filter((row) => row.show !== false)
        .map((row) => (
          <div key={row.label} className="qt-add__fact">
            <dt>{row.label}</dt>
            <dd aria-label={row.spoken}>
              {row.room === undefined ? (
                row.value
              ) : (
                <Held as="span" room={row.room}>
                  {row.value}
                </Held>
              )}
            </dd>
          </div>
        ))}
    </dl>
  )
}
