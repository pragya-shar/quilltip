'use client'

import type { Id } from '@/convex/_generated/dataModel'
import { Icon } from '@/system/components/Icon'
import { AddIcon, DoneIcon } from '@/system/icons'
import { useFollow } from './useFollow'

type Props = {
  /** Whose follow it is; null for someone who cannot follow the writer. */
  account: string | null | undefined
  writerId: Id<'users'>
  writer: string
}

/** The control of `FollowWriter`, for one account, and what it says. */
export function FollowControl({ account, writerId, writer }: Props) {
  const { known, following, said, follow } = useFollow(
    account,
    writerId,
    writer
  )
  const name = <bdi>{writer}</bdi>

  return (
    <>
      <button
        type="button"
        className="qt-receipt__follow"
        data-hidden={known ? undefined : ''}
        aria-label={
          following ? `Following ${writer}. Stop following` : `Follow ${writer}`
        }
        onClick={() => follow(!following)}
      >
        <span data-off={following ? '' : undefined}>
          <Icon icon={AddIcon} size={16} />
          <span>Follow {name}</span>
        </span>
        <span data-off={following ? undefined : ''}>
          <Icon icon={DoneIcon} size={16} />
          Following
        </span>
      </button>
      <span role="status" className="qt-visually-hidden">
        {said === null ? null : said ? (
          <>You follow {name}.</>
        ) : (
          <>You stopped following {name}.</>
        )}
      </span>
    </>
  )
}
