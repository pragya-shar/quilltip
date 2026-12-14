'use client'

import { useState } from 'react'
import type { Id } from '@/convex/_generated/dataModel'
import { useAccount } from '@/lib/auth/account'
import { FollowControl } from './FollowControl'

type Props = {
  writerId: Id<'users'>
  /** How a tip's words name the writer ("Tomás", "the writer"). */
  writer: string
}

/**
 * "Follow Tomás", before the receipt's link to the writer: a tap makes it
 * "Following", a second stops. A plus or a tick leads the words, each in the
 * same place, so a tap moves nothing. It shows at once and goes back, with a
 * toast that says so, only when the server refuses (`useSharedWrite`). Not
 * offered signed out or on the reader's own article. Once its place is laid
 * out the place stays until the receipt closes, so the link beside it never
 * moves: while the answer is not known, after a failed read and after a
 * sign-out the control in it is hidden. Only the reader sees whom they
 * follow.
 */
export function FollowWriter({ writerId, writer }: Props) {
  const account = useAccount()
  const [laidOut] = useState(account !== null && account !== writerId)
  if (!laidOut) return null
  // Another account starts with nothing of the last one's.
  return (
    <FollowControl
      key={account ?? ''}
      account={account === writerId ? null : account}
      writerId={writerId}
      writer={writer}
    />
  )
}
