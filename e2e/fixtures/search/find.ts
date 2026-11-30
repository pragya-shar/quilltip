import { useEffect, useState } from 'react'
import type { SearchFound } from '../../../components/search/types'
import { findFixture } from './state'

// The live search for the Search fixture, in place of the Convex query.
// The page's own address sets how it behaves: `latency` (ms, default 40)
// before each answer, and `live=down`, where every live read fails.
const startedWith = typeof location === 'undefined' ? '' : location.search

export function useSearchFind(q: string): SearchFound | undefined {
  const params = new URLSearchParams(startedWith)
  const [found, setFound] = useState<{ q: string; found: SearchFound }>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const wait = setTimeout(
      () => {
        if (params.get('live') === 'down') setFailed(true)
        else
          setFound({
            q,
            found: findFixture(q, params.get('index') === 'building'),
          })
      },
      Number(params.get('latency') ?? 40)
    )
    return () => clearTimeout(wait)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q])
  if (failed) throw new Error('The live search failed (fixture)')
  return found?.q === q ? found.found : undefined
}
