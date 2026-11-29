import { describe, expect, it } from 'vitest'

import { checkRpcCursor, classifyCursor } from '../chain/check-rpc-cursor'
import { LOCAL_PASSPHRASE, type DeployNetwork } from './deploy-v2/network'
import { NetworkGuardError } from '../lib/network-guard'

const NET: DeployNetwork = {
  operation: 'check-rpc-cursor',
  network: 'LOCAL',
  passphrase: LOCAL_PASSPHRASE,
  rpcUrl: 'http://localhost:8000/rpc',
  explorer: null,
}

const IDS = [
  '0000000001-0000000000',
  '0000000002-0000000000',
  '0000000003-0000000000',
  '0000000004-0000000000',
]

/** A fake RPC server; `inclusive` returns the cursor event again. */
function server(o: { inclusive: boolean; passphrase?: string }) {
  const calls: { method: string; params: unknown }[] = []
  const fetcher = (async (_url: string, init?: RequestInit) => {
    const { method, params } = JSON.parse(String(init?.body)) as {
      method: string
      params: { pagination?: { cursor?: string; limit?: number } }
    }
    calls.push({ method, params })
    const result =
      method === 'getNetwork'
        ? { passphrase: o.passphrase ?? LOCAL_PASSPHRASE }
        : method === 'getLatestLedger'
          ? { sequence: 5000 }
          : (() => {
              const cursor = params.pagination?.cursor
              const limit = params.pagination?.limit ?? 100
              const from = cursor
                ? IDS.indexOf(cursor) + (o.inclusive ? 0 : 1)
                : 0
              const events = IDS.slice(from, from + limit).map((id) => ({ id }))
              return { events, cursor: events[events.length - 1]?.id }
            })()
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }))
  }) as typeof fetch
  return { fetcher, calls }
}

describe('check-rpc-cursor', () => {
  it('tells an exclusive cursor from an inclusive one', async () => {
    const exclusive = await checkRpcCursor(
      NET,
      {},
      server({ inclusive: false }).fetcher
    )
    expect(exclusive.semantics).toBe('exclusive')
    expect(exclusive.afterCursor[0]).toBe(IDS[1])
    expect(exclusive.fullPageCursorIsLastEvent).toBe(true)

    const inclusive = await checkRpcCursor(
      NET,
      {},
      server({ inclusive: true }).fetcher
    )
    expect(inclusive.semantics).toBe('inclusive')
    expect(inclusive.afterCursor[0]).toBe(IDS[0])
  })

  it('reads only: it calls getNetwork, getLatestLedger and getEvents and nothing else', async () => {
    const fake = server({ inclusive: false })
    await checkRpcCursor(NET, { startLedger: 10 }, fake.fetcher)
    expect(fake.calls.map((c) => c.method)).toEqual([
      'getNetwork',
      'getLatestLedger',
      'getEvents',
      'getEvents',
    ])
    expect(fake.calls[3]!.params).toMatchObject({
      pagination: { cursor: IDS[0], limit: 2 },
    })
  })

  it('refuses a server that reports the mainnet passphrase before it reads events', async () => {
    const fake = server({
      inclusive: false,
      passphrase: 'Public Global Stellar Network ; September 2015',
    })
    const error = await checkRpcCursor(NET, {}, fake.fetcher).catch(
      (e: unknown) => e
    )
    expect(error).toBeInstanceOf(NetworkGuardError)
    expect(fake.calls.map((c) => c.method)).toEqual(['getNetwork'])
  })

  it('is unknown when the range holds fewer than two events', () => {
    expect(classifyCursor([IDS[0]!], [IDS[0]!])).toBe('unknown')
    expect(classifyCursor(IDS.slice(0, 2), [])).toBe('unknown')
    expect(classifyCursor(IDS.slice(0, 2), [IDS[3]!])).toBe('unknown')
  })
})
