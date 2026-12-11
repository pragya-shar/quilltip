import { copyText } from '@/system/clipboard'
import { showToast } from '@/system/toast'

/** Call this inside the press when the address is ready. WebKit requires
 * a user gesture to open the share sheet or write to the clipboard. */
export async function shareReceiptLink(
  url: string,
  options: {
    text?: string
    onRefused?: (method: 'share' | 'copy') => void
  } = {}
): Promise<'shared' | 'cancelled' | 'refused'> {
  if (typeof navigator === 'undefined') return 'cancelled'
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share(
        options.text ? { url, text: options.text } : { url }
      )
      return 'shared'
    } catch (error) {
      if ((error as Error | null)?.name === 'AbortError') return 'cancelled'
      options.onRefused?.('share')
      return 'refused'
    }
  }
  if (await copyText(url)) {
    showToast({ tone: 'done', title: 'Link copied' })
    return 'shared'
  }
  options.onRefused?.('copy')
  return 'refused'
}
