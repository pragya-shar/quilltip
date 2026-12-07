// @vitest-environment happy-dom
import { act, createElement, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SheetBodyProps } from '@/shell/sheets/types'

// A declared sheet whose code arrives after the first open's wait
// (FIRST_OPEN_WAIT_MS): the body is drawn through its lazy component. When
// the sheet closes, the same body stays until the exit ends: it is never
// drawn afresh (a fresh body runs its opening effects again, and the
// first-tip sheet then put another view's words in a closing sheet). From
// the close, the closing sheet is out of the accessibility tree.
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const mounts: string[] = []
function Body({ close }: SheetBodyProps<unknown>) {
  useEffect(() => {
    mounts.push('mount')
    return () => void mounts.push('unmount')
  }, [])
  return createElement('button', { type: 'button', onClick: close }, 'Body')
}

let release: () => void = () => {}
vi.mock('@/shell/sheets/index', () => ({
  declaredSheet: (id: string) =>
    id === 'probe'
      ? {
          title: 'Probe',
          load: () =>
            new Promise<{ default: typeof Body }>((resolve) => {
              release = () => resolve({ default: Body })
            }),
        }
      : undefined,
}))

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  mounts.length = 0
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  act(() => vi.runAllTimers())
  vi.useRealTimers()
  document.body.replaceChildren()
})

async function draw(open: boolean) {
  const { LazySheet } = await import('@/shell/sheets/LazySheet')
  await act(async () => {
    root.render(
      createElement(LazySheet, {
        id: 'probe',
        open,
        onClose: () => {},
        props: null,
      })
    )
  })
}

describe('a lazily loaded sheet that closes', () => {
  it('keeps the body it drew through its exit, and leaves the accessibility tree at the close', async () => {
    await draw(true)
    // The first open waits, then draws its placeholder while the code loads.
    await act(async () => void vi.advanceTimersByTime(250))
    expect(mounts).toEqual([])
    await act(async () => release())
    await act(async () => void vi.advanceTimersByTime(0))
    expect(mounts).toEqual(['mount'])
    const dialog = document.querySelector('dialog')!
    expect(dialog.open).toBe(true)
    expect(dialog.inert).toBe(false)

    await draw(false)
    // The same body, not a new one.
    expect(mounts).toEqual(['mount'])
    // Closed: out of the accessibility tree while its exit plays.
    expect(dialog.inert).toBe(true)
  })

  it('opened again during its exit: back in the accessibility tree', async () => {
    await draw(true)
    await act(async () => void vi.advanceTimersByTime(250))
    await act(async () => release())
    await draw(false)
    await draw(true)
    const dialog = document.querySelector('dialog')!
    expect(dialog.open).toBe(true)
    expect(dialog.inert).toBe(false)
  })
})
