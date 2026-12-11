import { afterEach, expect, test, vi } from 'vitest'
import { shareReceiptLink } from '../../components/read/sheets/shareReceiptLink'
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
  await expect(shareReceiptLink(url, { text })).resolves.toBe('shared')
  expect(share).toHaveBeenCalledWith({ url, text })
  expect(copyText).not.toHaveBeenCalled()
})

test('copies the address when system share is unavailable', async () => {
  vi.stubGlobal('navigator', {})
  vi.mocked(copyText).mockResolvedValue(true)
  await expect(shareReceiptLink(url)).resolves.toBe('copied')
  expect(copyText).toHaveBeenCalledWith(url, undefined)
})

test('reports a refused copy separately from a successful one', async () => {
  vi.stubGlobal('navigator', {})
  vi.mocked(copyText).mockResolvedValue(false)
  const onRefused = vi.fn()
  await expect(shareReceiptLink(url, { onRefused })).resolves.toBe('refused')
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
    await expect(shareReceiptLink(url, { onRefused })).resolves.toBe(
      name === 'AbortError' ? 'cancelled' : 'refused'
    )
    expect(onRefused).toHaveBeenCalledTimes(name === 'AbortError' ? 0 : 1)
  }
)
