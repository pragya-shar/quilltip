'use client'

import { Icon } from '@/system/components/Icon'
import { DoneIcon } from '@/system/icons'
import { firstName } from '@/system/money/tip'
import type { ReceiptProps } from '../receipt'
import { ReceiptShare, type ShareState } from './ReceiptShare'

export function ReceiptPeekLead({
  tip,
  onShareState,
}: {
  tip: ReceiptProps & { expiresAt: number }
  onShareState: (state: ShareState) => void
}) {
  if (tip.line)
    return (
      <ReceiptShare
        {...tip}
        peek={{ expiresAt: tip.expiresAt, onShareState }}
      />
    )
  const name = tip.article.writer.name
  return (
    <>
      <span className="qt-read__peek-tick" aria-hidden="true">
        <Icon icon={DoneIcon} size={16} />
      </span>
      <span className="qt-read__peek-words">{`You tipped ${firstName(name) || name}`}</span>
    </>
  )
}
