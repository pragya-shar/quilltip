'use client'

/**
 * One rule for choosing a handle (the writer's link, quilltip.me/@handle),
 * wherever it is chosen: the format rule from `lib/profile/handleRules`,
 * a live check that it is free (`handles.checkHandle`), and the change
 * (`handles.changeHandle`). Used by the first-publish form; You uses it too.
 */
import { useCallback, useEffect, useState } from 'react'
import { useMutation, useQuery } from 'convex/react'
import { ConvexError } from 'convex/values'
import { api } from '@/convex/_generated/api'
import { handleFormatError } from '@/lib/profile/handleRules'

export type HandleStatus =
  | 'empty'
  | 'invalid'
  | 'checking'
  | 'available'
  | 'taken'
  | 'current'
  /** Signed out: the link's form is fine, and the account checks it once
   * there is one (handles.checkHandle needs a signed-in person). */
  | 'unchecked'

const CHECK_AFTER_MS = 300

export function useHandleEditor(initial: string, { check = true } = {}) {
  const [value, setValue] = useState(initial)
  const handle = value.trim()
  const formatError = handle ? handleFormatError(handle) : null
  // Check a handle once the writer pauses, never one the rule refuses.
  const [asked, setAsked] = useState<string | null>(null)
  useEffect(() => {
    if (!check || !handle || formatError) {
      setAsked(null)
      return
    }
    const timer = setTimeout(() => setAsked(handle), CHECK_AFTER_MS)
    return () => clearTimeout(timer)
  }, [check, handle, formatError])
  const answer = useQuery(
    api.handles.checkHandle,
    asked ? { handle: asked } : 'skip'
  )
  const change = useMutation(api.handles.changeHandle)

  let status: HandleStatus
  if (!handle) status = 'empty'
  else if (formatError) status = 'invalid'
  else if (!check) status = 'unchecked'
  else if (asked !== handle || answer === undefined) status = 'checking'
  else status = answer.status === 'invalid' ? 'invalid' : answer.status

  const error =
    formatError ??
    (answer && asked === handle && answer.status === 'invalid'
      ? answer.message
      : status === 'taken'
        ? 'That link is taken. Try another.'
        : null)

  const save = useCallback(async (): Promise<
    { username: string } | { error: string }
  > => {
    const message = handleFormatError(handle)
    if (message) return { error: message }
    try {
      return await change({ handle })
    } catch (failure) {
      return {
        error:
          failure instanceof ConvexError && typeof failure.data === 'string'
            ? failure.data
            : 'That link did not save. Try again.',
      }
    }
  }, [change, handle])

  return { value, setValue, handle, status, error, save }
}
