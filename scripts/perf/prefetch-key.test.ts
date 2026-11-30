import { describe, expect, it } from 'vitest'
import { prefetchKey } from './prefetch-key'

/** The key the prefetch check counts by (#732). */
const request = (url: string, headers: Record<string, string>) => ({
  url: () => url,
  headers: () => headers,
})

describe('prefetchKey', () => {
  it('keys a segment prefetch by route and segment, ignoring the query', () => {
    expect(
      prefetchKey(
        request('http://x/register?returnTo=%2Fa%2Fb%3Fbookmark%3D1&_rsc=1', {
          rsc: '1',
          'next-router-prefetch': '1',
          'next-router-segment-prefetch': '/_tree',
        })
      )
    ).toBe('/register /_tree')
  })

  it('keys a whole-route prefetch by route', () => {
    expect(
      prefetchKey(
        request('http://x/library?_rsc=2', {
          rsc: '1',
          'next-router-prefetch': '1',
        })
      )
    ).toBe('/library (whole route)')
  })

  it('gives null for a request that is not a prefetch', () => {
    expect(
      prefetchKey(request('http://x/register?_rsc=3', { rsc: '1' }))
    ).toBeNull()
    expect(prefetchKey(request('http://x/register', {}))).toBeNull()
  })
})
