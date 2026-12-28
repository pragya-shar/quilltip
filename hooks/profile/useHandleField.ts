'use client'

import { useCallback, useEffect, useState } from 'react'
import { useVisibleQuery as useQuery } from '@/lib/convex/useQueryState'
import { useMutation } from 'convex/react'
import { api } from '@/convex/_generated/api'
import {
  handleCheckMessage,
  saveFailureMessage,
  type HandleCheck,
  type HandleEditor,
} from '@/lib/profile/handleEditor'
import { handleFormatError } from '@/lib/profile/handleRules'
import { SITE_HOST } from '@/lib/profile/profileUrl'

const CHECK_DELAY_MS = 300

/**
 * The handle field on `HandleEditor` (lib/profile/handleEditor.ts): the
 * rule at once while typing, then the server's check once typing pauses,
 * and the save through `handles.changeHandle`. Starts from `current`.
 */
export function useHandleField(current: string): HandleEditor {
  const [value, setValue] = useState(current)
  const [settled, setSettled] = useState(current)
  const changeHandle = useMutation(api.handles.changeHandle)
  const handle = value.trim()

  useEffect(() => {
    const timer = setTimeout(() => setSettled(handle), CHECK_DELAY_MS)
    return () => clearTimeout(timer)
  }, [handle])

  const unchanged = value === current || handle === current
  const ruleError = unchanged ? null : handleFormatError(handle)
  const answer = useQuery(
    api.handles.checkHandle,
    !unchanged && !ruleError && settled === handle ? { handle } : 'skip'
  )

  const check: HandleCheck = unchanged
    ? { kind: 'current' }
    : ruleError
      ? { kind: 'invalid', message: ruleError }
      : settled !== handle || answer === undefined
        ? { kind: 'checking' }
        : answer.status === 'invalid'
          ? { kind: 'invalid', message: answer.message }
          : answer.status === 'current'
            ? { kind: 'current' }
            : { kind: answer.status }

  const save = useCallback(async () => {
    try {
      const result = await changeHandle({ handle })
      return { ok: true as const, username: result.username }
    } catch (error) {
      return {
        ok: false as const,
        message: saveFailureMessage(error, ''),
      }
    }
  }, [changeHandle, handle])

  return {
    value,
    setValue,
    check,
    message: handleCheckMessage(check, handle, SITE_HOST),
    canSave: check.kind === 'available',
    save,
  }
}
