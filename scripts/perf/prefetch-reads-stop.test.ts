import http, { createServer, type Server } from 'http'
import { createServer as createTcpServer } from 'net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { listenOnFreePort } from './listen-on-free-port'
import { STOP_PROBE_MS, waitUntilStopped } from './prefetch-reads'

/**
 * perf:prefetch-reads stops its app between engines (#630) and waits until
 * nothing answers. The wait must end however the old server behaves.
 */

let server: Server | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  server?.closeAllConnections()
  await new Promise((r) => server?.close(r) ?? r(undefined))
  server = undefined
})

async function listen(handler: Parameters<typeof createServer>[1]) {
  server = createServer(handler)
  return `http://127.0.0.1:${await listenOnFreePort(server, '127.0.0.1')}`
}

describe('waitUntilStopped', () => {
  it('ends when a server accepts the connection but never answers', async () => {
    // Each probe gives up after its own limit, so a server that never
    // answers counts as stopped after one probe; the wait does not probe it
    // again, or forever. The test's timeout bounds it.
    let probes = 0
    const base = await listen(() => {
      probes += 1 // Never answers.
    })
    const sent = vi.spyOn(http, 'request')
    await waitUntilStopped(base)
    expect(probes).toBe(1)
    // The probe's own limit, which ends it: 1 s.
    expect(STOP_PROBE_MS).toBe(1000)
    expect(sent.mock.calls.map((call) => call[1])).toEqual([
      { timeout: STOP_PROBE_MS },
    ])
  }, 5000)

  it('ends, with no error outside it, when the old server resets every connection', async () => {
    // A stopping server can reset the connection while the request is
    // written; fetch turned that into an uncaught error on macOS (#742).
    const resetting = createTcpServer((socket) => socket.resetAndDestroy())
    const port = await listenOnFreePort(resetting, '127.0.0.1')
    try {
      for (let i = 0; i < 200; i++)
        await waitUntilStopped(`http://127.0.0.1:${port}`)
    } finally {
      resetting.close()
    }
  }, 15_000)

  it('ends at once when nothing listens, with no GET sent', async () => {
    const base = await listen((_, response) => response.end())
    await new Promise((resolve) => server!.close(resolve))
    server = undefined
    // A refused connection is enough: no HTTP request is made.
    const sent = vi.spyOn(http, 'request')
    await expect(waitUntilStopped(base)).resolves.toBeUndefined()
    expect(sent).not.toHaveBeenCalled()
  })

  it('fails when the old server keeps answering', async () => {
    const base = await listen((_, response) => response.end('still here'))
    await expect(waitUntilStopped(base, 3)).rejects.toThrow('still answers')
  })
})
