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

import { FEE_LIMIT, liveTabSend } from '@/lib/tab-ui/liveSend'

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

  // Money put in and a key turned on or off stop above the ceiling; money
  // taken out, the end of a withdrawal's wait and a collect go on at any fee.
  it.each([
    ['open_session', 'ceiling'],
    ['deposit', 'ceiling'],
    ['register_key', 'ceiling'],
    ['revoke_key', 'ceiling'],
    ['withdraw_start', 'any'],
    ['withdraw', 'any'],
    ['claim', 'any'],
  ] as const)(
    '%s: a network fee far above normal is met with %s',
    async (method, limit) => {
      calls.deps.length = 0
      await liveTabSend(
        () => ({}) as never,
        {
          source: 'GREADER',
          tabContractId: 'CTAB',
          // No deposit here waits for a withdrawal check.
          call: { method, amount: '0' },
        } as never,
        () => {}
      )
      expect(calls.deps).toEqual([expect.objectContaining({ feeLimit: limit })])
    }
  )

  it('names every Tab call', () => {
    expect(Object.keys(FEE_LIMIT).sort()).toEqual(
      [
        'claim',
        'deposit',
        'open_session',
        'register_key',
        'revoke_key',
        'withdraw',
        'withdraw_start',
      ].sort()
    )
  })
})
