import { copyText } from './clipboard'
import { showToast } from './toast'

/** Call this inside the press when the address is ready. WebKit requires
 * a user gesture to open the share sheet or write to the clipboard. */
export async function shareLink(
  url: string,
  options: {
    text?: string
    copiedTitle?: string
    onRefused?: (method: 'share' | 'copy') => void
  } = {}
): Promise<void> {
  if (typeof navigator === 'undefined') return
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share(
        options.text ? { url, text: options.text } : { url }
      )
    } catch (error) {
      if ((error as Error | null)?.name !== 'AbortError')
        options.onRefused?.('share')
    }
    return
  }
  if (await copyText(url))
    showToast({ tone: 'done', title: options.copiedTitle ?? 'Link copied' })
  else options.onRefused?.('copy')
}
