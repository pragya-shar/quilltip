// The article's cover follows the site's cover rule (`shownCoverImage`),
// then the reading view's image rule: on the page and in its cards alike.
import { afterEach, expect, it, vi } from 'vitest'
import { readCover } from '@/components/read/readModel'

const STORAGE = 'https://quiet-otter-123.convex.cloud'
const sources = { storageOrigin: STORAGE }

afterEach(() => vi.unstubAllEnvs())

it("keeps a cover in this deployment's storage", () => {
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', STORAGE)
  const cover = `${STORAGE}/api/storage/abc-123`
  expect(readCover(cover, sources)).toBe(cover)
})

it('a cover from an unlisted host counts as none', () => {
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', STORAGE)
  expect(readCover('https://tracker.example/pixel.png', sources)).toBeNull()
  expect(readCover(null, sources)).toBeNull()
  expect(readCover(undefined, sources)).toBeNull()
})

it('preserves the sizing query on a cover from a listed image host', () => {
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', STORAGE)
  const cover = 'https://images.unsplash.com/photo-1?w=800&fit=crop'
  expect(readCover(cover, sources)).toBe(cover)
})

it("a same-site path is no cover under the site's rule, as publishing refuses it", () => {
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', STORAGE)
  // The reading rule alone would take it, as it takes body images.
  expect(readCover('/images/cover.jpg', sources)).toBeNull()
})
