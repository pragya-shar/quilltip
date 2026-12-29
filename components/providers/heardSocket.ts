import { onDevice } from '@/lib/convex/onDevice'

/**
 * Longer than the server is ever silent on a connection that lives: it
 * sends a ping every 15 seconds.
 *
 * Read from the device's clock (`Date.now`), which goes on while a phone
 * sleeps; the page's own clock (`performance.now`) can stand still then. A
 * clock set back hides a dead connection until Convex's own minute is over.
 * One set forward costs one new connection at the next press.
 */
const SILENT_MS = 20_000

/** With an action under way: Convex's own limit. An action ends with its
 * connection, so on a slow network one late ping must not end it. */
const SILENT_IN_ACTION_MS = 60_000

/**
 * The page's WebSocket, which sends nothing on a connection that died
 * unnoticed.
 *
 * A phone back from sleep, or on another network, can hold a connection
 * that is gone with no word of it. Convex's client looks at a silent one
 * only after a minute; until then a press waits for an answer that cannot
 * come. When a send fails, the same client closes the socket, connects
 * again at once and sends every open read and mutation again. So a send
 * with nothing heard for SILENT_MS fails here.
 *
 * `silent()`: whether nothing was heard for that long. A new connection is
 * heard when it opens, before anything is sent on it. `during()`: an action
 * that was sent, until its answer.
 */
export function heardSocket() {
  let heard = Infinity
  let actions = 0
  const silent = () =>
    Date.now() - heard > (actions ? SILENT_IN_ACTION_MS : SILENT_MS)
  const during = <T>(action: Promise<T>) => {
    actions += 1
    const end = () => {
      actions -= 1
    }
    action.then(end, end)
    return action
  }
  if (typeof WebSocket === 'undefined') return { silent, during }
  class HeardSocket extends WebSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols)
      const hear = () => {
        heard = Date.now()
      }
      this.addEventListener('open', hear)
      this.addEventListener('message', hear)
    }

    override send(data: Parameters<WebSocket['send']>[0]) {
      if (silent()) throw new Error('nothing heard from the server')
      const answer = typeof data === 'string' && onDevice.answer?.(data)
      if (!answer) return super.send(data)
      // The client notes a call after it has sent it. Given to the client
      // alone, never dispatched: `hear` must not take a word from this
      // device for a sign of the server. On a socket closed meanwhile the
      // call is answered at the next connection.
      queueMicrotask(() => {
        if (this.readyState === WebSocket.OPEN)
          this.onmessage?.(new MessageEvent('message', { data: answer }))
      })
    }
  }
  return { silent, during, Socket: HeardSocket }
}
