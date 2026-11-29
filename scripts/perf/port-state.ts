import { connect } from 'net'

/**
 * For tests: whether something listens on 127.0.0.1:`port`, asked with a
 * raw TCP connection, not an HTTP request. "listening" when the connection
 * opens, "gone" when it is refused, "unknown" for any other error or no
 * answer within `ms`. The socket has its own error handler and is always
 * destroyed, and no HTTP client runs on it, so a server that dies while it
 * is asked cannot raise an error outside this promise (#742: on macOS,
 * fetch to a dying server once threw "setTypeOfService EINVAL" from
 * undici's socket handler, past the fetch promise).
 */
export function portState(
  port: number,
  ms = 500
): Promise<'listening' | 'gone' | 'unknown'> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port })
    let settled = false
    const done = (state: 'listening' | 'gone' | 'unknown') => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      resolve(state)
    }
    const timer = setTimeout(() => done('unknown'), ms)
    socket.once('connect', () => done('listening'))
    socket.on('error', (error: NodeJS.ErrnoException) =>
      done(error.code === 'ECONNREFUSED' ? 'gone' : 'unknown')
    )
  })
}

/**
 * Waits until the port refuses connections: a stopped server left nothing on
 * it. No deadline of its own; the test's timeout bounds the wait.
 */
export async function waitUntilGone(port: number) {
  while ((await portState(port)) !== 'gone')
    await new Promise((resolve) => setTimeout(resolve, 100))
}
