'use client'

import type { Id } from '@/convex/_generated/dataModel'
import { useAccount } from '@/lib/auth/account'
import { FollowButton } from './FollowButton'

/** Follow, under the writer's bio, for every reader but the writer. */
export function WriterFollow({
  writerId,
  name,
}: {
  writerId: Id<'users'>
  name: string
}) {
  const account = useAccount()
  if (account === undefined || account === writerId) return null
  // Another account starts with nothing of the last one's.
  return (
    <FollowButton
      key={`${account} ${writerId}`}
      account={account}
      writerId={writerId}
      name={name}
    />
  )
}
