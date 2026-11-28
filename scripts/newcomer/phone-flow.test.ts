import { beforeEach, describe, expect, it, vi } from 'vitest'
import { tipIntent } from '@/lib/auth/intent'
import { firstTip, firstTipWriter } from '@/shell/firstTip'
import type { TipIntent } from '@/components/newcomer/flow'
import { createPhoneFlow } from '@/components/newcomer/phoneFlow'
import {
  NewcomerError,
  type PhoneServices,
} from '@/components/newcomer/services'
import { lastUsableDay, shortDate } from '@/components/newcomer/shortDate'

const intent = tipIntent({
  path: '/tomas/ledger',
  articleId: 'a1',
  passage: { text: 'It is the line.', startOffset: 0, endOffset: 15 },
  amount: { cents: 100, display: '$1.00', short: '$1' },
  writer: 'Tomás Reyes',
}) as TipIntent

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
  const ui = { open: vi.fn(), close: vi.fn() }
  return { flow: createPhoneFlow({ services, ui }), services, ui, calls }
}

beforeEach(() => firstTipWriter.set({ phase: 'idle' }))

describe('this phone', () => {
  it('own money: one prompt from the tap, then the bar sends the pressed tip', async () => {
    let land!: () => void
    const s = setup({
      submitPhone: vi.fn(() => new Promise<void>((r) => (land = r))),
    })
    s.flow.open({ kind: 'own', intent })
    await tick()
    expect(s.flow.get()).toEqual({ name: 'ready', note: null })
    s.flow.approve()
    expect(s.services.approvePhone).toHaveBeenCalledTimes(1)
    await tick()
    expect(s.ui.close).toHaveBeenCalled()
    expect(firstTip.get()).toMatchObject({ phase: 'opening', detail: '' })
    land()
    await tick()
    expect(firstTip.get()).toMatchObject({
      phase: 'ready',
      amount: intent.amount,
      passage: intent.passage,
    })
    expect(s.calls).toEqual(['approvePhone'])
  })

  it('renewal never sends a tip', async () => {
    const s = setup()
    s.flow.open({ kind: 'renew', intent })
    await tick()
    s.flow.approve()
    await tick()
    await tick()
    expect(s.services.submitPhone).toHaveBeenCalled()
    expect(firstTip.get().phase).toBe('idle')
  })

  it('cancelled at the prompt: the same sheet, a plain note, a fresh request', async () => {
    const s = setup({
      approvePhone: vi.fn(() => Promise.reject(new NewcomerError('cancelled'))),
    })
    s.flow.open({ kind: 'own', intent })
    await tick()
    s.flow.approve()
    await tick()
    await tick()
    expect(s.flow.get()).toEqual({ name: 'ready', note: 'cancelled' })
    expect(s.services.preparePhone).toHaveBeenCalledTimes(2)
    expect(firstTip.get().phase).toBe('idle')
  })

  it('the approval did not land: the sheet comes back saying nothing was sent', async () => {
    const s = setup({
      submitPhone: vi.fn(() => Promise.reject(new NewcomerError('network'))),
    })
    s.flow.open({ kind: 'own', intent })
    await tick()
    s.flow.approve()
    await tick()
    await tick()
    expect(firstTip.get().phase).toBe('refused')
    expect(s.ui.open).toHaveBeenCalledWith(intent)
    expect(s.flow.get()).toEqual({ name: 'ready', note: 'network' })
  })

  it('no answer when it opened: the press asks again and makes no prompt', async () => {
    const preparePhone = vi
      .fn()
      .mockRejectedValueOnce(new NewcomerError('network'))
      .mockResolvedValueOnce({ request: 'r2' })
    const s = setup({ preparePhone })
    s.flow.open({ kind: 'own', intent })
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
