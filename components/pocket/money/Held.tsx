import type { ReactNode } from 'react'

/**
 * Words that change while the sheet is read, in the room their longest form
 * (`room`) takes: a change moves nothing below them, so no button leaves
 * the finger on its way to it. `room` is drawn by the style sheet alone,
 * unseen and unread.
 */
export function Held({
  as: Tag = 'p',
  className = '',
  room,
  role,
  children,
}: {
  as?: 'p' | 'span'
  className?: string
  room: string
  role?: 'status'
  children: ReactNode
}) {
  return (
    <Tag
      className={`${className} qt-add__held`.trim()}
      data-room={room}
      role={role}
    >
      <span>{children}</span>
    </Tag>
  )
}
