import { createServer, type AddressInfo, type Server } from 'net'

/**
 * For tests: binds `server` to a port the OS picks (port 0), on `host` or on
 * every interface, and returns that port. Nothing can take the port between
 * choosing and binding it. A failed bind rejects with the reason, so the test
 * fails with it instead of an unhandled error and a timeout.
 *
 * With no host, `server` binds "::". On Linux that socket also takes the
 * IPv4 port (Node binds "::" dual-stack), but on macOS another socket can
 * still bind 127.0.0.1 on the same number, so a test running at the same
 * time could get it and answer the probes meant for this one (#742). There,
 * the port is also held on 127.0.0.1 until `server` closes, with each
 * connection there handed to `server`; a port someone already holds on
 * 127.0.0.1 is given up for another.
 */
export async function listenOnFreePort(server: Server, host?: string) {
  if (host !== undefined) return listen(server, 0, host)
  const guardNeeded = await anyAddressLeavesLoopbackFree()
  for (let attempt = 0; attempt < 20; attempt++) {
    const port = await listen(server, 0, undefined)
    if (!guardNeeded) return port
    // Connections to 127.0.0.1 reach the more specific listener, the guard:
    // hand each to `server`, so the port behaves as one server on every
    // interface, and errors on these sockets reach the server's handlers.
    const guard = createServer((socket) => server.emit('connection', socket))
    const held = await listen(guard, port, '127.0.0.1').then(
      () => true,
      () => false
    )
    if (held) {
      server.once('close', () => guard.close())
      return port
    }
    await new Promise((resolve) => server.close(resolve))
  }
  throw new Error('No port free on every interface after 20 tries')
}

function listen(server: Server, port: number, host: string | undefined) {
  return new Promise<number>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      resolve((server.address() as AddressInfo).port)
    })
  })
}

let loopbackFree: Promise<boolean> | undefined

/**
 * Whether this system lets 127.0.0.1 be bound on a port a "::" socket holds
 * (macOS: yes; Linux with Node's dual-stack "::": no). Asked once, on up to
 * three fresh ports: one free answer settles it. A refusal alone is not
 * proof, because another process can hold 127.0.0.1 on the very number the
 * "::" socket got (on this Mac, Claude Code's own listeners did, which once
 * made this answer "no" and left a test's port unheld).
 */
function anyAddressLeavesLoopbackFree() {
  loopbackFree ??= (async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const any = createServer()
      const probe = createServer()
      try {
        const port = await listen(any, 0, undefined)
        const free = await listen(probe, port, '127.0.0.1').then(
          () => true,
          () => false
        )
        if (free) return true
      } finally {
        probe.close()
        any.close()
      }
    }
    return false
  })()
  return loopbackFree
}
