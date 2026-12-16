'use client'

import { useEffect, useState } from 'react'
import type { Id } from '@/convex/_generated/dataModel'
import { useAccount } from '@/lib/auth/account'

type Button = typeof import('./FollowButton').FollowButton

/**
 * Follow, under the writer's bio, for every reader but the writer. Its code
 * loads after the page, so the page's first load carries none of it; the
 * header holds its place (`.qt-writer__action`). When the code does not
 * load, the page reads as it does with no script.
 */
export function WriterFollow({
  writerId,
  name,
}: {
  writerId: Id<'users'>
  name: string
}) {
  const account = useAccount()
  const [Button, setButton] = useState<Button | null>(null)
  useEffect(() => {
    import('./FollowButton').then(
      (module) => setButton(() => module.FollowButton),
      () => {}
    )
  }, [])
  if (!Button || account === undefined || account === writerId) return null
  // Another account starts with nothing of the last one's.
  return (
    <Button
      key={`${account} ${writerId}`}
      account={account}
      writerId={writerId}
      name={name}
    />
  )
}
