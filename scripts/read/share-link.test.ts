import { afterEach, expect, test, vi } from 'vitest'
import { shareAddress, shareDeadline } from '../../system/shareAttempt'
import { copyText } from '../../system/clipboard'

vi.mock('../../system/clipboard', () => ({ copyText: vi.fn() }))

const url = 'https://example.com/p/k7m2p9qa'
const text = '“On the water.” Yasmin Patel on Quilltip'

afterEach(() => {
  vi.useRealTimers()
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
  const expired = vi.fn()
  const attempt = shareDeadline(expired)
  vi.advanceTimersByTime(7999)
  expect(attempt.current()).toBe(true)
  expect(expired).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(expired).toHaveBeenCalledOnce()
  expect(attempt.current()).toBe(false)
  const ended = shareDeadline(expired)
  ended.end()
  vi.advanceTimersByTime(8000)
  expect(ended.current()).toBe(false)
  expect(expired).toHaveBeenCalledOnce()
})

test('checks the deadline even before the timer callback runs', () => {
  vi.useFakeTimers()
  vi.setSystemTime(0)
  const expired = vi.fn()
  const attempt = shareDeadline(expired)
  vi.setSystemTime(7999)
  expect(attempt.current()).toBe(true)
  vi.setSystemTime(8000)
  expect(expired).not.toHaveBeenCalled()
  expect(attempt.current()).toBe(false)
  expect(expired).toHaveBeenCalledOnce()
})

test.each([
  { error: undefined, result: 'shared' },
  { error: 'AbortError', result: 'cancelled' },
  { error: 'NotAllowedError', result: 'refused' },
])('accepts $result after a long native share', async ({ error, result }) => {
  vi.useFakeTimers()
  const expired = vi.fn()
  const attempt = shareDeadline(expired)
  vi.advanceTimersByTime(7999)
  const native = Promise.withResolvers<void>()
  vi.stubGlobal('navigator', { share: () => native.promise })
  const sharing = shareAddress(url, { deadline: attempt })
  vi.advanceTimersByTime(60000)
  if (error) native.reject(new DOMException('', error))
  else native.resolve()
  await expect(sharing).resolves.toBe(result)
  expect(attempt.current()).toBe(true)
  expect(expired).not.toHaveBeenCalled()
  attempt.end()
})

test('a refused native share leaves only the unused time for clipboard', async () => {
  vi.useFakeTimers()
  const expired = vi.fn()
  const attempt = shareDeadline(expired)
  const native = Promise.withResolvers<void>()
  const copy = Promise.withResolvers<boolean>()
  vi.stubGlobal('navigator', { share: () => native.promise })
  vi.mocked(copyText).mockReturnValueOnce(copy.promise)
  vi.advanceTimersByTime(2500)
  const sharing = shareAddress(url, { deadline: attempt, copyOnRefusal: true })
  vi.advanceTimersByTime(60000)
  native.reject(new DOMException('', 'NotAllowedError'))
  await Promise.resolve()
  expect(copyText).toHaveBeenCalledOnce()
  vi.advanceTimersByTime(5499)
  expect(attempt.current()).toBe(true)
  vi.advanceTimersByTime(1)
  expect(expired).toHaveBeenCalledOnce()
  expect(attempt.current()).toBe(false)
  copy.resolve(false)
  await sharing
})
