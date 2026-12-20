// The article's own links are the shell's: the writer's name, Read more and
// the end are AppLinks, so they move inside the app once their pages are
// the app's, and a writer's page is never prefetched.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/components/read/read.css', () => ({}))
vi.mock('@/components/read/ReaderIsland', () => ({ ReaderIsland: () => null }))
vi.mock('@/components/read/ReadingProgress', () => ({
  ReadingProgress: () => null,
}))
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
vi.mock('@/system/components/AppLink', async () => {
  const { createElement } = await import('react')
  return {
    AppLink: ({
      href,
      prefetch,
      className,
      children,
    }: {
      href: string
      prefetch?: false
      className?: string
      children: unknown
    }) =>
      createElement(
        'a',
        {
          href,
          className,
          'data-app-link': '',
          'data-prefetch': prefetch === false ? 'never' : 'rule',
        },
        children as never
      ),
  }
})

import { ArticleView } from '@/components/read/ArticleView'
import { toReadArticle } from '@/components/read/readModel'
import { ARTICLE } from '../../e2e/fixtures/read/article'

describe("the article's byline", () => {
  it("the writer's name is an AppLink to the writer's page, never prefetched", () => {
    const html = renderToStaticMarkup(
      createElement(ArticleView, {
        article: toReadArticle(ARTICLE as never, Date.UTC(2026, 10, 28)),
        bodyHtml: '<p>Text.</p>',
        readNext: [],
      })
    )
    const byline = html.match(/<a[^>]*class="qt-read__writer"[^>]*>/)?.[0]
    expect(byline).toBeDefined()
    expect(byline).toContain('data-app-link')
    expect(byline).toContain('data-prefetch="never"')
  })
})

describe("the article's header", () => {
  it('names the writer before the title, so a narrow header cuts the title, never the writer', () => {
    const html = renderToStaticMarkup(
      createElement(ArticleView, {
        article: toReadArticle(ARTICLE as never, Date.UTC(2026, 10, 28)),
        bodyHtml: '<p>Text.</p>',
        readNext: [],
      })
    )
    expect(html).toContain(
      `data-pushed-title="${ARTICLE.author.name} · ${ARTICLE.title}"`
    )
  })
})

describe("a shared line's page with no script", () => {
  const view = (placeShared?: { nonce?: string }) =>
    renderToStaticMarkup(
      createElement(ArticleView, {
        article: toReadArticle(ARTICLE as never, Date.UTC(2026, 10, 28)),
        bodyHtml: '<p><mark id="read-shared-line">Text.</mark></p>',
        readNext: [],
        placeShared,
      })
    )

  it('has a plain link to the line, between the byline and the text', () => {
    const html = view({})
    const jump = html.match(/<noscript>.*?<\/noscript>/)?.[0]
    expect(jump).toContain('href="#read-shared-line"')
    expect(jump).toContain('Go to the shared line')
    expect(html.indexOf('qt-read__byline')).toBeLessThan(html.indexOf(jump!))
    expect(html.indexOf(jump!)).toBeLessThan(html.indexOf('id="read-body"'))
  })

  it('an article page, or a share with no line in the text, has none', () => {
    expect(view()).not.toContain('<noscript>')
  })
})
