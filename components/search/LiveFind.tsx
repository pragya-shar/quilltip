'use client'

import { useEffect } from 'react'
import { useSearchFind } from './find'
import type { SearchFound } from './types'

/**
 * Runs the live search for one query and reports its answer. It draws
 * nothing, so the page keeps the last results on screen while the next
 * ones arrive.
 */
export function LiveFind({
  q,
  onFound,
}: {
  q: string
  onFound: (q: string, found: SearchFound) => void
}) {
  const found = useSearchFind(q)
  useEffect(() => {
    if (found) onFound(q, found)
  }, [q, found, onFound])
  return null
}
