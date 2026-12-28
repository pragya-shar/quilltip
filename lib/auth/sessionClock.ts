import { sessionEnds, sessionEnd } from './sessionEnd'
import type { ConvexReactClient } from 'convex/react'

// Only fresh issues have a known relationship to the device clock. The
// SDK immediately refreshes a restored token after server confirmation.
export function freshDeadline(token: string, received: number) {
  try {
    const { iat, exp } = JSON.parse(
      atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))
    )
    if (Number.isSafeInteger(iat) && Number.isSafeInteger(exp) && exp > iat) {
      const skew = received - iat * 1000
      return exp * 1000 + skew + 10000
    }
  } catch {
    /* presentation only */
  }
  return null
}

let cancel: (() => void) | undefined
export function stopMonitoring() {
  cancel?.()
  cancel = undefined
}

export function monitorToken(token: string) {
  stopMonitoring()
  const deadline = freshDeadline(token, Date.now())
  if (deadline === null || typeof window === 'undefined') return
  let timer: number
  const check = () => {
    window.clearTimeout(timer)
    const left = deadline - Date.now()
    if (left <= 0) sessionEnds.overdue(token)
    else timer = window.setTimeout(check, Math.min(left, 2147483647))
  }
  const events = ['focus', 'online', 'pageshow']
  const onVisible = () => {
    if (document.visibilityState === 'visible') check()
  }
  for (const event of events) window.addEventListener(event, check, true)
  document.addEventListener('visibilitychange', onVisible)
  check()
  cancel = () => {
    sessionEnds.forgetDeadline(token)
    window.clearTimeout(timer)
    for (const event of events) window.removeEventListener(event, check, true)
    document.removeEventListener('visibilitychange', onVisible)
  }
}

// Paginated React readers use watchQuery per page. Intercept only those
// reads. Ordinary imperative queries still reject instead of hanging.
export function watchPages(
  client: Pick<ConvexReactClient, 'watchQuery'>,
  current: () => string | null
) {
  const watch = client.watchQuery.bind(client)
  client.watchQuery = (query, ...args) => {
    const result = watch(query, ...args)
    if (args[0] && 'paginationOpts' in args[0]) {
      const read = result.localQueryResult
      result.localQueryResult = () => {
        const pair = current()
        try {
          return read()
        } catch (error) {
          if (!pair || !sessionEnd(error)) throw error
          queueMicrotask(() => {
            if (current() === pair) sessionEnds.report(pair)
          })
          return undefined
        }
      }
    }
    return result
  }
}
