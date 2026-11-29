// An article that is not here has its own not-found page in the route, so
// its title and noindex are in the first HTML, not streamed after it.
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/system/components/EmptyState', () => ({ EmptyState: () => null }))
vi.mock('@/system/components/Button', () => ({ Button: () => null }))

describe("the article route's not-found page", () => {
  it('says "Page not found" and is not indexed', async () => {
    const page =
      await import('../../app/(app)/(public)/[username]/[slug]/not-found')
    expect(page.metadata.title).toBe('Page not found')
    expect(page.metadata.robots).toEqual({ index: false })
    expect(typeof page.default).toBe('function')
  })
})
