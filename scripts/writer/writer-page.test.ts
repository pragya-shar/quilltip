import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

// The writer route's page and its metadata answer one request: they must
// say the same thing about it. A handle that could not be looked up shows
// the readable fallback, and is never titled as a writer who does not exist.

const reads = vi.hoisted(() => ({
  page: vi.fn<() => Promise<unknown>>(),
  moved: vi.fn<() => Promise<string | null | undefined>>(),
  proxyMissing: vi.fn<() => Promise<boolean>>(async () => false),
}))
vi.mock('@/lib/seo/publicContent', () => ({
  getWriterPage: reads.page,
  movedPublicPath: reads.moved,
  proxyAnsweredMissing: reads.proxyMissing,
}))
vi.mock('@/lib/seo/publicQuery', () => ({ publicQuery: async () => [] }))
vi.mock('@/components/read/tipState', () => ({
  articleTippable: async () => null,
  publicTipTerms: async () => undefined,
}))
vi.mock('@/components/writer/WriterView', () => ({
  WriterView: ({ writer }: { writer: { name: string } }) => writer.name,
}))
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND')
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`)
  },
  useRouter: () => ({ back: () => {} }),
  usePathname: () => '/tomas',
}))
vi.mock('next/link', () => import('../../e2e/fixtures/system/link'))

const { default: WriterPage, generateMetadata } =
  await import('../../app/(app)/(public)/[username]/(writer)/page')
const { WRITER_NOT_FOUND_TITLE } = await import('@/lib/seo/notFoundTitles')

const args = {
  params: Promise.resolve({ username: 'tomas' }),
  searchParams: Promise.resolve({ ref: 'share' }),
}
const FOUND = {
  writer: {
    userId: 'u1',
    username: 'tomas',
    name: 'Tomás Reyes',
    bio: null,
    avatar: null,
    payTo: null,
  },
  articles: [],
  more: false,
}

beforeEach(() => {
  reads.page.mockReset()
  reads.moved.mockReset()
  reads.proxyMissing.mockReset()
  reads.proxyMissing.mockResolvedValue(false)
})

describe('the writer route: the page and its title agree', () => {
  it('an unknown handle whose earlier-handle lookup fails: the readable fallback, titled unavailable, never "not found"', async () => {
    reads.page.mockResolvedValue(null)
    reads.moved.mockResolvedValue(undefined)
    const html = renderToStaticMarkup(await WriterPage(args))
    expect(html).toContain('Try again')
    expect(html).toContain('href="/tomas?ref=share"')
    const metadata = await generateMetadata(args)
    expect(metadata.title).toBe('Writer unavailable')
    expect(metadata.robots).toEqual({ index: false })
    expect(JSON.stringify(metadata)).not.toContain('not found')
  })

  it('a page read that fails: the same fallback and title, with no earlier-handle lookup', async () => {
    reads.page.mockResolvedValue(undefined)
    const html = renderToStaticMarkup(await WriterPage(args))
    expect(html).toContain('Try again')
    expect((await generateMetadata(args)).title).toBe('Writer unavailable')
    expect(reads.moved).not.toHaveBeenCalled()
  })

  it('a test account: the page opens, and asks not to be indexed', async () => {
    reads.page.mockResolvedValue({
      ...FOUND,
      writer: { ...FOUND.writer, unlisted: true },
    })
    expect(renderToStaticMarkup(await WriterPage(args))).toContain(
      'Tomás Reyes'
    )
    const metadata = await generateMetadata(args)
    expect(metadata.title).toBe('Tomás Reyes')
    expect(metadata.robots).toEqual({ index: false })
    reads.page.mockResolvedValue(FOUND)
    expect(await generateMetadata(args)).not.toHaveProperty('robots')
  })

  it('an unknown handle that did not move: a 404, titled for a writer, never indexed', async () => {
    reads.page.mockResolvedValue(null)
    reads.moved.mockResolvedValue(null)
    await expect(WriterPage(args)).rejects.toThrow('NEXT_NOT_FOUND')
    expect(await generateMetadata(args)).toEqual({
      title: { absolute: WRITER_NOT_FOUND_TITLE },
      robots: { index: false },
    })
  })

  it('an earlier handle redirects, and its metadata is never indexed', async () => {
    reads.page.mockResolvedValue(null)
    reads.moved.mockResolvedValue('/tomas-r?ref=share')
    await expect(WriterPage(args)).rejects.toThrow(
      'NEXT_REDIRECT /tomas-r?ref=share'
    )
    expect((await generateMetadata(args)).robots).toEqual({ index: false })
  })

  it.each(['_NEXT', '_Vercel'])(
    '%s, a framework word in another case, is a 404 with no read and no proxy answer needed',
    async (username) => {
      const request = {
        params: Promise.resolve({ username }),
        searchParams: Promise.resolve({}),
      }
      await expect(WriterPage(request)).rejects.toThrow('NEXT_NOT_FOUND')
      expect(reads.proxyMissing).not.toHaveBeenCalled()
      expect(reads.page).not.toHaveBeenCalled()
    }
  )

  it("the proxy's missing answer is a 404 with no read", async () => {
    reads.proxyMissing.mockResolvedValue(true)
    await expect(WriterPage(args)).rejects.toThrow('NEXT_NOT_FOUND')
    expect((await generateMetadata(args)).title).toEqual({
      absolute: WRITER_NOT_FOUND_TITLE,
    })
    expect(reads.page).not.toHaveBeenCalled()
  })

  it('a writer: their name as the title, indexed at their own address, read with the same list length as the page', async () => {
    reads.page.mockResolvedValue(FOUND)
    // A list grown past its first step: the title's read asks for as many.
    const grown = {
      params: args.params,
      searchParams: Promise.resolve({ ref: 'share', shown: '20' }),
    }
    expect(renderToStaticMarkup(await WriterPage(grown))).toContain(
      'Tomás Reyes'
    )
    const metadata = await generateMetadata(grown)
    expect(metadata.title).toBe('Tomás Reyes')
    expect(metadata.alternates).toEqual({ canonical: '/tomas' })
    expect(metadata.robots).toBeUndefined()
    const lengths = reads.page.mock.calls.map((call) => (call as unknown[])[1])
    expect(lengths.length).toBeGreaterThan(0)
    expect(new Set(lengths)).toEqual(new Set([20]))
  })
})
