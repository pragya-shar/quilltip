// Read next under a text of the Quilltip Library: the next text of its list,
// before the articles people wrote, and only there.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

vi.mock('@/components/read/read.css', () => ({}))
vi.mock('@/components/read/ReaderIsland', () => ({ ReaderIsland: () => null }))
vi.mock('@/shell/PushedHeader', () => ({ PushedHeader: () => null }))
vi.mock('@/shell/PushedScreen', () => ({
  PushedScreen: ({ children }: { children: unknown }) => children,
}))
vi.mock('next/link', () => import('../../e2e/fixtures/system/link'))

import { ArticleView } from '@/components/read/ArticleView'
import { toReadArticle, type ReadNextItem } from '@/components/read/readModel'
import type { ArticleCredit } from '@/convex/lib/articleCredit'
import { nextLibraryText } from '@/lib/library/nextText'
import {
  LIBRARY_TEXTS,
  sourceNameOf,
  type LibraryText,
} from '@/lib/library/texts'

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
function nextOn(
  text: Pick<LibraryText, 'handle' | 'slug' | 'title'>,
  credit: ArticleCredit | null,
  readNext: ReadNextItem[]
) {
  const html = renderToStaticMarkup(
    createElement(ArticleView, {
      article: toReadArticle(
        {
          _id: 'a1',
          slug: text.slug,
          title: text.title,
          author: { id: 'u1', name: 'Camila Nakamura', username: text.handle },
          ...(credit ? { credit } : {}),
        },
        Date.UTC(2026, 11, 28)
      ),
      bodyHtml: '<p>Text.</p>',
      readNext,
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

it('every text leads to the one after it, and the last to the first', () => {
  LIBRARY_TEXTS.forEach((text, at) => {
    const next = LIBRARY_TEXTS[(at + 1) % LIBRARY_TEXTS.length]!
    expect(nextOn(text, creditFor(text), [HELLO]), text.slug).toEqual([
      rowOf(next),
      HELLO_ROW,
    ])
  })
  // One walk from the first passes all of them, and none leads to itself.
  const seen = new Set<string>()
  let text = LIBRARY_TEXTS[0]!
  while (!seen.has(text.slug)) {
    seen.add(text.slug)
    text = nextLibraryText(text.handle, text.slug)!
  }
  expect(seen.size).toBe(LIBRARY_TEXTS.length)
  expect(text).toBe(LIBRARY_TEXTS[0])
})

const [first, second] = LIBRARY_TEXTS as [LibraryText, LibraryText]

it('stands there also when there is no article to read next', () => {
  expect(nextOn(first, creditFor(first), [])).toEqual([rowOf(second)])
})

it('names the next text once, by its author, while its account is unmarked', () => {
  const asArticle: ReadNextItem = {
    id: 'second',
    title: second.title,
    href: `/${second.handle}/${second.slug}`,
    opening: 'As an article.',
  }
  expect(nextOn(first, creditFor(first), [asArticle, HELLO])).toEqual([
    rowOf(second),
    HELLO_ROW,
  ])
})

it('while the Library is closed, its texts have the list of any article', () => {
  // The credits are written and taken off together: no credit, no Library.
  for (const text of LIBRARY_TEXTS) {
    expect(nextOn(text, null, [HELLO]), text.slug).toEqual([HELLO_ROW])
    expect(nextOn(text, null, []), text.slug).toBeNull()
  }
})

it('no other article leads to a text of the Library', () => {
  const own = { handle: 'ama', slug: 'my-own', title: 'My own' }
  expect(nextOn(own, null, [HELLO])).toEqual([HELLO_ROW])
  // Written to test the site, also at the address of a text.
  expect(nextOn(own, { kind: 'sample' }, [HELLO])).toEqual([HELLO_ROW])
  expect(nextOn(first, { kind: 'sample' }, [HELLO])).toEqual([HELLO_ROW])
  // An account that got another handle since: its text is not in the list.
  expect(
    nextOn({ ...first, handle: 'renamed' }, creditFor(first), [HELLO])
  ).toEqual([HELLO_ROW])
})
