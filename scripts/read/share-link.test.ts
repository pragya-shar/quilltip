import { expect, test, vi } from 'vitest'
import { shareLinkData } from '../../system/shareLink'

const url = 'https://example.com/p/k7m2p9qa'
const text = '“On the water.” Yasmin Patel on Quilltip'
const file = new File([], 'quilltip-line.png', { type: 'image/png' })

test('includes the file and the link when the browser accepts the file', () => {
  const browser = { share: vi.fn(), canShare: vi.fn(() => true) }
  expect(shareLinkData(browser, url, text, file)).toEqual({
    url,
    text,
    files: [file],
  })
  expect(browser.canShare).toHaveBeenCalledWith({ files: [file] })
})

test('shares the link when the file is missing or unsupported', () => {
  const browser = { share: vi.fn(), canShare: vi.fn(() => false) }
  expect(shareLinkData(browser, url, text, file)).toEqual({ url, text })
  expect(shareLinkData(browser, url)).toEqual({ url })
  expect(browser.canShare).toHaveBeenCalledTimes(1)
})

test('selects the clipboard when the system share is unavailable', () => {
  const browser = {} as Navigator
  expect(shareLinkData(browser, url, text, file)).toBeNull()
})
