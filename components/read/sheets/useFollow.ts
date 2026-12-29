'use client'

import { useMutation } from 'convex/react'
import type { Id } from '@/convex/_generated/dataModel'
import { noteFollow } from '@/components/today/rowsMemory'
import { api } from '@/lib/convex/api'
import { useQueryState } from '@/lib/convex/useQueryState'
import { useSharedWrite } from '@/lib/convex/useSharedWrite'
import { showToast } from '@/system/toast'
import { followRefusal } from './followWords'

/**
 * One account's follow of one writer, for every control that shows it (the
 * receipt, the writer's page). A tap shows at once and goes back, with a
 * toast that says so, only when the server refuses. Today is told, so it
 * holds the space of the writer's row from the next visit.
 */
export function useFollow(
  account: string | null | undefined,
  writerId: Id<'users'>,
  writer: string
) {
  const state = useQueryState(
    api.follows.state,
    account ? { writerId } : 'skip'
  )
  const set = useMutation(api.follows.set)
  const { asked, said, write } = useSharedWrite(account, `follow ${writerId}`)
  const known = state.status === 'success'
  const follow = async (
    on: boolean,
    options?: { forAccount?: string; quietOnWrongAccount?: boolean }
  ) => {
    const forAccount = options?.forAccount ?? account ?? undefined
    const refused = await write(on, async () => {
      await set({
        writerId,
        on,
        ...(forAccount !== undefined ? { forAccount } : {}),
      })
      if (account) noteFollow(account, on)
    })
    if (refused) {
      const code = (refused.error as { data?: { code?: unknown } } | null)?.data
        ?.code
      // Quiet stop on WRONG_ACCOUNT only for an automatic resumed follow
      // where the signed-in reader pressed nothing on this page.
      if (options?.quietOnWrongAccount && code === 'WRONG_ACCOUNT') return
      showToast({
        tone: 'failure',
        title: followRefusal(on, writer, refused.error),
      })
    }
  }
  return {
    /** The server has answered; until then the control has nothing to say. */
    known,
    following: asked ?? (known && state.data.following),
    /** What a screen reader is told of the last tap here; null before one. */
    said,
    follow,
  }
}
