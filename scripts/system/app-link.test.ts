// @vitest-environment happy-dom
/**
 * The shell's AppLink (system/components/AppLink.tsx): a plain link, with
 * the caller's handlers, to a page a legacy layout serves; next/link with
 * the shell's prefetch rule for its own places and pages behind the route
 * check it serves; next/link when `replace` is set or the href cannot be
 * read.
 */
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

// next/link as a link that says it is one and writes down its props.
vi.mock('next/link', () => ({
  default: ({
    href,
    prefetch,
    replace,
    ...rest
  }: {
    href: string
    prefetch?: boolean
    replace?: boolean
  }) =>
    createElement('a', {
      ...rest,
      href,
      'data-next-link': '',
      'data-prefetch': String(prefetch),
      'data-replace': String(replace),
    }),
}))

const prefetch = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ prefetch }) }))

let AppLink: typeof import('@/system/components/AppLink').AppLink
beforeAll(async () => {
  // Writers' pages and /write are legacy; the rest is the shell's.
  vi.stubEnv(
    'NEXT_PUBLIC_LEGACY_ROUTES',
    JSON.stringify({ home: false, segments: ['write'], writer: true })
  )
  vi.resetModules()
  ;({ AppLink } = await import('@/system/components/AppLink'))
})

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  prefetch.mockClear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function draw(element: ReactElement): HTMLAnchorElement {
  act(() => root.render(element))
  return host.querySelector('a')!
}

it('a page a legacy layout serves is a plain link, and the caller handles the click first', () => {
  const calls: string[] = []
  for (const href of ['/tomas', '/write']) {
    const a = draw(
      createElement(
        AppLink,
        {
          href,
          onClick: (event) => {
            calls.push(`click ${href}`)
            event.preventDefault()
          },
          onFocus: () => calls.push(`focus ${href}`),
          className: 'qt-link',
        },
        'Read'
      )
    )
    expect(a.hasAttribute('data-next-link'), href).toBe(false)
    expect(a.getAttribute('href')).toBe(href)
    expect(a.className).toBe('qt-link')
    expect(a.textContent).toBe('Read')
    act(() => a.focus())
    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    act(() => {
      a.dispatchEvent(click)
    })
    // The caller's preventDefault holds: no page load.
    expect(click.defaultPrevented, href).toBe(true)
    // React keeps the same element across renders: let go of its focus.
    act(() => a.blur())
  }
  expect(calls).toEqual([
    'focus /tomas',
    'click /tomas',
    'focus /write',
    'click /write',
  ])
  // A legacy page is never prefetched.
  expect(prefetch).not.toHaveBeenCalled()
})

it("an article under a writer's handle is the shell's own page: next/link, no full load", () => {
  // Only /{handle} is the old layout's writer page; /{handle}/{slug} is the
  // new app's article view.
  for (const href of [
    '/tomas/ledger',
    '/tomas/ledger#s-2-0',
    '/tomas/ledger?x=1',
  ]) {
    const a = draw(createElement(AppLink, { href }, 'Read more'))
    expect(a.hasAttribute('data-next-link'), href).toBe(true)
    // Behind the proxy's route check: never prefetched, not even when the
    // pointer passes over it or it takes focus.
    expect(a.getAttribute('data-prefetch'), href).toBe('false')
    act(() => {
      a.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
      a.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
      a.focus()
    })
    act(() => a.blur())
  }
  expect(prefetch).not.toHaveBeenCalled()
})

it("the shell's own places stay next/link, prefetched as Next.js does", () => {
  for (const href of ['/', '/shelf', '/pocket']) {
    const a = draw(createElement(AppLink, { href }, 'Go'))
    expect(a.hasAttribute('data-next-link'), href).toBe(true)
    expect(a.getAttribute('data-prefetch'), href).toBe('undefined')
  }
})

it('replace keeps next/link, so the entry is replaced and not pushed', () => {
  const a = draw(
    createElement(AppLink, { href: '/tomas', replace: true }, 'Go')
  )
  expect(a.hasAttribute('data-next-link')).toBe(true)
  expect(a.getAttribute('data-replace')).toBe('true')
  expect(a.getAttribute('data-prefetch')).toBe('false')
})

it('an href the rule cannot read keeps next/link', () => {
  for (const href of [
    '#top',
    'notes',
    'https://example.com/tomas',
    '//example.com/tomas',
  ]) {
    const a = draw(createElement(AppLink, { href }, 'Go'))
    expect(a.hasAttribute('data-next-link'), href).toBe(true)
  }
})

it('`reload` makes a plain link to any address: a full page load', () => {
  const a = draw(
    createElement(AppLink, { href: '/signin', reload: true }, 'Sign in')
  )
  expect(a.getAttribute('href')).toBe('/signin')
  expect(a.hasAttribute('data-next-link')).toBe(false)
  expect(
    draw(createElement(AppLink, { href: '/signin' }, 'Sign in')).hasAttribute(
      'data-next-link'
    )
  ).toBe(true)
})
