import { createServer, type Server } from 'http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { listenOnFreePort } from './listen-on-free-port'
import { waitUntilStopped } from './prefetch-reads'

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
    const limit = vi.spyOn(AbortSignal, 'timeout')
    await waitUntilStopped(base)
    expect(probes).toBe(1)
    // The probe's own limit, which ends it: 1 s.
    expect(limit.mock.calls).toEqual([[1000]])
  }, 5000)

  it('ends at once when nothing listens', async () => {
    const base = await listen((_, response) => response.end())
    server!.close()
    server = undefined
    await expect(waitUntilStopped(base)).resolves.toBeUndefined()
  })

  it('fails when the old server keeps answering', async () => {
    const base = await listen((_, response) => response.end('still here'))
    await expect(waitUntilStopped(base, 3)).rejects.toThrow('still answers')
  })
})
