'use client'

import { useCallback } from 'react'
import { useMutation } from 'convex/react'
import { api } from '@/convex/_generated/api'
import { track } from '@/lib/analytics/track'

/** The same limits as `feedback.submit` (convex/feedback.ts), which checks
 * them again; scripts/profile/you-rules.test.ts keeps the two equal. */
export const FEEDBACK_MIN = 10
export const FEEDBACK_MAX = 2_000

export const FEEDBACK_CATEGORIES = [
  { value: 'bug', label: 'Something isn’t working' },
  { value: 'idea', label: 'An idea or request' },
  { value: 'question', label: 'A question' },
  { value: 'other', label: 'Something else' },
] as const

export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number]['value']

export type FeedbackResult = { ok: true } | { ok: false; message: string }

/** The words for a message that is too short, or null when it is fine. */
export function feedbackMessageError(message: string): string | null {
  return message.trim().length < FEEDBACK_MIN
    ? `Write at least ${FEEDBACK_MIN} characters so we can act on it.`
    : null
}

/**
 * Sends feedback through `feedback.submit`: signed in only, 10 to 2,000
 * characters, at most five an hour, all checked on the server. A refusal
 * comes back in the server's words.
 */
export function useSendFeedback() {
  const submit = useMutation(api.feedback.submit)
  return useCallback(
    async (
      category: FeedbackCategory,
      message: string,
      pagePath?: string
    ): Promise<FeedbackResult> => {
      try {
        await submit({ category, message, pagePath })
        track('feedback_sent', { category })
        return { ok: true }
      } catch (error) {
        const data = (error as { data?: unknown } | null)?.data
        return {
          ok: false,
          message:
            typeof data === 'string' && data
              ? data
              : 'We couldn’t send that. Check your connection and try again.',
        }
      }
    },
    [submit]
  )
}
