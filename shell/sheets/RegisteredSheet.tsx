'use client'

import { useEffect, useRef, type ComponentType } from 'react'
import { SELF_CLOSE_HOLD_MS, holdPresses } from '@/system/pressGuard'
import type { SheetComponentProps } from '../sheetRegistry'
import { useSheetOwner } from './sheetOwner'

/**
 * A sheet that a surface registered (../sheetRegistry) draws itself, title
 * and all: nothing of it can stay while its account is not here (./sheetOwner).
 * It is not drawn then, and closes when the account is gone. When the account
 * is here again it is drawn anew, from its start, and takes no press for a
 * second: the reader did not choose that moment.
 */
export function RegisteredSheet({
  id,
  of: Registered,
  open,
  onClose,
  props,
}: SheetComponentProps & {
  id: string
  of: ComponentType<SheetComponentProps>
}) {
  const owner = useSheetOwner(id, open, onClose)
  const checked = useRef(false)
  // After the modal's own effect, which shows it and notes that it opened
  // (system/components/useModal.ts): only a hold that begins later counts in
  // it too.
  useEffect(() => {
    if (owner === 'here' && checked.current)
      holdPresses(SELF_CLOSE_HOLD_MS, { keyboard: true })
    checked.current = owner === 'checked'
  }, [owner])
  return owner === 'here' ? (
    <Registered open={open} onClose={onClose} props={props} />
  ) : null
}
