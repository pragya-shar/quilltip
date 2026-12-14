'use client'

import { useMutation } from 'convex/react'
import type { Id } from '@/convex/_generated/dataModel'
import { api } from '@/lib/convex/api'
import { useQueryState } from '@/lib/convex/useQueryState'
import { NOT_SAVED_YET, useSharedWrite } from '@/lib/convex/useSharedWrite'
import { Icon } from '@/system/components/Icon'
import { AddIcon, DoneIcon } from '@/system/icons'
import { showToast } from '@/system/toast'
import { followRefusal } from './followWords'

type Props = {
  /** Whose follow it is; null for someone who cannot follow the writer. */
  account: string | null | undefined
  writerId: Id<'users'>
  writer: string
}

/** The control of `FollowWriter`, for one account, and what it says. */
export function FollowControl({ account, writerId, writer }: Props) {
  const state = useQueryState(
    api.follows.state,
    account ? { writerId } : 'skip'
  )
  const set = useMutation(api.follows.set)
  const { asked, late, said, write } = useSharedWrite(
    account,
    `follow ${writerId}`
  )
  const known = state.status === 'success'
  const following = asked ?? (known && state.data.following)
  const name = <bdi>{writer}</bdi>

  const toggle = async () => {
    const on = !following
    const refused = await write(on, () => set({ writerId, on }))
    if (refused)
      showToast({
        tone: 'failure',
        title: followRefusal(on, writer, refused.error),
      })
  }

  return (
    <>
      <button
        type="button"
        className="qt-receipt__follow"
        data-hidden={known ? undefined : ''}
        aria-label={
          following ? `Following ${writer}. Stop following` : `Follow ${writer}`
        }
        onClick={toggle}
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
        {late ? (
          NOT_SAVED_YET
        ) : said === null ? null : said ? (
          <>You follow {name}.</>
        ) : (
          <>You stopped following {name}.</>
        )}
      </span>
    </>
  )
}
