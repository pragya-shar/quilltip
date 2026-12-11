import { copyText } from './clipboard'

export const SHARE_ATTEMPT_MS = 8000

/** A share may leave the page waiting for a platform answer indefinitely. */
export function shareDeadline(onExpired: () => void) {
  const until = Date.now() + SHARE_ATTEMPT_MS
  let active = true
  const end = () => {
    clearTimeout(timer)
    active = false
  }
  const expire = () => {
    if (!active) return
    end()
    onExpired()
  }
  const timer = setTimeout(expire, SHARE_ATTEMPT_MS)
  return {
    end,
    current() {
      if (Date.now() >= until) expire()
      return active
    },
  }
}

/** Call inside the press when the address is ready. WebKit requires the
 * gesture to open system share or write to the clipboard. */
export async function shareAddress(
  url: string,
  options: {
    text?: string
    title?: string
    copyOnRefusal?: boolean
    onRefused?: (method: 'share' | 'copy') => void
    canUseSelection?: () => boolean
  } = {}
): Promise<'shared' | 'copied' | 'cancelled' | 'refused'> {
  if (typeof navigator === 'undefined') return 'cancelled'
  if (typeof navigator.share === 'function') {
    try {
      const data: ShareData = { url }
      if (options.text) data.text = options.text
      if (options.title) data.title = options.title
      await navigator.share(data)
      return 'shared'
    } catch (error) {
      if ((error as Error | null)?.name === 'AbortError') return 'cancelled'
      if (!options.copyOnRefusal) {
        options.onRefused?.('share')
        return 'refused'
      }
      if (options.canUseSelection?.() === false) return 'refused'
    }
  }
  if (await copyText(url, options.canUseSelection)) return 'copied'
  options.onRefused?.('copy')
  return 'refused'
}
