import http from 'http'
import { connect } from 'net'

/**
 * Probes of local servers that may be dying, for the perf checks and their
 * tests (#742). On macOS, fetch to a server that resets the connection while
 * the request is written threw "setTypeOfService EINVAL" from undici's
 * socket handler, outside the fetch promise: 8 to 14 uncaught errors per 600
 * probes. Node's own http client raised none in 5400 probes of the same
 * server: the reset reaches its request's error handler (ECONNRESET, EPIPE).
 */

/**
 * Whether something listens on 127.0.0.1:`port`, asked with a
 * raw TCP connection, not an HTTP request. "listening" when the connection
 * opens, "gone" when it is refused, "unknown" for any other error or no
 * answer within `ms`. The socket has its own error handler and is always
 * destroyed, and no HTTP client runs on it, so a server that dies while it
 * is asked cannot raise an error outside this promise.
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
export async function waitUntilGone(
  port: number,
  onProbe?: (state: 'listening' | 'gone' | 'unknown') => void
) {
  for (;;) {
    const state = await portState(port)
    onProbe?.(state)
    if (state === 'gone') return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

/** What an HTTP GET got: the status and body, or no answer and why. */
export type HttpAnswer =
  | { answered: true; status: number; body: string }
  | { answered: false; reason: string }

/**
 * One GET with the http client (Node's, or Bun's under Bun), ended after
 * `ms`, every failure resolved here: a refusal, a reset while the request is
 * written or read, or no answer in time. Used where a fetch could meet a
 * dying server. Like fetch, it follows redirects (at most 5, inside the same
 * `ms`), so a page that redirects is read where it lands.
 */
export async function httpGet(url: string, ms: number): Promise<HttpAnswer> {
  const deadline = performance.now() + ms
  let target = url
  for (let hop = 0; ; hop++) {
    const left = hop === 0 ? ms : Math.round(deadline - performance.now())
    if (left <= 0) return { answered: false, reason: 'no answer in time' }
    const { answer, location } = await getOnce(target, left)
    const redirects =
      answer.answered &&
      [301, 302, 303, 307, 308].includes(answer.status) &&
      location !== undefined
    if (!redirects) return answer
    if (hop === 5) return { answered: false, reason: 'more than 5 redirects' }
    target = new URL(location, target).toString()
  }
}

/** One GET, with its Location header when it has one. */
function getOnce(
  url: string,
  ms: number
): Promise<{ answer: HttpAnswer; location?: string }> {
  return new Promise((resolve) => {
    let settled = false
    const done = (answer: HttpAnswer, location?: string) => {
      if (settled) return
      settled = true
      clearTimeout(limit)
      resolve({ answer, location })
    }
    // The limit is this timer, not only the request's `timeout` option: under
    // Bun, which runs the perf checks, an idle request never fired it.
    const limit = setTimeout(() => {
      done({ answered: false, reason: 'no answer in time' })
      request.destroy()
    }, ms)
    const request = http.request(url, { timeout: ms }, (response) => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk: string) => (body += chunk))
      response.on('end', () =>
        done(
          { answered: true, status: response.statusCode ?? 0, body },
          response.headers.location
        )
      )
      response.on('error', (error: NodeJS.ErrnoException) =>
        done({ answered: false, reason: error.code ?? error.message })
      )
    })
    request.on('timeout', () => request.destroy(new Error('no answer in time')))
    request.on('error', (error: NodeJS.ErrnoException) =>
      done({ answered: false, reason: error.code ?? error.message })
    )
    request.end()
  })
}
