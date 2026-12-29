import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

// The writer route's page and its metadata answer one request: they must
// say the same thing about it. A handle that could not be looked up shows
// the readable fallback, and is never titled as a writer who does not exist.

const reads = vi.hoisted(() => ({
  page: vi.fn<() => Promise<unknown>>(),
  moved: vi.fn<() => Promise<string | null | undefined>>(),
  proxyMissing: vi.fn<() => Promise<boolean>>(async () => false),
  tippable: vi.fn<(id: string, limitMs: number) => Promise<boolean | null>>(
    async () => null
  ),
  terms: undefined as unknown,
  shown: null as unknown,
}))
vi.mock('@/lib/seo/publicContent', () => ({
  getWriterPage: reads.page,
  movedPublicPath: reads.moved,
  proxyAnsweredMissing: reads.proxyMissing,
}))
vi.mock('@/lib/seo/publicQuery', () => ({ publicQuery: async () => [] }))
vi.mock('@/components/read/tipState', () => ({
  articleTippable: reads.tippable,
  publicTipTerms: async () => reads.terms,
}))
vi.mock('@/components/writer/WriterView', () => ({
  WriterView: (props: { writer: { name: string } }) => {
    reads.shown = props
    return props.writer.name
  },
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
const { READ_LIMIT_MS } = await import('@/shell/public/boundedRead')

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

describe('the article that the writer’s page offers a tip for', () => {
  /** The page for a writer whose articles answer so, newest first. */
  const page = async (
    answers: (boolean | null)[],
    { more = false, sample = false } = {}
  ) => {
    reads.terms = { priceAt: 1 }
    reads.tippable.mockReset()
    reads.tippable.mockImplementation(
      async (id) => answers[Number(id.slice(1))]!
    )
    reads.page.mockResolvedValue({
      writer: { ...FOUND.writer, sample },
      articles: answers.map((_, at) => ({
        articleId: `a${at}`,
        slug: `article-${at}`,
        title: `Article ${at}`,
        href: `/tomas/article-${at}`,
        first: '',
        readMinutes: 1,
        publishedAt: 1,
        updatedAt: 1,
      })),
      more,
    })
    renderToStaticMarkup(await WriterPage(args))
    const { tipArticle, nothingToTip } = reads.shown as {
      tipArticle: { id: string } | null
      nothingToTip: boolean
    }
    return {
      tips: tipArticle?.id ?? null,
      nothingToTip,
      asked: reads.tippable.mock.calls.length,
    }
  }
  const NO = false
  const LATE = null

  it.each([
    ['the newest', [true, true, true, true], 'a0', 3],
    ['the next one', [NO, true, true, true], 'a1', 3],
    ['one after one that did not answer', [LATE, NO, true, true], 'a2', 3],
    ['the fourth, when the first three take none', [NO, NO, NO, true], 'a3', 4],
    [
      'the fourth, when a first one did not answer',
      [NO, LATE, NO, true],
      'a3',
      4,
    ],
  ])('is %s', async (_, answers, tips, asked) => {
    expect(await page(answers)).toEqual({ tips, asked, nothingToTip: false })
  })

  it('is none, said only when every published article is known to take none', async () => {
    for (const [answers, more, said] of [
      [[NO, NO], false, true],
      [[NO, NO, NO, NO, NO], false, true],
      [[NO, NO, NO], true, false],
      [[NO, LATE, NO], false, false],
      [[NO, NO, NO, LATE], false, false],
      // Past the articles that are asked for.
      [Array<boolean>(7).fill(NO), false, false],
    ] as const) {
      const out = await page([...answers], { more })
      expect(out, `${answers} ${more}`).toMatchObject({
        tips: null,
        nothingToTip: said,
      })
      expect(out.asked).toBe(Math.min(6, answers.length))
    }
  })

  it('asks again only with the time that is left, and not once it is up', async () => {
    vi.useFakeTimers()
    for (const [takes, asked, tips] of [
      [READ_LIMIT_MS, 3, null],
      [READ_LIMIT_MS - 400, 4, 'a3'],
    ] as const) {
      const limits: number[] = []
      const slow = page([NO, NO, NO, true])
      reads.tippable.mockImplementation(async (id, limitMs) => {
        limits.push(limitMs)
        if (id === 'a0') vi.advanceTimersByTime(takes)
        return id === 'a3'
      })
      expect(await slow).toEqual({ tips, asked, nothingToTip: false })
      expect(limits[0]).toBe(READ_LIMIT_MS)
      if (tips) expect(limits.at(-1)).toBe(400)
    }
    vi.useRealTimers()
  })

  it('is never asked for an account that Quilltip made', async () => {
    expect(await page([true], { sample: true })).toEqual({
      tips: null,
      asked: 0,
      nothingToTip: false,
    })
  })
})
