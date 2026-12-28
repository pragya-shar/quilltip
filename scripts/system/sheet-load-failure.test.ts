// @vitest-environment happy-dom
import { act, createElement, useEffect, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  chunkUrl,
  classifyFailure,
  isChunkError,
  SHEET_RETRY_MS,
} from '@/shell/sheets/loadFailure'

// What a reader is told when a sheet's code does not arrive or its body
// fails (shell/sheets/loadFailure, SheetLoadBoundary). The real
// bundler's failures are checked on a production build
// (e2e/sheet-load.spec.ts).
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

function chunkError(path = '/_next/static/chunks/0abc.js') {
  const error = new Error(`Failed to load chunk ${path} from module 77661`)
  error.name = 'ChunkLoadError'
  return error
}

describe('sorting a failure', () => {
  const origin = 'https://quilltip.test'
  const answers = (status: number) => async () => status

  it('a body that threw is the body’s, whatever the connection', async () => {
    expect(
      await classifyFailure(chunkError(), { loadFailed: false, online: false })
    ).toBe('threw')
  })

  it('code that did not arrive offline is offline', async () => {
    const error = chunkError()
    expect(
      await classifyFailure(error, {
        loadFailed: true,
        online: false,
        origin,
        probe: answers(200),
      })
    ).toBe('offline')
  })

  it('code the server no longer has is gone: 404 and 410', async () => {
    const error = chunkError()
    for (const status of [404, 410])
      expect(
        await classifyFailure(error, {
          loadFailed: true,
          online: true,
          origin,
          probe: answers(status),
        })
      ).toBe('gone')
  })

  it('code the server still has, or no answer at all while online, is the connection', async () => {
    const error = chunkError()
    expect(
      await classifyFailure(error, {
        loadFailed: true,
        online: true,
        origin,
        probe: answers(200),
      })
    ).toBe('network')
    expect(
      await classifyFailure(error, {
        loadFailed: true,
        online: true,
        origin,
        probe: () => Promise.reject(new TypeError('Load failed')),
      })
    ).toBe('network')
  })

  it('asks for the file the bundler named, on this origin', async () => {
    const asked: string[] = []
    const probe = async (url: string) => {
      asked.push(url)
      return 404
    }
    await classifyFailure(chunkError('/_next/static/immutable/chunks/9z.js'), {
      loadFailed: true,
      online: true,
      origin,
      probe,
    })
    expect(asked).toEqual([`${origin}/_next/static/immutable/chunks/9z.js`])
    expect(
      chunkUrl(
        new Error('Failed to load chunk static/chunks/a.js from module 1'),
        origin
      )
    ).toBe(`${origin}/_next/static/chunks/a.js`)
    expect(
      chunkUrl(
        new TypeError(
          'Failed to fetch dynamically imported module: https://quilltip.test/x/DemoSheetBody-1.js'
        ),
        origin
      )
    ).toBe('https://quilltip.test/x/DemoSheetBody-1.js')
  })

  it('a load failure that names no file is the connection', async () => {
    expect(
      await classifyFailure(new Error('offline'), {
        loadFailed: true,
        online: true,
        origin,
        probe: answers(404),
      })
    ).toBe('network')
  })

  it('knows the bundlers’ and browsers’ words for code that did not arrive', () => {
    expect(isChunkError(chunkError())).toBe(true)
    expect(
      isChunkError(new TypeError('Importing a module script failed.'))
    ).toBe(true)
    expect(isChunkError(new Error('offline'))).toBe(false)
  })
})

describe('what the notice says', () => {
  let Boundary: typeof import('@/shell/sheets/SheetLoadBoundary')
  beforeAll(async () => {
    Boundary = await import('@/shell/sheets/SheetLoadBoundary')
  }, 60_000)
  let root: Root | null = null
  let host: HTMLDivElement
  afterEach(() => {
    act(() => root?.unmount())
    root = null
    host?.closest('dialog')?.remove()
    host?.remove()
  })

  /** A body that throws on its first render, or after it is on screen. */
  function Throws({ when }: { when: 'first' | 'later' }) {
    const [late, setLate] = useState(false)
    useEffect(() => {
      if (when === 'later') setLate(true)
    }, [when])
    if (when === 'first' || late) throw new Error('body')
    return createElement('p', null, 'Body')
  }

  async function draw(
    when: 'first' | 'later' | 'chunk' | 'offline',
    {
      afterSend = false,
      retryOnce = undefined as (() => boolean) | undefined,
      online = true,
      frame = 'none' as 'none' | 'dialog' | 'closing',
    } = {}
  ) {
    const retries: string[] = []
    let loadFailedTold = 0
    host = document.createElement('div')
    if (frame === 'none') document.body.append(host)
    else {
      // A sheet: its title, and the body's place; or one in its exit.
      const dialog = document.createElement('dialog')
      dialog.setAttribute('open', '')
      if (frame === 'closing') dialog.dataset.closing = ''
      const title = document.createElement('h2')
      title.dataset.modalTitle = ''
      title.tabIndex = -1
      title.textContent = 'Publish'
      dialog.append(title, host)
      document.body.append(dialog)
    }
    root = createRoot(host)
    const Harness = () => {
      const committed = useRef(false)
      const Child =
        when === 'chunk'
          ? () => {
              throw chunkError()
            }
          : when === 'offline'
            ? () => {
                throw new Error('offline')
              }
            : () => createElement(Throws, { when })
      return createElement(Boundary.SheetLoadBoundary, {
        onRetry: () => void retries.push('retry'),
        afterSend,
        loadFailed: () => when === 'chunk' || when === 'offline',
        onLoadFailed: () => {
          loadFailedTold += 1
        },
        ...(retryOnce ? { retryOnce } : {}),
        bodyCommitted: () => committed.current,
        children: [
          createElement(Child, { key: 'body' }),
          createElement(Boundary.BodyCommitted, {
            key: 'committed',
            onCommit: () => {
              committed.current = true
            },
          }),
        ],
      })
    }
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online)
    // The HEAD check for a named file: the server still has it.
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 200 }))
    await act(async () => {
      root!.render(createElement(Harness))
    })
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0))
    })
    fetch.mockRestore()
    quiet.mockRestore()
    onLine.mockRestore()
    return {
      text: host.textContent ?? '',
      error: host.querySelector('[data-error]')?.getAttribute('data-error'),
      retries,
      loadFailedTold,
    }
  }

  it('a body that threw before it was on screen: did not open, nothing sent', async () => {
    const { text, error } = await draw('first')
    expect(text).toContain('This part did not open')
    expect(text).toContain('Nothing was sent.')
    expect(error).toBe('threw:Error')
  })

  it('a body that threw after it was on screen claims nothing about sending', async () => {
    const { text } = await draw('later')
    expect(text).toContain('This part stopped working')
    expect(text).not.toContain('Nothing was sent')
    expect(text).not.toContain('did not open')
  })

  it('a receipt never says nothing was sent', async () => {
    const { text } = await draw('first', { afterSend: true })
    expect(text).toContain('This part did not open')
    expect(text).not.toContain('Nothing was sent')
  })

  it('code that did not arrive, online, that the server still has: the connection', async () => {
    const { text, error, loadFailedTold } = await draw('chunk')
    expect(text).toContain('This did not load')
    expect(text).toContain('Check your connection. Nothing was sent.')
    expect(error).toBe('network:ChunkLoadError')
    // The caller forgets the load, so the next open loads afresh.
    expect(loadFailedTold).toBe(1)
  })

  it('code that did not arrive, online, is tried once more by itself before any notice', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    let asked = 0
    // The harness's body fails again after the try: then the notice shows.
    const pending = draw('chunk', { retryOnce: () => ++asked === 1 })
    await vi.advanceTimersByTimeAsync(SHEET_RETRY_MS - 100)
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(host.textContent).not.toContain('did not load')
    await vi.advanceTimersByTimeAsync(200)
    vi.useRealTimers()
    const { retries } = await pending
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0))
    })
    expect(retries).toEqual(['retry'])
    expect(asked).toBe(2)
    expect(host.textContent).toContain('This did not load')
  })

  it('a sheet in its exit is not tried by itself: nothing draws in a closing sheet', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const pending = draw('chunk', { retryOnce: () => true, frame: 'closing' })
    await vi.advanceTimersByTimeAsync(SHEET_RETRY_MS + 100)
    vi.useRealTimers()
    const { retries } = await pending
    expect(retries).toEqual([])
  })

  it('back online, the try by itself keeps focus in the sheet: on its title', async () => {
    const { text, retries } = await draw('chunk', {
      online: false,
      frame: 'dialog',
    })
    expect(text).toContain('You’re offline')
    host.querySelector('button')!.focus()
    expect(document.activeElement?.textContent).toBe('Try again')
    // The body fails again after the try: its HEAD check stays local.
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 200 }))
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      await new Promise((done) => setTimeout(done, 0))
    })
    fetch.mockRestore()
    expect(retries).toEqual(['retry'])
    expect(document.activeElement?.hasAttribute('data-modal-title')).toBe(true)
  })

  it('back online in a sheet that is closing: no try', async () => {
    const { retries } = await draw('chunk', {
      online: false,
      frame: 'dialog',
    })
    host.closest('dialog')!.dataset.closing = ''
    // The body fails again after the try: its HEAD check stays local.
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 200 }))
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      await new Promise((done) => setTimeout(done, 0))
    })
    fetch.mockRestore()
    expect(retries).toEqual([])
  })

  it('a load that fails for another reason (a test fixture) is not tried by itself', async () => {
    let asked = 0
    const { text, retries } = await draw('offline', {
      retryOnce: () => ++asked === 1,
    })
    expect(asked).toBe(0)
    expect(retries).toEqual([])
    expect(text).toContain('This did not load')
  })
})

// The first-tip body and its services draw styles and money code: not
// needed to load the sheet.
vi.mock('@/components/newcomer/sheets/FirstTipBody', () => ({
  default: () => null,
}))
vi.mock('@/components/newcomer/services', () => ({
  servicesInstalled: () => false,
}))

describe('the first-tip sheet and its live bridge', () => {
  it('a bridge that does not load fails the sheet’s load; the next load fetches it again', async () => {
    const { loadFirstTipSheet } =
      await import('@/components/newcomer/sheets/FirstTipSheet')
    const Bridge = () => null
    let asked = 0
    const bridge = () => {
      asked += 1
      return asked === 1
        ? Promise.reject(chunkError())
        : Promise.resolve({ default: Bridge })
    }
    await expect(loadFirstTipSheet(bridge)).rejects.toThrow(
      'Failed to load chunk'
    )
    const loaded = await loadFirstTipSheet(bridge)
    expect(typeof loaded.default).toBe('function')
    expect(asked).toBe(2)
    // Loaded once, it is not asked for again.
    await loadFirstTipSheet(bridge)
    expect(asked).toBe(2)
  }, 60_000)
})
