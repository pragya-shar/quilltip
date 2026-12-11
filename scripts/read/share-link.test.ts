import { afterEach, expect, test, vi } from 'vitest'
import {
  shareAddress,
  shareDeadline,
  SHARE_ATTEMPT_MS,
} from '../../system/shareAttempt'
import { copyText } from '../../system/clipboard'

vi.mock('../../system/clipboard', () => ({ copyText: vi.fn() }))

const url = 'https://example.com/p/k7m2p9qa'
const text = '“On the water.” Yasmin Patel on Quilltip'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

test('sends the address and line text without a file', async () => {
  const share = vi.fn()
  vi.stubGlobal('navigator', { share, canShare: () => true })
  await expect(shareAddress(url, { text })).resolves.toBe('shared')
  expect(share).toHaveBeenCalledWith({ url, text })
  expect(copyText).not.toHaveBeenCalled()
})

test('copies the address when system share is unavailable', async () => {
  vi.stubGlobal('navigator', {})
  vi.mocked(copyText).mockResolvedValue(true)
  await expect(shareAddress(url)).resolves.toBe('copied')
  expect(copyText).toHaveBeenCalledWith(url, undefined)
})

test('reports a refused copy separately from a successful one', async () => {
  vi.stubGlobal('navigator', {})
  vi.mocked(copyText).mockResolvedValue(false)
  const onRefused = vi.fn()
  await expect(shareAddress(url, { onRefused })).resolves.toBe('refused')
  expect(copyText).toHaveBeenCalledWith(url, undefined)
  expect(onRefused).toHaveBeenCalledExactlyOnceWith('copy')
})

test.each(['NotAllowedError', 'AbortError'])(
  '%s only offers a retry when the system refused the share',
  async (name) => {
    vi.stubGlobal('navigator', {
      share: vi.fn().mockRejectedValue(new DOMException('', name)),
    })
    const onRefused = vi.fn()
    await expect(shareAddress(url, { onRefused })).resolves.toBe(
      name === 'AbortError' ? 'cancelled' : 'refused'
    )
    expect(onRefused).toHaveBeenCalledTimes(name === 'AbortError' ? 0 : 1)
  }
)

test.each([
  { copied: true, result: 'copied' },
  { copied: false, result: 'refused' },
] as const)(
  'a refused system share can fall back to copy ($result)',
  async ({ copied, result }) => {
    const share = vi
      .fn()
      .mockRejectedValue(new DOMException('', 'NotAllowedError'))
    vi.stubGlobal('navigator', { share })
    vi.mocked(copyText).mockResolvedValue(copied)
    const onRefused = vi.fn()
    await expect(
      shareAddress(url, {
        title: 'Yasmin Patel',
        copyOnRefusal: true,
        onRefused,
      })
    ).resolves.toBe(result)
    expect(share).toHaveBeenCalledExactlyOnceWith({
      url,
      title: 'Yasmin Patel',
    })
    expect(copyText).toHaveBeenCalledExactlyOnceWith(url, undefined)
    expect(onRefused.mock.calls).toEqual(copied ? [] : [['copy']])
  }
)

test('a cancellation or an ended attempt skips the copy fallback', async () => {
  const share = vi.fn()
  vi.stubGlobal('navigator', { share })
  share.mockRejectedValueOnce(new DOMException('', 'AbortError'))
  await expect(shareAddress(url, { copyOnRefusal: true })).resolves.toBe(
    'cancelled'
  )
  share.mockRejectedValueOnce(new DOMException('', 'NotAllowedError'))
  await expect(
    shareAddress(url, { copyOnRefusal: true, canUseSelection: () => false })
  ).resolves.toBe('refused')
  expect(copyText).not.toHaveBeenCalled()
})

test('an attempt expires once and ignores results after it ends', () => {
  vi.useFakeTimers()
  try {
    const expired = vi.fn()
    const attempt = shareDeadline(expired)
    vi.advanceTimersByTime(SHARE_ATTEMPT_MS - 1)
    expect(attempt.current()).toBe(true)
    vi.advanceTimersByTime(1)
    expect(attempt.current()).toBe(false)
    expect(expired).toHaveBeenCalledOnce()
    const ended = shareDeadline(expired)
    ended.end()
    vi.advanceTimersByTime(SHARE_ATTEMPT_MS)
    expect(ended.current()).toBe(false)
    expect(expired).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
  }
})
