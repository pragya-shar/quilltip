'use client'

import type { Id } from '@/convex/_generated/dataModel'
import { EditProfile } from './EditProfile'
import { WriterFollow } from './WriterFollow'

/** What `WriterAction` loads. Each draws itself only for its own reader. */
export function WriterActionButtons({
  writerId,
  name,
}: {
  writerId: Id<'users'>
  name: string
}) {
  return (
    <>
      <EditProfile userId={writerId} />
      <WriterFollow writerId={writerId} name={name} />
    </>
  )
}
