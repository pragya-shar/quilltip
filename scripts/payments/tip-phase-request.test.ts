/**
 * A tip's end keeps the request id its press sent (lib/payments/tip-machine.ts
 * `onJob`): a surface knows its own tip by it, also after a remount restores
 * a failed or unconfirmed phase.
 */
import { describe, expect, it } from 'vitest'
import { onJob } from '../../lib/payments/tip-machine'
import { tipAmount } from '../../lib/payments/money'
import type { TipPhase } from '../../lib/payments/types'

const amount = tipAmount(100)
const from: TipPhase[] = [
  { phase: 'sending', requestId: 'r-1', amount },
  { phase: 'checking', requestId: 'r-1', amount },
]

describe('the end of a tip keeps its press’s request id', () => {
  it('keeps an earlier tip separate even when its result is unknown', () => {
    const checking = {
      phase: 'checking',
      earlier: true,
      amount,
      requestId: 'previous',
    } as const
    expect(onJob(checking, { status: 'unconfirmed' })).toEqual({
      phase: 'unconfirmed',
      earlier: true,
      amount,
      requestId: 'previous',
    })
  })

  for (const phase of from) {
    it(`from ${phase.phase}: a confirmed refusal`, () => {
      expect(
        onJob(phase, { status: 'failed', code: 'TAB_STALE_PREPARE' })
      ).toEqual({
        phase: 'failed',
        code: 'TAB_STALE_PREPARE',
        amount,
        requestId: 'r-1',
      })
    })

    it(`from ${phase.phase}: could not be confirmed here`, () => {
      expect(onJob(phase, { status: 'unconfirmed' })).toEqual({
        phase: 'unconfirmed',
        amount,
        requestId: 'r-1',
      })
    })
  }
})
