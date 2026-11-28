import { beforeEach, describe, expect, it, vi } from 'vitest'
import { firstTip, firstTipWriter } from '@/shell/firstTip'
import { createPhoneFlow } from '@/components/newcomer/phoneFlow'
import {
  NewcomerError,
  type PhoneServices,
} from '@/components/newcomer/services'
import { lastUsableDay, shortDate } from '@/components/newcomer/shortDate'

const tick = () => new Promise((r) => setTimeout(r, 0))

function setup(over: Partial<PhoneServices> = {}) {
  const calls: string[] = []
  const services: PhoneServices = {
    registerGiftKey: vi.fn(async () => ({ ok: true }) as const),
    preparePhone: vi.fn(async () => ({ request: 'r' })),
    approvePhone: vi.fn(() => {
      calls.push('approvePhone')
      return Promise.resolve({ signed: 's' })
    }),
    submitPhone: vi.fn(async () => {}),
    ...over,
  }
  const ui = { close: vi.fn() }
  return { flow: createPhoneFlow({ services, ui }), services, ui, calls }
}

beforeEach(() => firstTipWriter.set({ phase: 'idle' }))

describe('renewal on this phone', () => {
  it('one prompt from the tap; the sheet closes once the key lands, and no tip is sent', async () => {
    let land!: () => void
    const s = setup({
      submitPhone: vi.fn(() => new Promise<void>((r) => (land = r))),
    })
    s.flow.open()
    await tick()
    expect(s.flow.get()).toEqual({ name: 'ready', note: null })
    s.flow.approve()
    expect(s.services.approvePhone).toHaveBeenCalledTimes(1)
    await tick()
    expect(s.flow.get()).toEqual({ name: 'approving' })
    expect(s.ui.close).not.toHaveBeenCalled()
    land()
    await tick()
    expect(s.flow.get()).toEqual({ name: 'away' })
    expect(s.ui.close).toHaveBeenCalled()
    expect(firstTip.get().phase).toBe('idle')
    expect(s.calls).toEqual(['approvePhone'])
    expect(s.services.registerGiftKey).not.toHaveBeenCalled()
  })

  it('cancelled at the prompt: the same sheet, a plain note, a fresh request', async () => {
    const s = setup({
      approvePhone: vi.fn(() => Promise.reject(new NewcomerError('cancelled'))),
    })
    s.flow.open()
    await tick()
    s.flow.approve()
    await tick()
    await tick()
    expect(s.flow.get()).toEqual({ name: 'ready', note: 'cancelled' })
    expect(s.services.preparePhone).toHaveBeenCalledTimes(2)
    expect(firstTip.get().phase).toBe('idle')
  })

  it('the key did not land: the sheet stays and says nothing was sent', async () => {
    const s = setup({
      submitPhone: vi.fn(() => Promise.reject(new NewcomerError('network'))),
    })
    s.flow.open()
    await tick()
    s.flow.approve()
    await tick()
    await tick()
    expect(s.ui.close).not.toHaveBeenCalled()
    expect(s.flow.get()).toEqual({ name: 'ready', note: 'network' })
    expect(firstTip.get().phase).toBe('idle')
  })

  it('no answer when it opened: the press asks again and makes no prompt', async () => {
    const preparePhone = vi
      .fn()
      .mockRejectedValueOnce(new NewcomerError('network'))
      .mockResolvedValueOnce({ request: 'r2' })
    const s = setup({ preparePhone })
    s.flow.open()
    await tick()
    expect(s.flow.get()).toEqual({ name: 'ready', note: 'network' })
    s.flow.approve()
    expect(s.services.approvePhone).not.toHaveBeenCalled()
  })

  it('writes dates only, never a time', () => {
    expect(shortDate(Date.UTC(2026, 11, 11, 12))).toBe('Fri 11 Dec')
  })
})

describe('the date a reader is shown for a key', () => {
  it('is the last usable day: a 7-day key granted on Sat 28 Nov shows Fri 4 Dec', () => {
    const now = new Date(2026, 10, 28, 15, 0).getTime()
    const currentLedger = 1_000_000
    const day = lastUsableDay({
      validUntil: currentLedger + 7 * 17_280,
      currentLedger,
      now,
    })
    expect(shortDate(day)).toBe('Fri 4 Dec')
  })
})
