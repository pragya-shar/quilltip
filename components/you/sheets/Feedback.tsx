'use client'

import type { SheetBodyProps } from '@/shell/sheets/types'
import { FeedbackForm } from '../FeedbackForm'

/** The feedback sheet, opened from You. */
export default function FeedbackSheet({}: SheetBodyProps) {
  return <FeedbackForm />
}
