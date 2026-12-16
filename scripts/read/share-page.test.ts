import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// A shared line's page, rendered: the article view with the shared line
// handed to the island for the line engine to choose, the changed notice
// above the title, nothing chosen when the body is another text version,
// and one address per code.
const read = vi.hoisted(() => ({
  share: null as unknown,
  article: null as unknown,
  island: [] as Record<string, unknown>[],
}))
vi.mock('@/lib/share/readShare', () => ({
  readShare: async () => read.share,
}))
vi.mock('@/lib/seo/publicContent', () => ({
  getPublishedArticle: async () => read.article,
  proxyAnsweredMissing: async () => false,
}))
vi.mock('@/components/read/readNext', () => ({
  readNextBudget: () => 0,
  readNextFor: async () => [],
}))
vi.mock('@/components/read/tipState', () => ({
  articleTippable: async () => false,
  publicTipTerms: async () => undefined,
  articleWalletTippable: async () => null,
}))
// The unit config has no CSS pipeline.
vi.mock('@/components/read/read.css', () => ({}))
// The island is the client part; its props are what the page hands on.
vi.mock('@/components/read/ReaderIsland', () => ({
  ReaderIsland: (props: Record<string, unknown>) => {
    read.island.push(props)
    return null
  },
}))
vi.mock('@/components/read/ReadingProgress', () => ({
  ReadingProgress: () => null,
}))
vi.mock('next/headers', () => ({
  headers: async () => new Map([['x-nonce', 'n0nce']]),
}))
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND')
  },
  permanentRedirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`)
  },
  usePathname: () => '/',
  useRouter: () => ({ push: () => {}, back: () => {} }),
}))

const { default: SharePage } =
  await import('../../app/(app)/(public)/p/[code]/page')
const { SHARE_CHANGED_NOTICE } = await import('@/lib/share/landing')

const LINE = 'She wrote down every coin she ever gave away.'
const shareOf = (
  status: 'exact' | 'changed',
  contentVersion: number | undefined = 3
) => ({
  kind: 'found',
  resolved: {
    status,
    article: {
      id: 'a1',
      slug: 'the-ledger',
      title: 'The ledger',
      writerName: 'Tomás Reyes',
      href: '/tomas/the-ledger',
      ...(contentVersion === undefined ? {} : { contentVersion }),
    },
    passage:
      status === 'changed'
        ? null
        : {
            passageId: 'p1',
            sentenceStart: 0,
            sentenceEnd: 0,
            startOffset: 5,
            endOffset: 5 + LINE.length,
            text: LINE,
          },
  },
})
const ARTICLE = {
  _id: 'a1',
  slug: 'the-ledger',
  title: 'The ledger',
  excerpt: 'A ledger of small gifts.',
  contentVersion: 3,
  content: {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: `One. ${LINE}` }] },
    ],
  },
  coverImage: null,
  author: { name: 'Tomás Reyes', username: 'tomas' },
}
const render = async (code = 'abcd2345') =>
  renderToStaticMarkup(
    (await SharePage({ params: Promise.resolve({ code }) })) as never
  )

beforeEach(() => {
  read.article = ARTICLE
  read.island = []
})

describe("a shared line's page", () => {
  it('renders the article and hands the line to the island', async () => {
    read.share = shareOf('exact')
    const html = await render()
    expect(html).toContain('The ledger')
    expect(html).toContain(LINE)
    expect(html).not.toContain(SHARE_CHANGED_NOTICE)
    // Drawn in the HTML as the chosen line, and placed before paint by a
    // script right after the body, with the page's nonce.
    const mark = html.match(/<mark [^>]*id="read-shared-line"[^>]*>([^<]*)</)
    expect(mark?.[1]).toBe(LINE)
    expect(html).toMatch(
      /id="read-body"[\s\S]*<\/div><script nonce="n0nce">\(function\(\)\{[^<]*getElementById\('read-shared-line'\)/
    )
    expect(read.island.at(-1)!.landing).toEqual({
      startOffset: 5,
      endOffset: 5 + LINE.length,
      text: LINE,
    })
  })

  it('says the line changed above the title and chooses nothing', async () => {
    read.share = shareOf('changed')
    const html = await render()
    expect(html).toContain(SHARE_CHANGED_NOTICE)
    expect(html.indexOf(SHARE_CHANGED_NOTICE)).toBeLessThan(html.indexOf('<h1'))
    expect(read.island.at(-1)!.landing).toBeNull()
  })

  it('chooses nothing and says nothing when the body is another version', async () => {
    read.share = shareOf('exact', 2)
    const html = await render()
    expect(html).not.toContain(SHARE_CHANGED_NOTICE)
    expect(html).not.toContain('read-shared-line')
    expect(html).not.toContain('<script')
    expect(read.island.at(-1)!.landing).toBeNull()
  })

  it('trusts an answer with no version (an older deployment)', async () => {
    read.share = shareOf('exact', undefined)
    await render()
    expect(read.island.at(-1)!.landing).toMatchObject({ text: LINE })
  })

  it('sends another spelling of a code to its one address', async () => {
    read.share = shareOf('exact')
    await expect(render('ABCD2345')).rejects.toThrow('REDIRECT /p/abcd2345')
  })

  it('is not found for no share', async () => {
    read.share = { kind: 'missing' }
    await expect(render()).rejects.toThrow('NOT_FOUND')
  })
})
