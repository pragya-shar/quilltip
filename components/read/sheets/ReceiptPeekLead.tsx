'use client'

import { Icon } from '@/system/components/Icon'
import { DoneIcon } from '@/system/icons'
import type { ReceiptProps } from '../receipt'
import { ReceiptShare, type ShareState } from './ReceiptShare'

export function ReceiptPeekLead({
  tip,
  writer,
  onShareState,
}: {
  tip: ReceiptProps & { expiresAt: number }
  writer: string
  onShareState: (state: ShareState) => void
}) {
  if (tip.line)
    return (
      <ReceiptShare
        {...tip}
        peek={{ expiresAt: tip.expiresAt, onShareState }}
      />
    )
  return (
    <>
      <span className="qt-read__peek-tick" aria-hidden="true">
        <Icon icon={DoneIcon} size={16} />
      </span>
      <span className="qt-read__peek-words">{`You tipped ${writer}`}</span>
    </>
  )
}
