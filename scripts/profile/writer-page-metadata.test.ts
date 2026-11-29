import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WRITER_NOT_FOUND_TITLE } from '../../lib/seo/notFoundTitles'

// The writer page's metadata and the page itself, run against the same
// mocked reads: the title and robots must agree with the screen the page
// shows (#793). A not-found title with noindex on a page that shows the
// "unavailable" screen would hide a real writer from search during an outage.

const reads = {
  proxyMissing: false,
  profile: undefined as unknown,
  /** The moved-handle lookup: a path, null (not moved) or undefined (failed). */
  moved: null as string | null | undefined,
}
const NOT_FOUND = new Error('NEXT_NOT_FOUND')

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw NOT_FOUND
  },
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`)
  },
}))
vi.mock('@/lib/seo/publicContent', () => ({
  proxyAnsweredMissing: async () => reads.proxyMissing,
  getPublicProfile: async () => reads.profile,
  getPublicProfileArticles: async () => undefined,
  movedPublicPath: async () => reads.moved,
}))
vi.mock('@/components/profile/ProfilePageClient', () => ({
  ProfilePageClient: () => null,
}))
vi.mock('@/components/articles/ReadingUnavailable', () => ({
  ReadingUnavailable: () => null,
  retryHrefFor: () => '/ada',
}))

const page = await import('../../app/[username]/(writer)/page')
const args = () => ({
  params: Promise.resolve({ username: 'ada' }),
  searchParams: Promise.resolve({}),
})

/** What the page shows for the current reads. */
async function screen(): Promise<string> {
  try {
    const element = (await page.default(args())) as {
      props: { unavailable?: unknown }
    }
    return element.props.unavailable ? 'unavailable' : 'writer'
  } catch (error) {
    if (error === NOT_FOUND) return 'not-found'
    const redirect = /^REDIRECT (.*)$/.exec((error as Error).message)
    if (redirect) return `redirect ${redirect[1]}`
    throw error
  }
}

/** No robots setting that lets a search engine index the page. */
function expectNoIndexOnly(robots: unknown) {
  expect(robots).toEqual({ index: false })
  expect(JSON.stringify(robots)).not.toMatch(/"index":true/)
}

const WRITER = {
  username: 'ada',
  name: 'Ada',
  bio: 'Writes about engines.',
  avatar: undefined,
}

beforeEach(() => {
  reads.proxyMissing = false
  reads.profile = undefined
  reads.moved = null
})

describe("the writer page's metadata agrees with its screen (#793)", () => {
  it('a real writer: their own title and social tags, no robots', async () => {
    reads.profile = WRITER
    const metadata = await page.generateMetadata(args())
    expect(await screen()).toBe('writer')
    expect(metadata.title).toBe('Ada · Quilltip')
    expect(metadata.description).toBe('Writes about engines.')
    expect(metadata.openGraph).toMatchObject({ type: 'profile', title: 'Ada' })
    expect(metadata.robots).toBeUndefined()
  })

  it('the proxy answered missing: the not-found title and noindex', async () => {
    reads.proxyMissing = true
    const metadata = await page.generateMetadata(args())
    expect(await screen()).toBe('not-found')
    expect(metadata.title).toBe(WRITER_NOT_FOUND_TITLE)
    expectNoIndexOnly(metadata.robots)
  })

  it('missing, and the handle did not move: the not-found title and noindex', async () => {
    reads.profile = null
    reads.moved = null
    const metadata = await page.generateMetadata(args())
    expect(await screen()).toBe('not-found')
    expect(metadata.title).toBe(WRITER_NOT_FOUND_TITLE)
    expectNoIndexOnly(metadata.robots)
  })

  it('missing, and the moved-handle lookup failed: the unavailable screen and site defaults', async () => {
    reads.profile = null
    reads.moved = undefined
    expect(await screen()).toBe('unavailable')
    expect(await page.generateMetadata(args())).toEqual({})
  })

  it('missing, and the handle moved: a redirect, with site defaults', async () => {
    reads.profile = null
    reads.moved = '/ada-new'
    expect(await screen()).toBe('redirect /ada-new')
    expect(await page.generateMetadata(args())).toEqual({})
  })

  it('backend unreachable: the unavailable screen and site defaults', async () => {
    reads.profile = undefined
    expect(await screen()).toBe('unavailable')
    expect(await page.generateMetadata(args())).toEqual({})
  })
})
