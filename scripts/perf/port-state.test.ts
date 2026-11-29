import { createServer, type Server, type Socket } from 'net'
import { afterEach, expect, it } from 'vitest'
import { listenOnFreePort } from './listen-on-free-port'
import { portState, waitUntilGone } from './port-state'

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
