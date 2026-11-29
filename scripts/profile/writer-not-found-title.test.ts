// @vitest-environment happy-dom
import { act, createElement, Fragment } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PAGE_NOT_FOUND_TITLE,
  WRITER_NOT_FOUND_TITLE,
} from '../../lib/seo/notFoundTitles'

// The screen's header and footer need the app's providers; they play no part
// in the page title.
vi.mock('@/components/layout/AppNavigation', () => ({ default: () => null }))
vi.mock('@/components/layout/SiteFooter', () => ({ SiteFooter: () => null }))
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: Record<string, unknown>) =>
    createElement('a', { href, ...rest }, children as never),
}))

const { AuthorNotFoundPage } =
  await import('../../components/profile/AuthorNotFoundPage')

/** The site 404's own title, rendered by React as the page metadata is. */
function SiteTitle({ text }: { text: string }) {
  return createElement('title', null, text)
}

let root: Root
let host: HTMLDivElement

function render(siteTitle: string, writerScreen: boolean) {
  act(() => {
    root.render(
      createElement(
        Fragment,
        null,
        createElement(SiteTitle, { text: siteTitle }),
        writerScreen
          ? createElement(AuthorNotFoundPage, { username: 'qzz-not-a-writer' })
          : null
      )
    )
  })
}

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

describe('the writer not-found screen names the page (#731)', () => {
  it('keeps its title when React updates the site title after it, and gives it back when it goes', () => {
    // The prerendered site 404, then the writer screen chosen in the browser.
    render(PAGE_NOT_FOUND_TITLE, false)
    expect(document.title).toBe(PAGE_NOT_FOUND_TITLE)
    render(PAGE_NOT_FOUND_TITLE, true)
    expect(document.title).toBe(WRITER_NOT_FOUND_TITLE)
    // Its own <title>, first in the head, beside the site's.
    expect(titles()).toEqual([WRITER_NOT_FOUND_TITLE, PAGE_NOT_FOUND_TITLE])

    // A later commit that writes the site's title (seen on the live site
    // after hydration: it put "Page not found" back) leaves the page title.
    const later = `${PAGE_NOT_FOUND_TITLE} (updated)`
    render(later, true)
    expect(titles()).toEqual([WRITER_NOT_FOUND_TITLE, later])
    expect(document.title).toBe(WRITER_NOT_FOUND_TITLE)

    // Without the screen, the site's title is the page title again.
    render(later, false)
    expect(titles()).toEqual([later])
    expect(document.title).toBe(later)
  })
})
