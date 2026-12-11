import { copyText } from './clipboard'

export const SHARE_ATTEMPT_MS = 8000

/** Bound address preparation and copying, excluding the platform share UI. */
export function shareDeadline(onExpired: () => void) {
  let until = Date.now() + SHARE_ATTEMPT_MS
  let remaining = SHARE_ATTEMPT_MS
  let active = true
  let paused = false
  const end = () => {
    clearTimeout(timer)
    active = false
  }
  const expire = () => {
    if (!active) return
    end()
    onExpired()
  }
  let timer = setTimeout(expire, remaining)
  const current = () => {
    if (!paused && Date.now() >= until) expire()
    return active
  }
  return {
    end,
    current,
    pause() {
      if (!current()) return false
      remaining = Math.max(1, until - Date.now())
      paused = true
      clearTimeout(timer)
      return true
    },
    resume() {
      if (!active) return
      paused = false
      until = Date.now() + remaining
      timer = setTimeout(expire, remaining)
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
    deadline?: ReturnType<typeof shareDeadline>
  } = {}
): Promise<'shared' | 'copied' | 'cancelled' | 'refused'> {
  if (typeof navigator === 'undefined') return 'cancelled'
  if (typeof navigator.share === 'function') {
    if (options.deadline?.pause() === false) return 'refused'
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
      options.deadline?.resume()
    }
  }
  if (await copyText(url, options.canUseSelection)) return 'copied'
  options.onRefused?.('copy')
  return 'refused'
}
