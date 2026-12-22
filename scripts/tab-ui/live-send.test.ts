/**
 * The older Tab screens' live send hands its `beforeSend` to the send
 * itself: the note and the setup check run with the signed hash before
 * anything leaves (lib/stellar/v2/tx.ts awaits it, and a throw sends
 * nothing).
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({ deps: [] as unknown[] }))
vi.mock('@/lib/stellar/v2/wallet-kit', () => ({ wallet: {} }))
vi.mock('@/lib/stellar/v2/config', () => ({
  v2Config: () => ({ tokenContractId: 'CTOKEN' }),
}))
vi.mock('@/lib/tab-ui/tab-calls', () => ({
  tabContractCall: (request: unknown) => ({ request }),
}))
vi.mock('@/lib/stellar/v2/tx', () => ({
  sendContractCall: async (deps: unknown) => {
    calls.deps.push(deps)
    return { status: 'sent', hash: 'aa' }
  },
}))

import { liveTabSend } from '@/lib/tab-ui/liveSend'

describe('the live Tab send', () => {
  it('passes its hook before the send, and the step reporter, to the send itself', async () => {
    const beforeSend = vi.fn(async () => {})
    const onStep = vi.fn()
    const server = {} as never
    await liveTabSend(
      () => server,
      {
        source: 'GREADER',
        tabContractId: 'CTAB',
        call: { method: 'register_key' },
      } as never,
      onStep,
      beforeSend
    )
    expect(calls.deps).toEqual([
      expect.objectContaining({
        server,
        beforeSend,
        onStep,
        contracts: { tab: 'CTAB', token: 'CTOKEN' },
      }),
    ])
  })

  it('is the send the live services use, with the hook passed on', () => {
    const source = readFileSync('hooks/tab/useLiveTabServices.ts', 'utf8')
    expect(source).toMatch(
      /send: \(request, onStep, beforeSend\) =>\s+liveTabSend\(rpcServer, request, onStep, beforeSend\)/
    )
  })
})
