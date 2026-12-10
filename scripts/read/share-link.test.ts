import { afterEach, expect, test, vi } from 'vitest'
import { shareReceiptLink } from '../../components/read/sheets/shareReceiptLink'
import { copyText } from '../../system/clipboard'
import { showToast } from '../../system/toast'

vi.mock('../../system/clipboard', () => ({ copyText: vi.fn() }))
vi.mock('../../system/toast', () => ({ showToast: vi.fn() }))

const url = 'https://example.com/p/k7m2p9qa'
const text = '“On the water.” Yasmin Patel on Quilltip'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

test('sends the address and line text without a file', async () => {
  const share = vi.fn()
  vi.stubGlobal('navigator', { share, canShare: () => true })
  await shareReceiptLink(url, { text })
  expect(share).toHaveBeenCalledWith({ url, text })
  expect(copyText).not.toHaveBeenCalled()
})

test('copies the address when system share is unavailable', async () => {
  vi.stubGlobal('navigator', {})
  vi.mocked(copyText).mockResolvedValue(true)
  await shareReceiptLink(url)
  expect(copyText).toHaveBeenCalledWith(url)
  expect(showToast).toHaveBeenCalledWith({ title: 'Link copied', tone: 'done' })
})

test('reports a refused copy without showing a success toast', async () => {
  vi.stubGlobal('navigator', {})
  vi.mocked(copyText).mockResolvedValue(false)
  const onRefused = vi.fn()
  await shareReceiptLink(url, { onRefused })
  expect(copyText).toHaveBeenCalledWith(url)
  expect(onRefused).toHaveBeenCalledExactlyOnceWith('copy')
  expect(showToast).not.toHaveBeenCalled()
})

test.each(['NotAllowedError', 'AbortError'])(
  '%s only offers a retry when the system refused the share',
  async (name) => {
    vi.stubGlobal('navigator', {
      share: vi.fn().mockRejectedValue(new DOMException('', name)),
    })
    const onRefused = vi.fn()
    await shareReceiptLink(url, { onRefused })
    expect(onRefused).toHaveBeenCalledTimes(name === 'AbortError' ? 0 : 1)
  }
)
