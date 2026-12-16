// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { useScreenWakeLock } from '@/components/writer/sheets/useScreenWakeLock'

function Harness({ open }: { open: boolean }) {
  useScreenWakeLock(open)
  return null
}

function createHarness(request: () => Promise<unknown>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('navigator', { wakeLock: { request } })
  const root = createRoot(document.createElement('div'))
  const visibility = vi.spyOn(document, 'visibilityState', 'get')
  visibility.mockReturnValue('visible')
  return {
    show: (open: boolean) =>
      act(async () => root.render(createElement(Harness, { open }))),
    visibility: (value: DocumentVisibilityState) =>
      act(async () => {
        visibility.mockReturnValue(value)
        document.dispatchEvent(new Event('visibilitychange'))
      }),
    remove: () => act(() => root.unmount()),
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('releases on hiding and closing and requests again when visible', async () => {
  const first = { release: vi.fn().mockResolvedValue(undefined) }
  const second = { release: vi.fn().mockResolvedValue(undefined) }
  const request = vi.fn().mockResolvedValueOnce(first).mockResolvedValue(second)
  const sheet = createHarness(request)
  try {
    await sheet.show(true)
    expect(request).toHaveBeenCalledExactlyOnceWith('screen')
    await sheet.visibility('hidden')
    expect(first.release).toHaveBeenCalledOnce()
    await sheet.visibility('visible')
    expect(request.mock.calls).toEqual([['screen'], ['screen']])
    await sheet.show(false)
    expect(second.release).toHaveBeenCalledOnce()
    await sheet.visibility('hidden')
    await sheet.visibility('visible')
    expect(request).toHaveBeenCalledTimes(2)
  } finally {
    sheet.remove()
  }
})

test('releases a lock that arrives after close', async () => {
  const lock = { release: vi.fn().mockResolvedValue(undefined) }
  let acquired!: (value: typeof lock) => void
  const sheet = createHarness(
    () =>
      new Promise((resolve) => {
        acquired = resolve
      })
  )
  try {
    await sheet.show(true)
    await sheet.show(false)
    await act(async () => acquired(lock))
    expect(lock.release).toHaveBeenCalledOnce()
  } finally {
    sheet.remove()
  }
})
