import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tipIntent } from '@/lib/auth/intent'
import {
  firstTip,
  firstTipWriter,
  tipFromPracticeHere as pressOnThisPhone,
} from '@/shell/firstTip'
import { FLOW_LIMIT_MS, type TipIntent } from '@/components/newcomer/flow'
import {
  practiceHereAfterSignIn,
  tipFromPracticeHere,
} from '@/components/newcomer/practiceHere'
import {
  installNewcomerServices,
  type GiftKeyResult,
  type NewcomerServices,
} from '@/components/newcomer/services'

const intent = tipIntent({
  path: '/tomas/ledger',
  articleId: 'a1',
  passage: { text: 'It is the line.', startOffset: 0, endOffset: 15 },
  amount: { cents: 100, display: '$1.00', short: '$1' },
  writer: 'Tomás Reyes',
}) as TipIntent

const P3 =
  'You are signed in. Your practice money is ready to tip on this phone.'

/** A clock the test moves: `wait` resolves at once and moves time on;
 * one ask's bound never fires unless `hang` is set. */
function fakeClock(hang = false) {
  let t = 0
  return {
    now: () => t,
    wait: (ms: number) => {
      t += ms
      return Promise.resolve()
    },
    after: (ms: number) => {
      if (!hang) return new Promise<void>(() => {})
      t += ms
      return Promise.resolve()
    },
  }
}

const answers = (...list: GiftKeyResult[]) => {
  const registerGiftKey = vi.fn(
    async (): Promise<GiftKeyResult> => list.shift() ?? { ok: true }
  )
  return { registerGiftKey }
}

const tick = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => firstTipWriter.set({ phase: 'idle' }))
afterEach(() => installNewcomerServices(null))

describe('after a passkey sign-in on a new phone', () => {
  it('registers the key with no prompt and says it once', async () => {
    const services = answers({ ok: true })
    const step = practiceHereAfterSignIn(services, fakeClock())
    expect(await step.run()).toBe(P3)
    expect(services.registerGiftKey).toHaveBeenCalledTimes(1)
  })

  it('says nothing when the account has no practice money left', async () => {
    const step = practiceHereAfterSignIn(answers({ ok: 'none' }), fakeClock())
    expect(await step.run()).toBeNull()
  })

  it('says nothing when it fails: the press asks again', async () => {
    const refused = practiceHereAfterSignIn(
      answers({ ok: false, reason: 'paused' }),
      fakeClock()
    )
    expect(await refused.run()).toBeNull()
    const thrown = practiceHereAfterSignIn(
      { registerGiftKey: () => Promise.reject(new Error('offline')) },
      fakeClock()
    )
    expect(await thrown.run()).toBeNull()
  })

  it('asks again while the answer is pending', async () => {
    const services = answers({ ok: 'pending' }, { ok: 'pending' }, { ok: true })
    const step = practiceHereAfterSignIn(services, fakeClock())
    expect(await step.run()).toBe(P3)
    expect(services.registerGiftKey).toHaveBeenCalledTimes(3)
  })

  it('stops at the limit when it stays pending', async () => {
    const clock = fakeClock()
    const services = {
      registerGiftKey: vi.fn(async () => ({ ok: 'pending' }) as const),
    }
    const step = practiceHereAfterSignIn(services, clock)
    expect(await step.run()).toBeNull()
    expect(clock.now()).toBeLessThanOrEqual(FLOW_LIMIT_MS)
  })

  it('stops at the limit when an ask never answers', async () => {
    const clock = fakeClock(true)
    const step = practiceHereAfterSignIn(
      { registerGiftKey: () => new Promise<GiftKeyResult>(() => {}) },
      clock
    )
    expect(await step.run()).toBeNull()
    expect(clock.now()).toBe(FLOW_LIMIT_MS)
  })
})

describe('a signed-in press on a new phone, practice money covering it', () => {
  it('shows Sending at once, then hands the bar exactly this tip', async () => {
    let land!: (answer: GiftKeyResult) => void
    installNewcomerServices({
      registerGiftKey: () => new Promise<GiftKeyResult>((r) => (land = r)),
    } as unknown as NewcomerServices)
    firstTip.setEnabled(true)
    expect(pressOnThisPhone(intent)).toBe(true)
    expect(firstTip.get()).toMatchObject({
      phase: 'opening',
      articleId: 'a1',
      amount: intent.amount,
      detail: '',
    })
    await vi.waitFor(() => expect(land).toBeTypeOf('function'))
    land({ ok: true })
    await vi.waitFor(() =>
      expect(firstTip.get()).toMatchObject({
        phase: 'ready',
        amount: intent.amount,
        passage: intent.passage,
        // Said once, with the Sent result.
        note: 'Your practice money is ready to tip on this phone.',
      })
    )
  })

  it('is off when the path is off', () => {
    firstTip.setEnabled(false)
    expect(pressOnThisPhone(intent)).toBe(false)
    expect(firstTip.get()).toEqual({ phase: 'idle' })
  })

  it('a refusal or no practice money left: refused, nothing handed', async () => {
    for (const answer of [
      { ok: false, reason: 'run-out' },
      { ok: 'none' },
    ] as GiftKeyResult[]) {
      firstTipWriter.set({
        phase: 'opening',
        id: 'p1',
        articleId: 'a1',
        passage: intent.passage,
        amount: intent.amount,
        detail: '',
      })
      await tipFromPracticeHere(intent, answers(answer), {
        id: 'p1',
        clock: fakeClock(),
      })
      expect(firstTip.get()).toEqual({
        phase: 'refused',
        id: 'p1',
        articleId: 'a1',
      })
    }
  })

  it('an answer for an older press changes nothing', async () => {
    firstTipWriter.set({
      phase: 'opening',
      id: 'p2',
      articleId: 'a1',
      passage: intent.passage,
      amount: intent.amount,
      detail: '',
    })
    await tipFromPracticeHere(intent, answers({ ok: true }), {
      id: 'p1',
      clock: fakeClock(),
    })
    expect(firstTip.get()).toMatchObject({ phase: 'opening', id: 'p2' })
    await tick()
  })
})
