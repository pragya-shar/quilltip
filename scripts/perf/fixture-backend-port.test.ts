import { describe, expect, it } from 'vitest'
import { busyPortMessage, holdersFromLsof } from './fixture-backend'

// What a check says when its stand-in backend's port is taken.
describe('a taken fixture backend port', () => {
  it('names each process lsof reports', () => {
    expect(holdersFromLsof('p4120\ncbun\np88\ncnode\n')).toEqual([
      'bun (pid 4120)',
      'node (pid 88)',
    ])
    expect(holdersFromLsof('')).toEqual([])
  })

  it('says who holds the port and which variables to set', () => {
    const message = busyPortMessage(3299, ['bun (pid 4120)'])
    expect(message).toContain(
      "The fixture backend's port 3299 is in use by bun (pid 4120)."
    )
    expect(message).toContain('NEXT_PUBLIC_CONVEX_URL=http://127.0.0.1:<port>')
    expect(message).toContain('PERF_CONVEX_PORT=<port>')
    expect(busyPortMessage(3299, [])).toContain('port 3299 is in use.')
  })
})
