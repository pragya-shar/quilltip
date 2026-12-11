// @vitest-environment happy-dom
/**
 * A button-link that asks for `reload` is a plain link: a full page load,
 * never a navigation inside the app. Without it, the app's own link.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: unknown }) =>
    createElement('a', { href, 'data-in-app': '' }, children as never),
}))
vi.mock('@/shell/address', () => ({ noteLeaving: () => {} }))

const { Button } = await import('../../system/components/Button')

let root: Root
let host: HTMLElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('a button-link', () => {
  it('with reload: a plain link to its address', () => {
    act(() =>
      root.render(
        createElement(Button, {
          href: '/signin',
          reload: true,
          children: 'Sign in',
        })
      )
    )
    const link = host.querySelector('a')!
    expect(link.getAttribute('href')).toBe('/signin')
    expect(link.hasAttribute('data-in-app')).toBe(false)
  })

  it('without it: the app’s own link', () => {
    act(() =>
      root.render(
        createElement(Button, { href: '/signin', children: 'Sign in' })
      )
    )
    expect(host.querySelector('a')!.hasAttribute('data-in-app')).toBe(true)
  })
})
