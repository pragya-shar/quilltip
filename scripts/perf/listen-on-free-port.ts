import type { AddressInfo, Server } from 'net'

/**
 * For tests: binds `server` to a port the OS picks (port 0), on `host` or on
 * every interface, and returns that port. Nothing can take the port between
 * choosing and binding it. A failed bind rejects with the reason, so the test
 * fails with it instead of an unhandled error and a timeout.
 */
export function listenOnFreePort(server: Server, host?: string) {
  return new Promise<number>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, host, () => {
      server.off('error', reject)
      resolve((server.address() as AddressInfo).port)
    })
  })
}
