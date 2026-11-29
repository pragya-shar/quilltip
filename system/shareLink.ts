import { copyText } from './clipboard'
import { showToast } from './toast'

/**
 * Shares an address that is ready (an article's, a writer page's): the
 * system share sheet where the browser has one, called inside the press;
 * else a copy, with the toast "Link copied". Call it straight from the
 * press handler, before any await, or WebKit refuses the share.
 */
export function shareLink(url: string): void {
  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function'
  ) {
    // A cancel or a refusal changes nothing.
    navigator.share({ url }).catch(() => {})
    return
  }
  void copyText(url).then((copied) => {
    if (copied) showToast({ tone: 'done', title: 'Link copied' })
  })
}
