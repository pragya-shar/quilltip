// A text Quilltip put up itself: every place of its page and its previews
// names who wrote it, says who takes the tips, and never names the account it
// stands under.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const read = vi.hoisted(() => ({ article: null as unknown }))
vi.mock('@/components/read/read.css', () => ({}))
vi.mock('@/components/read/ReaderIsland', () => ({ ReaderIsland: () => null }))
vi.mock('@/shell/PushedHeader', async () => {
  const { createElement } = await import('react')
  return {
    PushedHeader: ({ title }: { title?: string }) =>
      createElement('div', { 'data-pushed-title': title }),
  }
})
vi.mock('@/shell/PushedScreen', async () => {
  const { createElement } = await import('react')
  return {
    PushedScreen: ({ children }: { children: unknown }) =>
      createElement('div', null, children as never),
  }
})
vi.mock('next/link', () => import('../../e2e/fixtures/system/link'))
vi.mock('@/lib/seo/publicContent', () => ({
  getPublishedArticle: async () => read.article,
  movedPublicPath: async () => null,
  proxyAnsweredMissing: async () => false,
  getLibraryTexts: async () => null,
}))
vi.mock('@/lib/share/readShare', () => ({
  readShare: async () => ({
    kind: 'found',
    resolved: {
      status: 'changed',
      article: { id: 'a1', slug: 'text', href: '/nakamura_camila/text' },
      passage: null,
    },
  }),
}))
vi.mock('@/components/read/tipState', () => ({}))

import { ArticleView } from '@/components/read/ArticleView'
import { islandArticle, toReadArticle } from '@/components/read/readModel'
import { shareLineText } from '@/components/read/shareLine'
import { WhoWrote } from '@/components/read/WhoWrote'
import { writtenBy } from '@/components/read/writtenBy'
import type { ArticleCredit } from '@/convex/lib/articleCredit'
import { LIBRARY_TEXTS, sourceNameOf } from '@/lib/library/texts'

const articlePage =
  await import('../../app/(app)/(public)/[username]/[slug]/page')
const sharePage = await import('../../app/(app)/(public)/p/[code]/page')

const library: ArticleCredit = {
  kind: 'library',
  author: 'Joseph Conrad',
  work: 'Landfalls and Departures',
  book: 'The Mirror of the Sea',
  year: 1905,
  shortened: true,
  sourceName: 'Wikisource',
  sourceUrl: 'https://en.wikisource.org/wiki/The_Mirror_of_the_Sea/Chapter_I',
}
const articleWith = (credit?: ArticleCredit) => ({
  _id: 'a1',
  slug: 'text',
  title: 'The title',
  excerpt: 'Some words.',
  // 1,500 words: 8 minutes.
  content: {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'word '.repeat(1500).trim() }],
      },
    ],
  },
  coverImage: null,
  publishedAt: Date.UTC(2026, 11, 9),
  author: {
    id: 'u1',
    name: 'Camila Nakamura',
    username: 'nakamura_camila',
    avatar: 'https://example.convex.cloud/api/storage/photo',
    stellarAddress: 'GPAYTO',
  },
  ...(credit ? { credit } : {}),
})
const page = (credit?: ArticleCredit) =>
  renderToStaticMarkup(
    createElement(ArticleView, {
      article: toReadArticle(articleWith(credit), Date.UTC(2026, 11, 27)),
      bodyHtml: '<p>Text.</p>',
      readNext: [],
      libraryNext: null,
    })
  )
/** What a reader sees or hears, in reading order. */
const words = (html: string) =>
  html
    .replace(/<script[\s\S]*?<\/script>/g, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, ' ')

describe('the page of a text in the public domain', () => {
  const html = page(library)

  it('names the author in the header, under the title and at the end', () => {
    expect(html).toContain('data-pushed-title="Joseph Conrad · The title"')
    expect(words(html).match(/Joseph Conrad/g)).toHaveLength(2)
  })
  it('says when it was written, whose list it is in, and what a tip does', () => {
    expect(words(html)).toContain('1905 · Quilltip Library · 8 min read')
    expect(words(html)).toContain(
      'This text is in the public domain. Tips go to Quilltip, not to the author. Shortened by Quilltip. Source: Wikisource'
    )
    expect(html).toContain(
      `href="${library.kind === 'library' && library.sourceUrl}"`
    )
  })
  it('leads to the Library, and never to the account it stands under', () => {
    expect(html.match(/href="\/library"/g)).toHaveLength(2)
    expect(html).not.toContain('href="/nakamura_camila"')
    expect(words(html)).not.toMatch(/Camila|Nakamura/)
    expect(html).not.toContain('api/storage/photo')
  })
  it('does not say that a whole text was shortened', () => {
    expect(words(page({ ...library, shortened: false }))).not.toContain(
      'Shortened'
    )
  })
})

describe('where a text was printed first', () => {
  const BODY = '<p>Text.</p>'
  const pageOf = ({
    author,
    work,
    book,
    year,
    shortened,
    sourceUrl,
  }: (typeof LIBRARY_TEXTS)[number]) =>
    page({
      kind: 'library',
      author,
      work,
      book,
      year,
      shortened,
      sourceName: sourceNameOf(sourceUrl),
      sourceUrl,
    })

  it('is said for the twelve texts that are older than their book', () => {
    expect(
      LIBRARY_TEXTS.flatMap(({ slug, firstPrint }) => (firstPrint ? slug : []))
    ).toEqual([
      'the-mowing-of-a-field',
      'the-snow-walkers',
      'on-running-after-one-s-hat',
      'a-piece-of-chalk',
      'landfalls-and-departures',
      'the-way-to-wealth',
      'on-being-idle',
      'the-rhythm-of-life',
      'what-children-read',
      'an-apology-for-idlers',
      'walking-tours',
      's-triplex',
    ])
  })
  it.each(LIBRARY_TEXTS)('$author, $title', (text) => {
    const said = words(pageOf(text))
    if (!text.firstPrint) return expect(said).not.toContain('First printed')
    // Under the text's last line and above the author's name.
    const [, below] = said.split(`Text. First printed in ${text.firstPrint}. `)
    expect(below).toContain(
      `${text.author} Read more from the Quilltip Library`
    )
    // The year of the print is the year the page gives under the title. An
    // almanac is for the next year: the year it was sold stands last.
    expect(Number(text.firstPrint.match(/\d{4}/g)!.at(-1))).toBe(text.year)
    expect(said).toContain(`${text.year} · Quilltip Library`)
  })
  it("stands outside the article's text, which stays as it was", () => {
    const [text] = LIBRARY_TEXTS.filter(({ firstPrint }) => firstPrint)
    const html = pageOf(text!)
    expect(html).toContain(
      `aria-label="Article text">${BODY}</div></div><p class="qt-read__credit">First printed in `
    )
  })
})

describe('the page of a sample piece', () => {
  const html = page({ kind: 'sample' })

  it('says what it is and who takes the tips, and names no person', () => {
    expect(html).toContain('data-pushed-title="Quilltip sample · The title"')
    expect(words(html)).toContain(
      'Quilltip sample Written to test Quilltip · 8 min read Tips go to Quilltip.'
    )
    expect(words(html)).not.toMatch(/Camila|Nakamura|public domain/)
    expect(html).not.toContain('href="/nakamura_camila"')
  })
})

describe('the page of an article its own account wrote', () => {
  it('is as it was: the writer, a link to their page, the day', () => {
    const html = page()
    expect(html).toContain('data-pushed-title="Camila Nakamura · The title"')
    expect(words(html)).toContain('Camila Nakamura 8 min read · Dec 9')
    expect(words(html)).toContain('Read more from Camila')
    expect(html.match(/href="\/nakamura_camila"/g)).toHaveLength(2)
    expect(words(html)).not.toContain('Tips go to')
  })
})

describe('what the tip bar gets', () => {
  const island = (credit?: ArticleCredit) =>
    islandArticle(toReadArticle(articleWith(credit)))

  it.each([
    [library, 'Joseph Conrad', true],
    [{ kind: 'sample' } as const, 'Quilltip sample', false],
  ])(
    '%j: Quilltip takes the tip, someone else wrote it',
    (credit, by, isOf) => {
      const { writer, credit: told } = island(credit)
      expect(writer.name).toBe('Quilltip')
      expect(writer.firstName).toBe('Quilltip')
      // The address a tip is signed to does not change.
      expect(writer.payTo).toBe('GPAYTO')
      // Nobody to follow.
      expect(writer.id).toBeNull()
      expect(told).toEqual({ by, library: isOf })
    }
  )
  it('has no credit for an article its own account wrote', () => {
    const own = island()
    expect(own).not.toHaveProperty('credit')
    expect(own.writer).toMatchObject({ id: 'u1', name: 'Camila Nakamura' })
  })
})

describe("the bar's sentence, before a stranger's first tip", () => {
  const said = (credit: ArticleCredit | undefined, line: boolean) =>
    renderToStaticMarkup(
      createElement(WhoWrote, {
        article: islandArticle(toReadArticle(articleWith(credit))),
        line,
      })
    )

  it.each([
    [true, 'line'],
    [false, 'article'],
  ])('says who wrote it and who is paid, chosen line: %s', (line, what) => {
    expect(words(said(library, line)).trim()).toBe(
      `Joseph Conrad wrote this ${what}. Tips go to Quilltip, not to the author.`
    )
  })
  it('says it in the words under the title', () => {
    expect(words(page(library))).toContain(
      'Tips go to Quilltip, not to the author.'
    )
  })
  it('is one sentence where nobody else is paid', () => {
    expect(said(undefined, true)).toBe(
      '<bdi>Camila Nakamura</bdi> wrote this line.'
    )
    expect(said({ kind: 'sample' }, true)).toBe('Written to test Quilltip.')
  })
})

describe('the words sent with a shared line', () => {
  it.each([
    [library, '“A line.” Joseph Conrad, Quilltip Library'],
    [{ kind: 'sample' } as const, '“A line.” Quilltip sample'],
    [undefined, '“A line.” Camila Nakamura on Quilltip'],
  ])('%j', (credit, sent) => {
    const article = islandArticle(toReadArticle(articleWith(credit)))
    expect(shareLineText('A line.', writtenBy(article), article.credit)).toBe(
      sent
    )
  })
})

describe('the link previews', () => {
  it.each([
    [library, 'Joseph Conrad'],
    [{ kind: 'sample' } as const, 'Quilltip sample'],
    [undefined, 'Camila Nakamura'],
  ])('%j: both addresses name who wrote it', async (credit, by) => {
    read.article = articleWith(credit)
    const previews = [
      await articlePage.generateMetadata({
        params: Promise.resolve({ username: 'nakamura_camila', slug: 'text' }),
        searchParams: Promise.resolve({}),
      }),
      await sharePage.generateMetadata({
        params: Promise.resolve({ code: 'abcd2345' }),
      }),
    ]
    for (const preview of previews) {
      expect(preview.authors).toEqual([{ name: by }])
      expect(preview.openGraph).toMatchObject({ authors: [by] })
      if (credit) expect(JSON.stringify(preview)).not.toContain('Camila')
    }
  })
})
