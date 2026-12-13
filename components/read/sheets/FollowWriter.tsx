'use client'

import { useEffect, useRef, useState } from 'react'
import { useConvexAuth, useMutation } from 'convex/react'
import type { Id } from '@/convex/_generated/dataModel'
import { api } from '@/lib/convex/api'
import { useQueryState } from '@/lib/convex/useQueryState'
import { Icon } from '@/system/components/Icon'
import { AddIcon, DoneIcon } from '@/system/icons'
import { showToast } from '@/system/toast'
import { FOLLOW_ANSWER_MS, followRefusal } from './followWords'

/**
 * "Follow Tomás", before the receipt's link to the writer: a tap makes it
 * "Following", a second stops. A plus or a tick leads the words, each in the
 * same place, so a tap moves nothing. It shows at once and goes back, with a
 * toast that says so, when the server refuses or does not answer in time. Not
 * offered signed out, on the reader's own article, or while the server's
 * answer is not known or failed; while it loads its place is kept, so the
 * row does not move. Only the reader sees whom they follow.
 */
export function FollowWriter({
  writerId,
  writer,
}: {
  writerId: Id<'users'>
  /** How a tip's words name the writer ("Tomás", "the writer"). */
  writer: string
}) {
  const { isAuthenticated, isLoading } = useConvexAuth()
  const me = useQueryState(
    api.users.getCurrentUser,
    isAuthenticated ? {} : 'skip'
  )
  const state = useQueryState(
    api.follows.state,
    isAuthenticated ? { writerId } : 'skip'
  )
  const set = useMutation(api.follows.set)
  // What the last tap asked for, until the server settles it.
  const [asked, setAsked] = useState<boolean | null>(null)
  const [said, setSaid] = useState('')
  // Only the last tap's outcome counts.
  const tap = useRef(0)
  const limit = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(limit.current), [])

  if (!isAuthenticated && !isLoading) return null
  if (me.status === 'error' || state.status === 'error') return null
  const known = me.status === 'success' && state.status === 'success'
  if (known && (!me.data || me.data._id === writerId)) return null

  const following = asked ?? (known && state.data.following)

  const toggle = () => {
    const on = !following
    const mine = ++tap.current
    const settle = (refused: boolean, error?: unknown) => {
      if (mine !== tap.current) return
      tap.current++
      clearTimeout(limit.current)
      setAsked(null)
      if (!refused) return
      setSaid('')
      showToast({ tone: 'failure', title: followRefusal(on, writer, error) })
    }
    setAsked(on)
    setSaid(on ? `You follow ${writer}.` : `You stopped following ${writer}.`)
    clearTimeout(limit.current)
    limit.current = setTimeout(() => settle(true), FOLLOW_ANSWER_MS)
    set({ writerId, on }).then(
      () => settle(false),
      (error: unknown) => settle(true, error)
    )
  }

  return (
    <>
      <button
        type="button"
        className="qt-receipt__follow"
        data-waiting={known ? undefined : ''}
        aria-label={
          following ? `Following ${writer}. Stop following` : `Follow ${writer}`
        }
        onClick={toggle}
      >
        <span data-off={following ? '' : undefined}>
          <Icon icon={AddIcon} size={16} />
          Follow {writer}
        </span>
        <span data-off={following ? undefined : ''}>
          <Icon icon={DoneIcon} size={16} />
          Following
        </span>
      </button>
      <span role="status" className="qt-visually-hidden">
        {said}
      </span>
    </>
  )
}
