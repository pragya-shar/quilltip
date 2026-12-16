'use client'

import { sheetStack } from '@/shell/sheetStack'
import { warmSheet } from '@/shell/sheets/preload'
import { Icon } from '@/system/components/Icon'
import { ShareIcon } from '@/system/icons'
import { WRITER_SHARE_SHEET, type WriterShareProps } from './shareSheet'

export function WriterShare(props: WriterShareProps) {
  return (
    <button
      type="button"
      className="qt-icon-button"
      data-variant="plain"
      aria-label="Share"
      {...warmSheet(WRITER_SHARE_SHEET)}
      onClick={() => sheetStack.open(WRITER_SHARE_SHEET, props)}
    >
      <Icon icon={ShareIcon} size={24} />
    </button>
  )
}
