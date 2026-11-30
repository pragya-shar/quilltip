// @vitest-environment happy-dom
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { JSONContent } from '@tiptap/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createArticleLinkExtension } from '../../lib/tiptap/articleLink'
import {
  ARTICLE_LINK_REL,
  safeLinkHref,
} from '../../lib/tiptap/sanitizeReadingDoc'
import { readers, withDeployment, writingEditor } from './readers'

beforeEach(withDeployment)
afterEach(() => vi.unstubAllEnvs())

// A link as an older document may store it, a plain link, and a script link.
const stored = {
  href: 'https://example.com/a',
  target: '_self',
  rel: 'opener',
  class: 'x',
  title: 'kept out',
}
const doc: JSONContent = {
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: 'stored',
          marks: [{ type: 'link', attrs: stored }],
        },
        {
          type: 'text',
          text: ' plain',
          marks: [{ type: 'link', attrs: { href: 'https://example.com/b' } }],
        },
        {
          type: 'text',
          text: ' script',
          marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
        },
      ],
    },
  ],
}

function anchors(html: string) {
  const root = document.createElement('div')
  root.innerHTML = html
  return [...root.querySelectorAll('a')].map((a) => ({
    href: a.getAttribute('href'),
    target: a.getAttribute('target'),
    rel: a.getAttribute('rel'),
    class: a.getAttribute('class'),
    title: a.getAttribute('title'),
  }))
}

// Every article link: the address, the fixed rel, and nothing else. It opens
// in place (no target).
const fixed = (href: string) => ({
  href,
  target: null,
  rel: ARTICLE_LINK_REL,
  class: null,
  title: null,
})

describe('article links (#612)', () => {
  it('the fixed rel is "noopener noreferrer nofollow ugc"', () => {
    expect(ARTICLE_LINK_REL).toBe('noopener noreferrer nofollow ugc')
  })

  it.each([
    ['https://example.com/a', 'https://example.com/a'],
    [' https://example.com/x ', 'https://example.com/x'],
    ['http://example.com', 'http://example.com/'],
    ['mailto:a@example.test', 'mailto:a@example.test'],
    ['javascript:alert(1)', null],
    ['data:text/html,x', null],
  ])('a link to %j is kept as %j', (href, kept) => {
    expect(safeLinkHref(href)).toBe(kept)
  })

  it('passes openOnClick to the reading link extension as given', () => {
    expect(
      createArticleLinkExtension({ openOnClick: false }).options
    ).toMatchObject({ openOnClick: false })
    expect(
      createArticleLinkExtension({ openOnClick: true }).options
    ).toMatchObject({ openOnClick: true })
  })

  it.each(readers)(
    '%s renders the fixed rel, no stored attribute, and no script link',
    (_, render) => {
      const html = render(doc)
      expect(anchors(html)).toEqual([
        fixed('https://example.com/a'),
        fixed('https://example.com/b'),
      ])
      // The script link's words stay, as plain text.
      const root = document.createElement('div')
      root.innerHTML = html
      expect(root.textContent).toBe('stored plain script')
      expect(html).not.toContain('javascript:')
    }
  )

  it('the writing editor shows the fixed rel and no stored attribute, and empties a script address', () => {
    const { shown, saved } = writingEditor(doc)
    expect(anchors(shown)).toEqual([
      fixed('https://example.com/a'),
      fixed('https://example.com/b'),
      fixed(''),
    ])
    // A loaded draft keeps only each link's address; the reading form made
    // at publish leaves the script link out.
    expect(
      saved.content?.[0]?.content?.map((n) => n.marks?.[0]?.attrs)
    ).toEqual([
      { href: 'https://example.com/a' },
      { href: 'https://example.com/b' },
      { href: 'javascript:alert(1)' },
    ])
  })

  it('a pasted link keeps only its address, and a pasted script link is not a link', () => {
    const { shown, saved } = writingEditor(
      '<p><a href="https://example.com/c" target="_self" rel="opener" class="x" title="t">pasted</a> <a href="javascript:alert(1)">script</a></p>'
    )
    expect(saved.content?.[0]?.content?.[0]?.marks).toEqual([
      { type: 'link', attrs: { href: 'https://example.com/c' } },
    ])
    expect(saved.content?.[0]?.content?.slice(1)).toEqual([
      { type: 'text', text: ' script' },
    ])
    expect(anchors(shown)).toEqual([fixed('https://example.com/c')])
  })

  it('the reader takes its link mark from the shared extension, and the editor checks links by the reader rule', () => {
    const root = join(__dirname, '../..')
    const sources: string[] = []
    for (const dir of ['app', 'components', 'hooks', 'lib']) {
      for (const file of readdirSync(join(root, dir), { recursive: true })) {
        const path = join(dir, String(file))
        if (/\.(ts|tsx)$/.test(path)) sources.push(path)
      }
    }
    const importers = sources.filter((path) =>
      readFileSync(join(root, path), 'utf8').includes('@tiptap/extension-link')
    )
    expect(importers).toEqual(['lib/tiptap/articleLink.ts'])
    expect(
      readFileSync(join(root, 'lib/tiptap/readingExtensions.ts'), 'utf8')
    ).toContain('createArticleLinkExtension(')
    expect(
      readFileSync(join(root, 'lib/editor/extensions/readingNodes.ts'), 'utf8')
    ).toContain('safeLinkHref(')
  })
})
