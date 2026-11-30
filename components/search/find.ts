'use client'

import { useQuery } from 'convex/react'
import { api } from '@/convex/_generated/api'
import type { SearchFound } from './types'

/**
 * The live search for a normalized, non-empty query: undefined until the
 * backend answers. A failed read throws, for `FindBoundary`. The fixture
 * replaces this module.
 */
export function useSearchFind(q: string): SearchFound | undefined {
  return useQuery(api.search.find, { q })
}
