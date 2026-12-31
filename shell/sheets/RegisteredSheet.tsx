'use client'

import type { ComponentType } from 'react'
import type { SheetComponentProps } from '../sheetRegistry'
import { useSheetOwner } from './sheetOwner'

/**
 * A sheet that a surface registered (../sheetRegistry) draws itself, title
 * and all: nothing of it can stay while its account is not here (./sheetOwner).
 * It is not drawn then, and closes when the account is gone.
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
  return useSheetOwner(id, open, onClose) === 'here' ? (
    <Registered open={open} onClose={onClose} props={props} />
  ) : null
}
