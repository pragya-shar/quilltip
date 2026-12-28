// Read next under a text of the Quilltip Library: the next text of its list,
// before the articles people wrote, and only there.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('@/components/read/read.css', () => ({}))
vi.mock('@/components/read/ReaderIsland', () => ({ ReaderIsland: () => null }))
vi.mock('@/shell/PushedHeader', () => ({ PushedHeader: () => null }))
vi.mock('@/shell/PushedScreen', () => ({
  PushedScreen: ({ children }: { children: unknown }) => children,
}))
vi.mock('next/link', () => import('../../e2e/fixtures/system/link'))
/** The site's one answer: which texts can be opened. */
const library = vi.hoisted(() => ({
  texts: vi.fn<() => Promise<unknown>>(),
}))
vi.mock('@/lib/seo/publicContent', () => ({ getLibraryTexts: library.texts }))

import { ArticleView } from '@/components/read/ArticleView'
import { toReadArticle, type ReadNextItem } from '@/components/read/readModel'
import { libraryNextFor } from '@/components/read/readNext'
import type { ArticleCredit } from '@/convex/lib/articleCredit'
import {
  LIBRARY_TEXTS,
  sourceNameOf,
  type LibraryText,
} from '@/lib/library/texts'

beforeEach(() => {
  library.texts.mockReset().mockResolvedValue(LIBRARY_TEXTS)
})

const creditFor = (text: LibraryText): ArticleCredit => ({
  kind: 'library',
  author: text.author,
  work: text.work,
  book: text.book,
  year: text.year,
  shortened: text.shortened,
  sourceName: sourceNameOf(text.sourceUrl),
  sourceUrl: text.sourceUrl,
})
const HELLO: ReadNextItem = {
  id: 'hello',
  title: 'Hello',
  href: '/ama/hello',
  opening: 'What is this?',
}
/** Read next as it is drawn: each row's address and words, in order; null
 * with no such part on the page. */
async function nextOn(
  text: Pick<LibraryText, 'handle' | 'slug' | 'title'>,
  credit: ArticleCredit | null,
  readNext: ReadNextItem[]
) {
  const article = {
    _id: 'a1',
    slug: text.slug,
    title: text.title,
    author: { id: 'u1', name: 'Camila Nakamura', username: text.handle },
    ...(credit ? { credit } : {}),
  }
  const html = renderToStaticMarkup(
    createElement(ArticleView, {
      article: toReadArticle(article, Date.UTC(2026, 11, 28)),
      bodyHtml: '<p>Text.</p>',
      readNext,
      libraryNext: await libraryNextFor(article, 40),
    })
  )
  const part = html.split('aria-labelledby="read-next"')[1]
  if (!part) return null
  return part
    .split('<li')
    .slice(1)
    .map((row) => ({
      href: /href="([^"]*)"/.exec(row)![1],
      words: row
        .slice(row.indexOf('>') + 1)
        .split('</li>')[0]!
        .replace(/<[^>]*>/g, ' ')
        .replace(/&#x27;/g, "'")
        .replace(/\s+/g, ' ')
        .trim(),
    }))
}
const HELLO_ROW = { href: '/ama/hello', words: 'Hello What is this? Read more' }
const rowOf = (text: LibraryText) => ({
  href: `/${text.handle}/${text.slug}`,
  words: `${text.title} ${text.author} · ${text.year} Read more`,
})

const at = (index: number) => LIBRARY_TEXTS.at(index % LIBRARY_TEXTS.length)!

it('every text leads to the one after it, and the last to the first', async () => {
  const seen = new Set<string>()
  for (const [index, text] of LIBRARY_TEXTS.entries()) {
    const next = rowOf(at(index + 1))
    expect(await nextOn(text, creditFor(text), [HELLO]), text.slug).toEqual([
      next,
      HELLO_ROW,
    ])
    seen.add(next.href)
  }
  expect(seen.size).toBe(LIBRARY_TEXTS.length)
})

const [first, second] = LIBRARY_TEXTS as [LibraryText, LibraryText]

it('a text that was taken down is stepped over, wherever it stands', async () => {
  for (const [index, hidden] of LIBRARY_TEXTS.entries()) {
    library.texts.mockResolvedValue(LIBRARY_TEXTS.filter((t) => t !== hidden))
    const before = at(index - 1 + LIBRARY_TEXTS.length)
    expect(
      await nextOn(before, creditFor(before), [HELLO]),
      hidden.slug
    ).toEqual([rowOf(at(index + 1)), HELLO_ROW])
  }
  // More than one in a row, past the end of the list.
  library.texts.mockResolvedValue([at(2), at(3)])
  expect(await nextOn(at(3), creditFor(at(3)), [])).toEqual([rowOf(at(2))])
  // No other text is left: it never leads to itself.
  library.texts.mockResolvedValue([first])
  expect(await nextOn(first, creditFor(first), [])).toBeNull()
})

it('stands there also when there is no article to read next', async () => {
  expect(await nextOn(first, creditFor(first), [])).toEqual([rowOf(second)])
})

it('names the next text once, by its author, while its account is unmarked', async () => {
  const asArticle: ReadNextItem = {
    id: 'second',
    title: second.title,
    href: `/${second.handle}/${second.slug}`,
    opening: 'As an article.',
  }
  expect(await nextOn(first, creditFor(first), [asArticle, HELLO])).toEqual([
    rowOf(second),
    HELLO_ROW,
  ])
})

it('names no text while the Library is closed, or could not be asked in time', async () => {
  const late = () =>
    new Promise((resolve) => setTimeout(resolve, 200, [second]))
  for (const answer of [
    async () => null,
    async () => undefined,
    () => Promise.reject(new Error('the backend is away')),
    late,
  ]) {
    library.texts.mockImplementation(answer)
    expect(await nextOn(first, creditFor(first), [HELLO])).toEqual([HELLO_ROW])
    expect(await nextOn(first, creditFor(first), [])).toBeNull()
  }
  library.texts.mockClear()
  // No time left on this page: no question.
  const article = {
    slug: first.slug,
    author: { username: first.handle },
    credit: creditFor(first),
  }
  expect(await libraryNextFor(article, 0)).toBeNull()
  expect(library.texts).not.toHaveBeenCalled()
})

it('no other article leads to a text of the Library, or asks for one', async () => {
  const own = { handle: 'ama', slug: 'my-own', title: 'My own' }
  expect(await nextOn(own, null, [HELLO])).toEqual([HELLO_ROW])
  // Written to test the site, also at the address of a text.
  expect(await nextOn(own, { kind: 'sample' }, [HELLO])).toEqual([HELLO_ROW])
  expect(await nextOn(first, { kind: 'sample' }, [HELLO])).toEqual([HELLO_ROW])
  // Without its credit a text is an article like any other.
  expect(await nextOn(first, null, [HELLO])).toEqual([HELLO_ROW])
  expect(await nextOn(first, null, [])).toBeNull()
  expect(library.texts).not.toHaveBeenCalled()
  // An account that got another handle since: its text is not in the list.
  expect(
    await nextOn({ ...first, handle: 'renamed' }, creditFor(first), [HELLO])
  ).toEqual([HELLO_ROW])
})
