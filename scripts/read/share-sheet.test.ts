// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The Share sheet of a line: the code is asked for as it opens; Share and
// Copy link wait for it, show no spinner for the first 300 ms, and fall
// back to the article's own link with the line's anchor.
let created: {
  resolve: (value: { code: string }) => void
  reject: (error: Error) => void
  args: unknown
}[] = []
// The unit config has no CSS pipeline.
vi.mock('@/components/read/sheets/share.css', () => ({}))
vi.mock('convex/react', () => ({
  useMutation: () => (args: unknown) =>
    new Promise((resolve, reject) => created.push({ resolve, reject, args })),
}))

const { default: ShareLine } =
  await import('@/components/read/sheets/ShareLine')
const { shareLineText } = await import('@/components/read/shareLine')
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const props = {
  articleId: 'a1',
  passage: {
    startOffset: 120,
    endOffset: 168,
    text: 'She wrote down every coin she ever gave away.',
  },
  writerName: 'Tomás Reyes',
  articleTitle: 'The ledger',
  fallbackHref: '/tomas/the-ledger#s-3-1',
}
let root: Root
let host: HTMLDivElement
let shared: ShareData[]

function setShare(present: boolean) {
  Object.defineProperty(navigator, 'share', {
    configurable: true,
    value: present
      ? (data: ShareData) => {
          shared.push(data)
          return Promise.resolve()
        }
      : undefined,
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  created = []
  shared = []
  setShare(true)
  history.replaceState(null, '', '/tomas/the-ledger')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
  vi.useRealTimers()
})

const open = () =>
  act(() => root.render(createElement(ShareLine, { props, close: () => {} })))
const button = (name: string) =>
  [...host.querySelectorAll('button')].find((b) =>
    b.textContent?.includes(name)
  )!
const settle = async () => {
  await act(async () => {
    await Promise.resolve()
  })
}

describe('the Share sheet of a line', () => {
  it('asks for the code as it opens, with the chosen offsets', () => {
    open()
    expect(created).toHaveLength(1)
    expect(created[0]!.args).toEqual({
      articleId: 'a1',
      passage: { startOffset: 120, endOffset: 168 },
    })
    expect(host.textContent).toContain(
      '“She wrote down every coin she ever gave away.”'
    )
    expect(host.textContent).toContain('Tomás Reyes · The ledger')
    expect(host.textContent).toContain(
      'The link opens the article at this line.'
    )
  })

  it('waits for the code: busy at once, a spinner only after 300 ms', () => {
    open()
    const share = button('Share')
    expect(share.getAttribute('aria-disabled')).toBe('true')
    expect(share.getAttribute('aria-busy')).toBeNull()
    share.click()
    expect(shared).toEqual([])
    act(() => vi.advanceTimersByTime(300))
    expect(button('Share').getAttribute('aria-busy')).toBe('true')
  })

  it('shares /p/<code> with the line, from the press', async () => {
    open()
    created[0]!.resolve({ code: 'abcd2345' })
    await settle()
    act(() => button('Share').click())
    expect(shared).toEqual([
      {
        url: 'http://localhost:3000/p/abcd2345'.replace(
          'http://localhost:3000',
          location.origin
        ),
        text: shareLineText(props.passage.text, props.writerName),
      },
    ])
    expect(shared[0]).not.toHaveProperty('title')
  })

  it('shares the article link with the line’s anchor when no code comes', async () => {
    open()
    created[0]!.reject(new Error('offline'))
    await settle()
    act(() => button('Share').click())
    expect(shared[0]!.url).toBe(`${location.origin}/tomas/the-ledger#s-3-1`)
  })

  it('stops waiting after 1.5 s, with the same fallback', async () => {
    open()
    act(() => vi.advanceTimersByTime(1500))
    act(() => button('Share').click())
    expect(shared[0]!.url).toBe(`${location.origin}/tomas/the-ledger#s-3-1`)
    // A code that comes later changes nothing.
    created[0]!.resolve({ code: 'abcd2345' })
    await settle()
    act(() => button('Share').click())
    expect(shared[1]!.url).toBe(`${location.origin}/tomas/the-ledger#s-3-1`)
  })

  it('has Copy link alone, as the main button, without a share sheet', () => {
    setShare(false)
    open()
    expect(host.querySelectorAll('button')).toHaveLength(1)
    expect(button('Copy link').dataset.variant).toBe('primary')
  })

  it('never shares an address off the site, whatever the fallback says', async () => {
    for (const fallbackHref of [
      '//evil.example/x',
      '/\\evil.example/x',
      'javascript:alert(1)',
    ]) {
      act(() =>
        root.render(
          createElement(ShareLine, {
            props: { ...props, fallbackHref },
            close: () => {},
          })
        )
      )
      created.at(-1)!.reject(new Error('offline'))
      await settle()
      act(() => vi.advanceTimersByTime(1500))
      act(() => button('Share').click())
      expect(shared, fallbackHref).toEqual([])
      act(() => root.render(null))
    }
  })
})
