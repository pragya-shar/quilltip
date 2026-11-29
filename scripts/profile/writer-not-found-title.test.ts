// @vitest-environment happy-dom
import { act, createElement, Fragment, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PAGE_NOT_FOUND_TITLE,
  WRITER_NOT_FOUND_TITLE,
} from '../../lib/seo/notFoundTitles'

// The writer screen's header and footer need the app's providers; the title
// is NotFoundScreen's.
vi.mock('@/components/profile/AuthorNotFoundPage', () => ({
  AuthorNotFoundPage: ({ username }: { username: string }) =>
    createElement('h1', null, `No writer by that name: ${username}`),
}))

const { NotFoundScreen } = await import('../../components/error/NotFoundScreen')

/** The page metadata as Next renders it for the site 404: no title. */
function Metadata({ version }: { version: number }) {
  return createElement('meta', {
    name: 'robots',
    content: `noindex, v${version}`,
  })
}

/** The page a link leads to, with its own metadata title. */
const DESTINATION_TITLE = 'Articles · Quilltip'
function Destination() {
  return createElement(
    Fragment,
    null,
    createElement('title', null, DESTINATION_TITLE),
    createElement('h1', null, 'Articles')
  )
}

let root: Root
let host: HTMLDivElement

async function render(children: ReactNode) {
  await act(async () => {
    root.render(children)
  })
}

const siteNotFound = (version: number) =>
  createElement(
    Fragment,
    null,
    createElement(Metadata, { version }),
    createElement(NotFoundScreen, {
      fallback: createElement('h1', null, 'This page is missing.'),
    })
  )

const titles = () =>
  [...document.head.querySelectorAll('title')].map((t) => t.textContent)

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  document.head.innerHTML = ''
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('the site 404 has one page title (#731)', () => {
  it('an unknown writer: one "Writer not found" title, kept through a late metadata update, and the next page owns its title', async () => {
    window.history.replaceState(null, '', '/qzz-not-a-writer-0000')
    await render(siteNotFound(1))
    expect(host.querySelector('h1')?.textContent).toBe(
      'No writer by that name: qzz-not-a-writer-0000'
    )
    expect(titles()).toEqual([WRITER_NOT_FOUND_TITLE])
    expect(document.title).toBe(WRITER_NOT_FOUND_TITLE)

    // A late update of the page metadata (seen on the live site after
    // hydration) leaves the one title as it is.
    await render(siteNotFound(2))
    expect(
      document.head
        .querySelector('meta[name="robots"]')
        ?.getAttribute('content')
    ).toBe('noindex, v2')
    expect(titles()).toEqual([WRITER_NOT_FOUND_TITLE])
    expect(document.title).toBe(WRITER_NOT_FOUND_TITLE)

    // Navigating away: the 404's title goes, and the destination's is the
    // only one.
    window.history.replaceState(null, '', '/articles')
    await render(createElement(Destination))
    expect(titles()).toEqual([DESTINATION_TITLE])
    expect(document.title).toBe(DESTINATION_TITLE)
  })

  it('any other unknown address: one "Page not found" title', async () => {
    window.history.replaceState(null, '', '/qa-missing-route/deep/path')
    await render(siteNotFound(1))
    expect(host.querySelector('h1')?.textContent).toBe('This page is missing.')
    expect(titles()).toEqual([PAGE_NOT_FOUND_TITLE])
    expect(document.title).toBe(PAGE_NOT_FOUND_TITLE)
  })
})
