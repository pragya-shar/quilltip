import { createServer, type Server, type Socket } from 'net'
import { afterEach, expect, it } from 'vitest'
import { listenOnFreePort } from './listen-on-free-port'
import { httpGet, portState, waitUntilGone } from './port-state'

/**
 * The tests' port probe (port-state.ts, #742). On macOS, fetch against a
 * server that resets each connection at once threw "setTypeOfService EINVAL"
 * from undici's socket handler, outside the fetch promise: 8 to 14 uncaught
 * errors per 600 probes in three forced runs. Vitest fails a run on any
 * uncaught error, so the reset case here also guards the probe against that.
 */

let server: Server | undefined
afterEach(() => {
  server?.close()
  server = undefined
})

async function serve(handler: (socket: Socket) => void) {
  server = createServer(handler)
  return listenOnFreePort(server, '127.0.0.1')
}

it('a server that resets each connection at once raises no error outside the probe', async () => {
  const port = await serve((socket) => socket.resetAndDestroy())
  const states = new Set<string>()
  for (let i = 0; i < 200; i++)
    for (const state of await Promise.all(
      Array.from({ length: 3 }, () => portState(port))
    ))
      states.add(state)
  // The connection opens before the reset ("listening"), or the reset comes
  // first ("unknown"); the port is never taken for gone.
  expect(states).toContain('listening')
  expect(
    [...states].filter((state) => state !== 'listening' && state !== 'unknown')
  ).toEqual([])
})

it('a listening port is "listening", a refused one "gone"', async () => {
  const port = await serve((socket) => socket.end())
  expect(await portState(port)).toBe('listening')
  await new Promise((resolve) => server!.close(resolve))
  server = undefined
  expect(await portState(port)).toBe('gone')
})

it('waitUntilGone returns once the server stops listening', async () => {
  const port = await serve((socket) => socket.end())
  const gone = waitUntilGone(port)
  setTimeout(() => {
    server?.close()
    server = undefined
  }, 300)
  await gone
  expect(await portState(port)).toBe('gone')
})

it('httpGet against a server that resets each connection: every probe is no answer, and nothing escapes', async () => {
  const port = await serve((socket) => socket.resetAndDestroy())
  const reasons = new Set<string>()
  for (let i = 0; i < 200; i++)
    for (const answer of await Promise.all(
      Array.from({ length: 3 }, () =>
        httpGet(`http://127.0.0.1:${port}/login`, 500)
      )
    ))
      reasons.add(answer.answered ? 'answered' : answer.reason)
  expect(reasons.has('answered')).toBe(false)
})

it('httpGet gives the status and body of an answer, and "no answer" past its limit', async () => {
  const answering = await serve((socket) =>
    socket.end('HTTP/1.1 404 Not Found\r\ncontent-length: 4\r\n\r\ngone')
  )
  expect(await httpGet(`http://127.0.0.1:${answering}/`, 500)).toEqual({
    answered: true,
    status: 404,
    body: 'gone',
  })
  server?.close()
  const silent = await serve(() => {})
  expect(await httpGet(`http://127.0.0.1:${silent}/`, 200)).toEqual({
    answered: false,
    reason: 'no answer in time',
  })
})

it('httpGet follows a redirect, as fetch does, and stops after five', async () => {
  const http = await import('http')
  const redirecting = http.createServer((request, response) => {
    if (request.url === '/login') {
      response.writeHead(307, { location: '/login/' })
      return response.end()
    }
    if (request.url === '/loop') {
      response.writeHead(302, { location: '/loop' })
      return response.end()
    }
    response.end('the page')
  })
  const port = await listenOnFreePort(redirecting, '127.0.0.1')
  try {
    expect(await httpGet(`http://127.0.0.1:${port}/login`, 1000)).toEqual({
      answered: true,
      status: 200,
      body: 'the page',
    })
    expect(await httpGet(`http://127.0.0.1:${port}/loop`, 1000)).toEqual({
      answered: false,
      reason: 'more than 5 redirects',
    })
  } finally {
    redirecting.close()
  }
})
