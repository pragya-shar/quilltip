import { connect, createServer, type Server } from 'net'
import { afterEach, expect, it } from 'vitest'
import { listenOnFreePort } from './listen-on-free-port'

/**
 * listenOnFreePort (#742). With no host the server binds "::"; on macOS
 * another socket could still bind 127.0.0.1 on the same number, and a test
 * running at the same time then answered probes meant for this one ("Another
 * server already answers"). The helper holds 127.0.0.1 too where the system
 * leaves it free; on Linux the dual-stack "::" socket already takes it.
 */

const servers: Server[] = []
afterEach(async () => {
  for (const server of servers.splice(0))
    await new Promise((resolve) => server.close(resolve))
})

/** The error code of binding 127.0.0.1 on `port`, or "bound". */
function bindLoopback(port: number) {
  return new Promise<string>((resolve) => {
    const other = createServer()
    other.once('error', (error: NodeJS.ErrnoException) =>
      resolve(error.code ?? 'error')
    )
    other.listen(port, '127.0.0.1', () => other.close(() => resolve('bound')))
  })
}

it('with no host, no other socket can bind 127.0.0.1 on the port', async () => {
  const server = createServer()
  servers.push(server)
  const port = await listenOnFreePort(server)
  expect(await bindLoopback(port)).toBe('EADDRINUSE')
})

it('a connection to 127.0.0.1 on the port reaches the server', async () => {
  let reached = 0
  const server = createServer((socket) => {
    reached += 1
    socket.end('hello')
  })
  servers.push(server)
  const port = await listenOnFreePort(server)
  const reply = await new Promise<string>((resolve, reject) => {
    let text = ''
    const client = connect({ host: '127.0.0.1', port })
    client.on('data', (chunk) => (text += String(chunk)))
    client.on('end', () => resolve(text))
    client.on('error', reject)
  })
  expect(reply).toBe('hello')
  expect(reached).toBe(1)
})

it('closing the server frees the port on 127.0.0.1 again', async () => {
  const server = createServer()
  const port = await listenOnFreePort(server)
  await new Promise((resolve) => server.close(resolve))
  // The hold on 127.0.0.1 closes with the server; the test's timeout bounds
  // the wait for it.
  while ((await bindLoopback(port)) !== 'bound')
    await new Promise((resolve) => setTimeout(resolve, 20))
})

it('with a host, it binds that host and returns the port', async () => {
  const server = createServer()
  servers.push(server)
  const port = await listenOnFreePort(server, '127.0.0.1')
  expect(port).toBeGreaterThan(0)
  expect(await bindLoopback(port)).toBe('EADDRINUSE')
})
