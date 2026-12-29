// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Share beside Keep: one press opens the chosen line's Share sheet with
// the line, its writer and article, and the article's own link with the
// line's anchor as the fallback address.
const opened: { id: string; props: unknown }[] = []
vi.mock('@/shell/sheetStack', () => ({
  sheetStack: {
    open: (id: string, props: unknown) => {
      opened.push({ id, props })
      return true
    },
  },
}))

const { ShareLineButton } = await import('@/components/read/ShareLineButton')
const { SHARE_SHEET, SHARE_LINE_TITLE } =
  await import('@/components/read/shareLine')
const { sheets } = await import('@/shell/sheets/read')
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const article = {
  id: 'a1',
  slug: 'the-ledger',
  title: 'The ledger',
  href: '/tomas/the-ledger',
  tippable: true,
  version: { contentVersion: 3 },
  writer: {
    name: 'Tomás Reyes',
    firstName: 'Tomás',
    username: 'tomas',
    payTo: null,
  },
} as never
const line = {
  text: 'She wrote down every coin she ever gave away.',
  startOffset: 120,
  endOffset: 168,
  startContainerPath: '',
  endContainerPath: '',
  via: 'tap' as const,
  anchor: 's-3-1' as string | null,
}

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  opened.length = 0
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function pressShare(
  chosen: typeof line | (Omit<typeof line, 'anchor'> & { anchor: null }),
  of = article
) {
  act(() =>
    root.render(createElement(ShareLineButton, { article: of, line: chosen }))
  )
  const button = host.querySelector('button')!
  expect(button.getAttribute('aria-label')).toBe('Share')
  act(() => button.click())
}

describe('Share beside Keep', () => {
  it('opens the Share sheet with the line and the anchored fallback', () => {
    pressShare(line)
    expect(opened).toEqual([
      {
        id: SHARE_SHEET,
        props: {
          articleId: 'a1',
          contentVersion: 3,
          passage: {
            startOffset: 120,
            endOffset: 168,
            text: 'She wrote down every coin she ever gave away.',
          },
          writerName: 'Tomás Reyes',
          articleTitle: 'The ledger',
          fallbackHref: '/tomas/the-ledger#s-3-1',
        },
      },
    ])
  })

  it('falls back to the article itself when the line has no anchor', () => {
    pressShare({ ...line, anchor: null })
    expect((opened[0]!.props as { fallbackHref: string }).fallbackHref).toBe(
      '/tomas/the-ledger'
    )
  })

  it('says 0 for an article from before versions, never nothing', () => {
    pressShare(line, { ...(article as object), version: {} } as never)
    expect(
      (opened[0]!.props as { contentVersion?: number }).contentVersion
    ).toBe(0)
  })

  it('is a declared sheet of the read package, titled for a line', () => {
    const declared = sheets[SHARE_SHEET]
    expect(declared).toBeDefined()
    expect(declared!.title).toBe(SHARE_LINE_TITLE)
    expect(typeof declared!.load).toBe('function')
  })
})
