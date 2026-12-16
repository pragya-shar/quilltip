/**
 * Sign-out ends or waits for this page's key setups before it deletes the
 * device keys: a setup that sent nothing ends at once, and one whose
 * request may still land is waited for, a short while.
 */
import { describe, expect, it, vi } from 'vitest'

const world = vi.hoisted(() => ({
  steps: [] as string[],
  settle: (() => {}) as () => void,
}))
vi.mock('@/lib/addMoney/keyReservation', () => ({
  settleKeySetups: (waitMs: number) =>
    new Promise<string[]>((done) => {
      world.steps.push(`settle ${waitMs}`)
      world.settle = () => {
        world.steps.push('settled')
        done([])
      }
    }),
}))
vi.mock('@/lib/addMoney/forgetKeys', () => ({
  forgetDeviceKeys: async (contract: string) => {
    world.steps.push(`forget ${contract}`)
  },
}))
vi.mock('@/lib/stellar/v2/tab/config', () => ({
  tabConfig: () => ({ tabContractId: 'CTAB' }),
}))
vi.mock('@/lib/payments/signOutStop', () => ({ signOutStop: { run: vi.fn() } }))

import { SIGN_OUT_SETUP_WAIT_MS, forgetOnSignOut } from '@/lib/addMoney/signOut'

describe('sign-out and key setups', () => {
  it('deletes the device keys only after this page’s setups are ended or waited for', async () => {
    const done = forgetOnSignOut()
    await new Promise((r) => setTimeout(r, 0))
    expect(world.steps).toEqual([`settle ${SIGN_OUT_SETUP_WAIT_MS}`])
    world.settle()
    await done
    expect(world.steps).toEqual([
      `settle ${SIGN_OUT_SETUP_WAIT_MS}`,
      'settled',
      'forget CTAB',
    ])
  })
})
