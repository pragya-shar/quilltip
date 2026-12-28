import { beforeEach, describe, expect, it, vi } from 'vitest'

// The link preview of a shared line's page, from `generateMetadata`, for
// each answer of the share read: the line quoted for exact, never for
// changed, and a not-found title for none.
const read = vi.hoisted(() => ({
  share: null as unknown,
  article: null as unknown,
}))
vi.mock('@/lib/share/readShare', () => ({
  readShare: async () => read.share,
}))
vi.mock('@/lib/seo/publicContent', () => ({
  getPublishedArticle: async () => read.article,
  proxyAnsweredMissing: async () => false,
}))
vi.mock('@/components/read/ArticleView', () => ({ ArticleView: () => null }))
vi.mock('@/components/read/readNext', () => ({
  readNextBudget: () => 0,
  readNextFor: async () => [],
  libraryNextFor: async () => null,
}))
vi.mock('@/components/read/tipState', () => ({
  articleTippable: async () => false,
  publicTipTerms: async () => undefined,
}))

const { generateMetadata } =
  await import('../../app/(app)/(public)/p/[code]/page')

const LINE = 'She wrote down every coin she ever gave away.'
const shareOf = (status: 'exact' | 'changed', id = 'a1') => ({
  kind: 'found',
  resolved: {
    status,
    article: {
      id,
      slug: 'the-ledger',
      title: 'The ledger',
      writerName: 'Tomás Reyes',
      href: '/tomas/the-ledger',
    },
    passage:
      status === 'changed'
        ? null
        : {
            passageId: 'p1',
            sentenceStart: 0,
            sentenceEnd: 0,
            startOffset: 0,
            endOffset: LINE.length,
            text: LINE,
          },
  },
})
const ARTICLE = {
  _id: 'a1',
  slug: 'the-ledger',
  title: 'The ledger',
  excerpt: 'A ledger of small gifts.',
  content: { type: 'doc', content: [] },
  coverImage: null,
  author: { name: 'Tomás Reyes', username: 'tomas' },
}
const meta = () =>
  generateMetadata({ params: Promise.resolve({ code: 'abcd2345' }) })

beforeEach(() => {
  read.article = ARTICLE
})

describe("a shared line's link preview", () => {
  it('quotes the line, points to this address and to the article as canonical', async () => {
    read.share = shareOf('exact')
    const m = await meta()
    expect(m.title).toBe('The ledger')
    expect(m.description).toBe(`“${LINE}”`)
    expect(m.openGraph).toMatchObject({
      title: 'The ledger',
      description: `“${LINE}”`,
      url: '/p/abcd2345',
    })
    expect(m.alternates?.canonical).toBe('/tomas/the-ledger')
  })

  it('asks not to be indexed for a line of a test article, and only then', async () => {
    read.share = shareOf('exact')
    expect(await meta()).not.toHaveProperty('robots')
    read.article = { ...ARTICLE, unlisted: true }
    const m = await meta()
    expect(m.title).toBe('The ledger')
    expect(m.robots).toEqual({ index: false })
  })

  it('quotes nothing when the line changed', async () => {
    read.share = shareOf('changed')
    const m = await meta()
    expect(JSON.stringify(m)).not.toContain('coin')
    expect(m.description).toBe('A ledger of small gifts.')
  })

  it.each(['exact', 'changed'] as const)(
    'strips directional controls from the %s card alt text',
    async (status) => {
      const share = shareOf(status)
      if (share.resolved.passage)
        share.resolved.passage.text = `\u202e${LINE}\u202c`
      read.share = share
      read.article = { ...ARTICLE, title: 'The \u2067ledger\u2069' }
      const m = await meta()
      const image = { alt: status === 'exact' ? LINE : 'The ledger' }
      expect(m.openGraph?.images).toMatchObject([image])
      expect(m.twitter?.images).toMatchObject([image])
    }
  )

  it('is a not-found page for no share, and for an article that is not the share’s', async () => {
    read.share = { kind: 'missing' }
    expect((await meta()).title).toBe('Page not found')
    read.share = shareOf('exact', 'another')
    expect((await meta()).title).toBe('Page not found')
    read.share = { kind: 'unreachable' }
    expect((await meta()).title).toBe('Article unavailable')
  })
})
