'use client'

import { useLiveWordsPlace } from '@/lib/pocket/liveTippedWords'
import { usePocketSource } from '@/lib/pocket/source'

/** Where the words of one tip stand in the article now. It reads the article,
 * so it is asked for an open line, and for words that have two lines. */
export function usePlace(receiptId: string) {
  const usePlaceOf = usePocketSource().useWordsPlace ?? useLiveWordsPlace
  return usePlaceOf(receiptId)
}

/** Why no place is named, in what is known for certain. */
export const NO_PLACE = {
  twice:
    'These words stand in more than one place in the article now. Which one was tipped is not known.',
  changed: 'The text around these words may have changed since this tip.',
  gone: 'These words are not in the article now.',
  unknown: 'Quilltip cannot look for these words in this article.',
  whole: null,
  unpublished: 'This article is not published now.',
} as const
