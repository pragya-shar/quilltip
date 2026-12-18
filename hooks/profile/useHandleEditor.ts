'use client'

/**
 * One rule for choosing a handle (the writer's link, quilltip.me/@handle),
 * wherever it is chosen: the format rule from `lib/profile/handleRules`,
 * a live check that it is free (`handles.checkHandle`), and the change
 * (`handles.changeHandle`). Used by the first-publish form; You uses it too.
 */
import { useCallback, useEffect, useState } from 'react'
import { useMutation } from 'convex/react'
import { ConvexError } from 'convex/values'
import { api } from '@/convex/_generated/api'
import { useSteadyQuery } from '@/lib/convex/useSteadyQuery'
import { handleFormatError } from '@/lib/profile/handleRules'
import {
  checkHandleSignedOut,
  type SignedOutHandleStatus,
} from '@/lib/profile/signedOutHandleCheck'

export type HandleStatus =
  | 'empty'
  | 'invalid'
  | 'checking'
  | 'available'
  | 'taken'
  | 'current'
  /** Signed out: the link's form is fine, and the account checks it once
   * there is one (handles.checkHandle needs a signed-in person); or the
   * signed-out check had no answer. */
  | 'unchecked'

const CHECK_AFTER_MS = 300
/** A signed-out check slower than this has no answer: `unchecked`. */
export const SIGNED_OUT_CHECK_LIMIT_MS = 5_000

/**
 * `check`: the signed-in account's live check. `checkSignedOut` (with
 * `check` false): the site's signed-out check instead, for a person who
 * has not signed up yet; without an answer the link is `unchecked`.
 */
export function useHandleEditor(
  initial: string,
  { check = true, checkSignedOut = false } = {}
) {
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
  const answer = useSteadyQuery(
    api.handles.checkHandle,
    asked ? { handle: asked } : 'skip'
  )
  // Signed out: the site's check, once the person pauses.
  const outside = !check && checkSignedOut
  const [signedOut, setSignedOut] = useState<{
    handle: string
    status: SignedOutHandleStatus
  } | null>(null)
  useEffect(() => {
    if (!outside || !handle || formatError) return
    const controller = new AbortController()
    let limit: ReturnType<typeof setTimeout> | undefined
    let gone = false
    const timer = setTimeout(() => {
      // Too slow: no answer (the abort makes the check `unchecked`).
      limit = setTimeout(() => controller.abort(), SIGNED_OUT_CHECK_LIMIT_MS)
      void checkHandleSignedOut(handle, controller.signal).then((status) => {
        clearTimeout(limit)
        if (!gone) setSignedOut({ handle, status })
      })
    }, CHECK_AFTER_MS)
    return () => {
      gone = true
      clearTimeout(timer)
      clearTimeout(limit)
      controller.abort()
    }
  }, [outside, handle, formatError])
  const change = useMutation(api.handles.changeHandle)

  let status: HandleStatus
  if (!handle) status = 'empty'
  else if (formatError) status = 'invalid'
  else if (!check && !outside) status = 'unchecked'
  else if (!check)
    status = signedOut?.handle === handle ? signedOut.status : 'checking'
  else if (asked !== handle || answer === undefined) status = 'checking'
  else status = answer.status === 'invalid' ? 'invalid' : answer.status

  const error =
    formatError ??
    (answer && asked === handle && answer.status === 'invalid'
      ? answer.message
      : status === 'taken'
        ? 'That link is taken. Try another.'
        : status === 'invalid'
          ? 'That link cannot be used. Try another.'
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
