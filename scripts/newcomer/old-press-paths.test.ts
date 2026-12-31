import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tipIntent } from '@/lib/auth/intent'
import { READY_WAIT_MS, firstTip, firstTipWriter } from '@/shell/firstTip'
import { createFlow, type TipIntent } from '@/components/newcomer/flow'
import {
  NewcomerError,
  installNewcomerServices,
  type NewcomerServices,
} from '@/components/newcomer/services'
import { tabLock } from '@/components/newcomer/tabLock'
import {
  resetKeyAsks,
  tipFromPracticeHere,
} from '@/components/newcomer/practiceHere'
import { FIRST_TIP_FOR_MS } from '@/lib/payments/firstTipRequest'
import { leftTips } from '@/lib/payments/leftTips'
import { tokenNames } from '../payments/sessionToken'

const one = tipIntent({
  path: '/tomas/ledger',
  articleId: 'a1',
  passage: { text: 'Line one.', startOffset: 0, endOffset: 9 },
  amount: { cents: 100, display: '$1.00', short: '$1' },
  writer: 'Tomás Reyes',
}) as TipIntent
const gift = { cents: 500, display: '$5.00', short: '$5' }
const MIN = 60_000
const prepared = { prepareId: 'p1' } as never

function manual() {
  const calls: {
    resolve: (v: unknown) => void
    reject: (e: unknown) => void
  }[] = []
  const fn = vi.fn(
    (..._a: unknown[]) =>
      new Promise((resolve, reject) => calls.push({ resolve, reject }))
  )
  return { fn, calls }
}
const memory = () => {
  const items = new Map<string, string>()
  return {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
    removeItem: (k: string) => void items.delete(k),
  }
}
function rig(over: Record<string, unknown> = {}) {
  const services = {
    support: () => 'yes',
    prepare: vi.fn(async () => ({
      create: 'c1',
      mode: 'grant',
      gift,
      perTip: gift,
    })),
    notePress: async () => 0.12,
    createPasskey: vi.fn(async () => ({ passkey: 'pk' })),
    openAccount: vi.fn(async () => ({ account: 'acct', user: 'acct' })),
    deviceKey: vi.fn(async () => ({ publicKey: 'dev-1', extractable: false })),
    grantGift: vi.fn(async (i: { sent?: () => void }) => {
      i.sent?.()
      return { ok: true, prepared }
    }),
    registerGiftKey: vi.fn(async () => ({ ok: true })),
    giftKey: vi.fn(async () => ({ held: false })),
    account: () => 'acct',
    forgetGiftKey: vi.fn(async () => {}),
    ...over,
  }
  const ui = { open: vi.fn(), close: vi.fn() }
  const flow = createFlow({
    services: services as unknown as NewcomerServices,
    ui,
    lock: tabLock(memory(), 'tab-a', Date.now, () => null),
    sessionUser: () => 'acct',
  })
  return { flow, services, ui }
}
const flush = async () => {
  for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(0)
}
/** The phone sleeps: the clock goes on, and no timer runs. */
const sleeps = (ms: number) => vi.setSystemTime(Date.now() + ms)
const phases: string[] = []
let off = () => {}
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', {
    localStorage: memory(),
    addEventListener: () => {},
    removeEventListener: () => {},
  })
  vi.stubGlobal('navigator', {})
  tokenNames('acct|s1')
  firstTipWriter.set({ phase: 'idle' })
  phases.length = 0
  off = firstTip.subscribe(() => phases.push(firstTip.get().phase))
})
afterEach(() => {
  off()
  leftTips.clear()
  tokenNames(null)
  resetKeyAsks()
  installNewcomerServices(null)
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
const readies = () => phases.filter((p) => p === 'ready').length
const SLEPT = 20 * MIN

describe('a press that slept 20 minutes, by the step it slept in', () => {
  it('control: no sleep, the tip is ready once', async () => {
    const r = rig()
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    expect({ bar: firstTip.get().phase, n: readies() }).toEqual({
      bar: 'ready',
      n: 1,
    })
  })

  it('the account open step', async () => {
    const m = manual()
    const r = rig({ openAccount: m.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    sleeps(SLEPT)
    m.calls[0]!.resolve({ account: 'acct', user: 'acct' })
    await flush()
    expect(readies()).toBe(0)
  })

  it('the device key step', async () => {
    const m = manual()
    const r = rig({ deviceKey: m.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    sleeps(SLEPT)
    m.calls[0]!.resolve({ publicKey: 'dev-1', extractable: false })
    await flush()
    expect(readies()).toBe(0)
  })

  it('the passkey is made, and the answer to its registration waited for the phone', async () => {
    const m = manual()
    const r = rig({ createPasskey: m.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    sleeps(SLEPT)
    m.calls[0]!.resolve({ passkey: 'pk' })
    await flush()
    expect(readies()).toBe(0)
  })

  it('Try again, and the account is asked to open once more', async () => {
    const m = manual()
    let n = 0
    const r = rig({
      retryAccount: m.fn,
      grantGift: vi.fn(async (i: { sent?: () => void }) => {
        i.sent?.()
        return n++
          ? { ok: true, prepared }
          : { ok: false, reason: 'account-failed' }
      }),
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    expect(r.flow.get()).toMatchObject({ reason: 'account-failed' })
    r.flow.retry()
    await flush()
    expect(m.calls.length).toBe(1)
    sleeps(SLEPT)
    m.calls[0]!.resolve(true)
    await flush()
    expect(readies()).toBe(0)
  })

  it('Try again long after the first press, answered at once: the tip is ready', async () => {
    let n = 0
    const r = rig({
      retryAccount: vi.fn(async () => true),
      grantGift: vi.fn(async (i: { sent?: () => void }) => {
        i.sent?.()
        return n++
          ? { ok: true, prepared }
          : { ok: false, reason: 'account-failed' }
      }),
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    expect(r.flow.get()).toMatchObject({ reason: 'account-failed' })
    sleeps(SLEPT)
    const again = Date.now()
    r.flow.retry()
    await flush()
    expect(firstTip.get()).toMatchObject({ phase: 'ready', pressedAt: again })
    expect(readies()).toBe(1)
  })

  it('Try again, and the answer to its sign-in waited for the phone', async () => {
    const m = manual()
    let n = 0
    const r = rig({
      signInWithPasskey: m.fn,
      grantGift: vi.fn(async (i: { sent?: () => void }) => {
        i.sent?.()
        return n++
          ? { ok: true, prepared }
          : { ok: false, reason: 'sign-in-again' }
      }),
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    expect(r.flow.get()).toMatchObject({ reason: 'sign-in-again' })
    r.flow.retry()
    await flush()
    expect(m.calls.length).toBe(1)
    sleeps(SLEPT)
    m.calls[0]!.resolve({ account: 'acct', user: 'acct' })
    await flush()
    expect(readies()).toBe(0)
  })

  it('the account is on another device, and the sign-in for it waited for the phone', async () => {
    const m = manual()
    const r = rig({
      openAccount: vi.fn(async () => {
        throw new NewcomerError('network')
      }),
      signInWithPasskey: vi.fn(async () => {
        throw new NewcomerError('account-elsewhere')
      }),
      signInAnyPasskey: m.fn,
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    r.flow.retry()
    await flush()
    r.flow.retry()
    await flush()
    expect(r.flow.get().name).toBe('account-elsewhere')
    // The reader thinks for a while before this press: only its own time
    // counts.
    sleeps(SLEPT)
    r.flow.signInHere()
    await flush()
    expect(m.calls.length).toBe(1)
    sleeps(SLEPT)
    m.calls[0]!.resolve({ account: 'acct', user: 'acct' })
    await flush()
    expect(readies()).toBe(0)
    expect(firstTip.get()).toMatchObject({ phase: 'refused', notSent: true })
  })

  it('the same sign-in, answered at once long after the first press: the tip is ready', async () => {
    const r = rig({
      openAccount: vi.fn(async () => {
        throw new NewcomerError('network')
      }),
      signInWithPasskey: vi.fn(async () => {
        throw new NewcomerError('account-elsewhere')
      }),
      signInAnyPasskey: vi.fn(async () => ({ account: 'acct', user: 'acct' })),
    })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    r.flow.retry()
    await flush()
    r.flow.retry()
    await flush()
    sleeps(SLEPT)
    r.flow.signInHere()
    await flush()
    expect(readies()).toBe(1)
  })

  it('a signed-in press on a phone with no practice key: the answer for its key waited for the phone', async () => {
    const m = manual()
    firstTipWriter.set({
      phase: 'opening',
      id: 'p-1',
      articleId: 'a1',
      passage: one.passage,
      amount: one.amount,
      detail: '',
    })
    const done = tipFromPracticeHere(
      one,
      {
        account: () => 'acct',
        registerGiftKey: m.fn as never,
        notePress: async () => 0.12,
      },
      { id: 'p-1', user: 'acct' }
    )
    await flush()
    sleeps(SLEPT)
    m.calls[0]!.resolve({ ok: true })
    await flush()
    await done
    expect(readies()).toBe(0)
    expect(firstTip.handed('p-1')).toBe(false)
  })

  // Held first tips are off (`FIRST_TIP_HOLD_ENABLED`): a condition before
  // they are turned on, not a part of this change.
  it.skip('a tip held by Quilltip: the hold is asked for and signed only while the press is young', async () => {
    const m = manual()
    const hold = vi.fn(async (i: { tip: { requestId: string } }) => ({
      holdId: 'h1',
      requestId: i.tip.requestId,
      endsAt: Date.now() + 10 * MIN,
      writer: 'G',
      leafHash: 'aa',
    }))
    const r = rig({
      deviceKey: m.fn,
      holdFirstTip: hold,
      releaseHeld: vi.fn(async () => 'released'),
      heldEnd: vi.fn(async () => 'accepted'),
      grantGift: vi.fn(async (i: { sent?: () => void }) => {
        i.sent?.()
        return { ok: true, hold: 'accepted' }
      }),
    })
    r.flow.open(one, { payTo: 'G' })
    await flush()
    r.flow.create()
    await flush()
    sleeps(SLEPT)
    m.calls[0]!.resolve({ publicKey: 'dev-1', extractable: false })
    await flush()
    expect(hold).toHaveBeenCalledTimes(0)
  })
})

describe('ages at the edge, and a clock that jumps', () => {
  it('ready a second before four minutes, taken 29 s later: how old is the press?', async () => {
    const m = manual()
    const r = rig({ grantGift: m.fn })
    r.flow.open(one)
    await flush()
    const at = Date.now()
    r.flow.create()
    await flush()
    sleeps(FIRST_TIP_FOR_MS - 1_000)
    m.calls[0]!.resolve({ ok: true, prepared })
    await flush()
    const s = firstTip.get()
    if (s.phase !== 'ready') throw new Error(s.phase)
    sleeps(READY_WAIT_MS - 1_000)
    const taken = firstTip.handed(s.id)
    expect(taken && Date.now() - at >= FIRST_TIP_FOR_MS).toBe(false)
    // Said at once, not when the timer of its wait runs out.
    expect(firstTip.get()).toMatchObject({
      phase: 'refused',
      notSent: true,
      unconfirmed: true,
    })
  })

  it.each([
    ['set back an hour, then asleep 20 minutes', -60 * MIN + SLEPT],
    ['set back a minute, no sleep', -MIN],
    ['set forward an hour, no sleep', 60 * MIN],
  ])('the clock was %s in the wait: nothing is sent', async (_n, jump) => {
    const m = manual()
    const r = rig({ grantGift: m.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    ;(m.fn.mock.calls[0]![0] as { sent: () => void }).sent()
    sleeps(jump)
    m.calls[0]!.resolve({ ok: true, prepared })
    await flush()
    expect(readies()).toBe(0)
  })

  it('the clock is set back while the tip waits for a bar: not taken', async () => {
    const r = rig()
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    const s = firstTip.get()
    if (s.phase !== 'ready') throw new Error(s.phase)
    sleeps(-60 * MIN)
    expect(firstTip.handed(s.id)).toBe(false)
  })
})

describe('after a refused old press', () => {
  it.each([
    ['ten minutes', 10],
    ['twenty minutes', 20],
  ])('nothing is open after %s', async (_n, minutes) => {
    const m = manual()
    const r = rig({ grantGift: m.fn })
    r.flow.open(one)
    await flush()
    r.flow.create()
    await flush()
    const ask = m.fn.mock.calls[0]![0] as {
      sent: () => void
      tip: { requestId: string }
    }
    ask.sent()
    sleeps(minutes * MIN)
    m.calls[0]!.resolve({ ok: true, prepared })
    await flush()
    const left = () =>
      leftTips.find('acct|s1', {
        articleId: 'a1',
        amountCents: 100,
        highlight: one.passage!,
      })?.requestId
    expect({
      end: firstTip.get(),
      left: left(),
      view: r.flow.get(),
    }).toMatchObject({
      end: { phase: 'refused', notSent: true, unconfirmed: true },
      // The reader hears it now: the next press is one of the same tip.
      left: ask.tip.requestId,
    })
    expect(readies()).toBe(0)
    // And long after that, it is a new one.
    sleeps(20 * MIN)
    expect(left()).toBeUndefined()
  })
})

describe('a press that saves its tip, asleep for 20 minutes', () => {
  const save = { mode: 'save', gift, perTip: gift, days: 7 }
  const saver = (answers: unknown[] = [{ ok: true, endsAt: 9e12 }]) =>
    vi.fn(async () => (answers.length > 1 ? answers.shift() : answers[0]))
  const start = async (over: Record<string, unknown>) => {
    const r = rig({
      prepare: vi.fn(async () => ({ create: 'c1', ...save })),
      saveFirstTip: saver(),
      ...over,
    })
    r.flow.open(one, { payTo: 'G' })
    await flush()
    r.flow.create()
    await flush()
    return r
  }

  it('control: no sleep, saved once', async () => {
    const r = await start({})
    expect(r.services).toMatchObject({})
    expect(firstTip.get().phase).toBe('saved')
  })

  it.each([
    ['the registration', 'createPasskey', { passkey: 'pk' }],
    ['the account', 'openAccount', { account: 'acct', user: 'acct' }],
    ['the device key', 'deviceKey', { publicKey: 'dev-1', extractable: false }],
  ])('in %s step: nothing is saved', async (_n, step, answer) => {
    const m = manual()
    const saveFirstTip = saver()
    await start({ [step]: m.fn, saveFirstTip })
    sleeps(SLEPT)
    m.calls[0]!.resolve(answer)
    await flush()
    expect({
      saves: saveFirstTip.mock.calls.length,
      bar: firstTip.get().phase,
    }).toEqual({ saves: 0, bar: 'refused' })
  })

  it('the first ask was never signed in its minutes: no new one is asked by itself', async () => {
    const m = manual()
    await start({ saveFirstTip: m.fn })
    expect(m.calls.length).toBe(1)
    sleeps(SLEPT)
    m.calls[0]!.resolve({ ok: 'lapsed' })
    await flush()
    expect(m.calls.length).toBe(1)
  })

  it('refused as old: the bar says that nothing was sent, and the next press shows the choice and saves once', async () => {
    const m = manual()
    const saveFirstTip = saver()
    const r = await start({ deviceKey: m.fn, saveFirstTip })
    sleeps(SLEPT)
    m.calls[0]!.resolve({ publicKey: 'dev-1', extractable: false })
    await flush()
    expect(saveFirstTip).not.toHaveBeenCalled()
    expect(firstTip.get()).toMatchObject({
      phase: 'refused',
      notSent: true,
      unconfirmed: true,
    })
    r.flow.open(one, { payTo: 'G' })
    await flush()
    // Shown, not started: saving is a press of its own.
    expect(m.calls.length).toBe(1)
    expect(saveFirstTip).not.toHaveBeenCalled()
    r.flow.create()
    await flush()
    m.calls[1]!.resolve({ publicKey: 'dev-1', extractable: false })
    await flush()
    expect(saveFirstTip).toHaveBeenCalledTimes(1)
    expect(firstTip.get().phase).toBe('saved')
  })

  it('an ask had no answer, and the press after it slept: nothing more is asked, and nobody says that it was not sent', async () => {
    const m = manual()
    const saveFirstTip = saver([{ ok: 'unknown' }])
    const r = await start({
      saveFirstTip,
      deviceKey: m.fn.mockImplementationOnce(async () => ({
        publicKey: 'dev-1',
        extractable: false,
      })),
    })
    expect(saveFirstTip).toHaveBeenCalledTimes(1)
    const said = r.flow.get()
    r.flow.retry()
    await flush()
    expect(m.calls.length).toBe(1)
    sleeps(SLEPT)
    m.calls[0]!.resolve({ publicKey: 'dev-1', extractable: false })
    await flush()
    expect(saveFirstTip).toHaveBeenCalledTimes(1)
    expect(said).toMatchObject({ name: 'refused', reason: 'network' })
    expect(r.flow.get()).toEqual(said)
    expect(firstTip.get()).not.toMatchObject({ notSent: true })
  })

  it('saved before the sleep, heard on waking: it stays saved', async () => {
    const m = manual()
    await start({ saveFirstTip: m.fn })
    sleeps(SLEPT)
    m.calls[0]!.resolve({ ok: true, endsAt: 9e12 })
    await flush()
    expect(firstTip.get().phase).toBe('saved')
  })

  it('sent now after all: the account is asked for first, and the phone sleeps there', async () => {
    const m = manual()
    const r = await start({
      saveFirstTip: saver([{ ok: false, reason: 'save-closed' }]),
      offerNow: vi.fn(async () => ({ mode: 'grant', gift, perTip: gift })),
      retryAccount: m.fn,
    })
    expect(r.flow.get()).toMatchObject({ reason: 'save-closed' })
    r.flow.retry()
    await flush()
    expect(m.calls.length).toBe(1)
    sleeps(SLEPT)
    m.calls[0]!.resolve(true)
    await flush()
    expect(readies()).toBe(0)
  })
})
