import { copyText } from './clipboard'
import { showToast } from './toast'

export function shareLinkData(
  browser: Pick<Navigator, 'share' | 'canShare'>,
  url: string,
  text?: string,
  file?: File
): ShareData | null {
  if (typeof browser.share !== 'function') return null
  const files = file ? [file] : undefined
  return {
    url,
    ...(text ? { text } : {}),
    ...(files && browser.canShare?.({ files }) ? { files } : {}),
  }
}

/** Call this inside the press when the address is ready. WebKit requires
 * a user gesture to open the share sheet or write to the clipboard. */
export async function shareLink(
  url: string,
  options: {
    text?: string
    file?: File
    copiedTitle?: string
    onShareRefused?: () => void
    onCopyRefused?: () => void
  } = {}
): Promise<void> {
  if (typeof navigator === 'undefined') return
  const data = shareLinkData(navigator, url, options.text, options.file)
  if (data) {
    try {
      await navigator.share(data)
    } catch (error) {
      if ((error as Error | null)?.name !== 'AbortError')
        options.onShareRefused?.()
    }
    return
  }
  if (await copyText(url))
    showToast({ tone: 'done', title: options.copiedTitle ?? 'Link copied' })
  else options.onCopyRefused?.()
}
