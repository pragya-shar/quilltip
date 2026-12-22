'use client'

import { useRef } from 'react'

/** What a money sheet knows of its request when its reader signs out.
 * `ended`: it was sent before, and what became of it is not known here. */
export type SentBefore = 'no' | 'waiting' | 'confirmed' | 'ended'

/**
 * `SentBefore` for a sheet whose step is now `at`; `other`: a step that
 * says nothing of a request. Once this sheet sent one, it stays sent, also
 * at a later review: an answer that did not arrive is no proof that the
 * request failed.
 */
export function useSentBefore(
  at: 'waiting' | 'confirmed' | 'other'
): SentBefore {
  const sent = useRef(false)
  if (at !== 'other') {
    sent.current = true
    return at
  }
  return sent.current ? 'ended' : 'no'
}
