// @vitest-environment happy-dom
/**
 * The editor's signed-out notice: on a page retired by an account change it
 * offers the page's own load, not a sign-in there; otherwise Sign in. Its
 * words and tone follow what this device really kept, and an account's
 * draft with nothing of it here says so.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ retired: false }))
vi.mock('convex/react', () => ({
  useConvex: () => ({ retired: h.retired }),
}))

const { SignedOutNotice } =
  await import('../../components/write/editor/SignedOutNotice')

let root: Root
let host: HTMLElement
beforeEach(() => {
  h.retired = false
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

const show = (props: Parameters<typeof SignedOutNotice>[0]) =>
  act(() => root.render(createElement(SignedOutNotice, props)))
const buttons = () =>
  [...host.querySelectorAll('button')].map((b) => b.textContent)
const notice = () => host.querySelector('.qt-notice')!

describe('the signed-out notice', () => {
  it('on a retired page: one action, the page’s own load', () => {
    h.retired = true
    const reload = vi
      .spyOn(window.location, 'reload')
      .mockImplementation(() => undefined)
    const onSignIn = vi.fn()
    show({ onSignIn })
    expect(buttons()).toEqual(['Load the page again'])
    act(() => host.querySelector('button')!.click())
    expect(reload).toHaveBeenCalledTimes(1)
    expect(onSignIn).not.toHaveBeenCalled()
  })

  it('on a page still in use: Sign in, with the words kept here', () => {
    const onSignIn = vi.fn()
    show({ onSignIn })
    expect(buttons()).toEqual(['Sign in'])
    act(() => host.querySelector('button')!.click())
    expect(onSignIn).toHaveBeenCalledTimes(1)
    expect(notice().getAttribute('data-tone')).toBe('info')
    expect(host.textContent).toContain('Your words are kept.')
  })

  it('words this device could not keep: said as a failure, not as kept', () => {
    show({ onSignIn: () => {}, notSaved: 'Not saved on this device.' })
    expect(notice().getAttribute('data-tone')).toBe('failure')
    expect(host.textContent).toContain('Not saved on this device.')
    expect(host.textContent).not.toContain('Your words are kept.')
  })

  it('an account’s draft with nothing of it here: sign in to open it', () => {
    show({ onSignIn: () => {}, inAccount: true })
    expect(buttons()).toEqual(['Sign in'])
    expect(host.textContent).toContain(
      'This draft is in an account. Sign in to open it.'
    )
    expect(host.textContent).not.toContain('Your words are kept.')
  })
})
