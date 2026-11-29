'use client'

import type { SheetBodyProps } from '@/shell/sheets/types'
import { FeedbackForm } from '../FeedbackForm'

export type FeedbackProps = { request?: 'delete' } | null | undefined

/** The feedback sheet, opened from You, or from Delete account as a
 * deletion request. */
export default function FeedbackSheet({
  props,
}: SheetBodyProps<FeedbackProps>) {
  return (
    <FeedbackForm
      request={props?.request === 'delete' ? 'delete' : undefined}
    />
  )
}
