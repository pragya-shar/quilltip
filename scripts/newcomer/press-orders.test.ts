// The first tip under many orders of presses, closed passkeys, closed sheets
// and lines chosen: what a made passkey sends is the tip that the pressed
// button named. The orders are random and the same on every run.
import { beforeEach, describe, expect, it } from 'vitest'
import { tipIntent } from '@/lib/auth/intent'
import { firstTip, firstTipWriter } from '@/shell/firstTip'
import { createFlow, type TipIntent } from '@/components/newcomer/flow'
import { PASSKEY_HINT_MS } from '@/lib/passkey/promptWait'
import {
  NewcomerError,
  type CreatedPasskey,
  type NewcomerFailure,
  type NewcomerServices,
} from '@/components/newcomer/services'

const ORDERS = 60_000
const STEPS = 25

const tipOf = (
  cents: number,
  startOffset: number | null,
  articleId = 'a1',
  writer = 'Tomás Reyes'
) =>
  tipIntent({
    path: `/w/${articleId}`,
    articleId,
    passage:
      startOffset === null
        ? null
        : { text: 'A line.', startOffset, endOffset: startOffset + 7 },
    amount: { cents, display: `$${cents / 100}.00`, short: `$${cents / 100}` },
    writer,
  }) as TipIntent
type Named = {
  articleId: string
  amount: { cents: number }
  passage?: { startOffset: number } | null
}
const nameOf = (tip: Named) =>
  `${tip.amount.cents} to ${tip.articleId} at ${tip.passage?.startOffset ?? 'the article'}`
const sentNow = () => {
  const state = firstTip.get()
  return 'amount' in state ? nameOf(state as unknown as Named) : state.phase
}
const five = { cents: 500, display: '$5.00', short: '$5' }
const settle = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

/** The flow, with a passkey prompt, a sheet and a clock to steer. */
function stage() {
  let clock = 0
  let timers: { at: number; run: () => void }[] = []
  let prompt: {
    made: (made: CreatedPasskey) => void
    stopped: (error: unknown) => void
  } | null = null
  let sheet: { key: string; tip: TipIntent; body: object } | null = null
  let opened = 0
  /** The bodies of closed sheets, not taken down yet. */
  const leaving: object[] = []
  const stop = (why: NewcomerFailure) => {
    const asked = prompt
    prompt = null
    asked?.stopped(new NewcomerError(why))
  }
  const services = {
    support: () => 'yes',
    prepare: async () => ({
      create: 'challenge',
      mode: 'grant',
      gift: five,
      perTip: five,
      keys: 'yes',
    }),
    notePress: async () => 0.1,
    passkeyPrompt: {
      open: () => prompt !== null,
      cancel: () => stop('cancelled'),
    },
    createPasskey: () =>
      new Promise<CreatedPasskey>((made, stopped) => {
        prompt = { made, stopped }
      }),
    openAccount: () => new Promise(() => {}),
    account: () => null,
    dispose() {},
  } as unknown as NewcomerServices
  // As the shell's own stack: a sheet already open is not opened again.
  const open = (tip: TipIntent) => {
    if (sheet) return
    sheet = { key: `sheet-${++opened}`, tip, body: {} }
    flow.open(tip)
    flow.sheetShown(sheet.body)
  }
  const close = () => {
    if (sheet) leaving.push(sheet.body)
    sheet = null
  }
  const flow: ReturnType<typeof createFlow> = createFlow({
    services,
    ui: { open, close, shown: () => sheet?.key ?? null },
    lock: { take: () => true, release() {}, prime() {}, drop() {} },
    now: () => clock,
    activation: () => true,
    after: (ms, run) => {
      const timer = { at: clock + ms, run }
      timers.push(timer)
      return () => {
        timers = timers.filter((other) => other !== timer)
      }
    },
  })
  return {
    flow,
    open,
    close,
    stop,
    up: () => prompt !== null,
    sheet: () => sheet,
    takeDown: () => flow.dismiss(leaving.shift()!),
    leaving: () => leaving.length > 0,
    later(ms: number) {
      clock += ms
      const due = timers.filter((timer) => timer.at <= clock)
      timers = timers.filter((timer) => timer.at > clock)
      for (const timer of due) timer.run()
    },
    async make() {
      const asked = prompt!
      prompt = null
      asked.made({ passkey: 'made' })
      await settle()
    },
  }
}

beforeEach(() => {
  firstTipWriter.set({ phase: 'idle' })
  firstTipWriter.pressing(false)
})

describe('a first tip is the one the pressed button named', () => {
  it.each([
    ['the article, after a line', tipOf(100, null)],
    ['another writer’s article', tipOf(100, null, 'a2', 'Ana Silva')],
  ])(
    '"Try again", in a sheet opened by a press on %s: the tip the sheet names',
    async (_name, other) => {
      const line = tipOf(100, 10)
      const s = stage()
      s.open(line)
      await settle()
      s.flow.create()
      s.later(PASSKEY_HINT_MS)
      expect(s.flow.get()).toMatchObject({ name: 'prompting', slow: 'device' })
      // Closed with the passkey still up, and the bar pressed for the other.
      s.close()
      s.takeDown()
      s.open(other)
      expect(s.flow.shown(other)).toBe(line)
      s.flow.promptAgain()
      await settle()
      expect(s.up()).toBe(true)
      expect(s.flow.shown(other)).toBe(line)
      await s.make()
      expect(sentNow()).toBe(nameOf(line))
    }
  )

  it(`in ${ORDERS} orders`, async () => {
    const TIPS = [
      tipOf(100, 10),
      tipOf(500, 10),
      tipOf(100, 200),
      tipOf(200, null),
      tipOf(100, null),
    ]
    const wrong: { named: string | null; sent: string; order: string[] }[] = []
    let sends = 0
    for (let seed = 1; seed <= ORDERS; seed++) {
      firstTipWriter.set({ phase: 'idle' })
      firstTipWriter.pressing(false)
      let state = seed
      const random = () => {
        state = (state * 1664525 + 1013904223) >>> 0
        return state / 2 ** 32
      }
      const s = stage()
      const { flow } = s
      const order: string[] = []
      let named: string | null = null
      let chosen = TIPS[0]!
      for (let step = 0; step < STEPS; step++) {
        const act = Math.floor(random() * 12)
        const sheet = s.sheet()
        const up = s.up()
        if (act === 0 && !up) {
          flow.disarm()
          chosen = TIPS[Math.floor(random() * TIPS.length)]!
          order.push(`choose ${nameOf(chosen)}`)
        } else if (act === 1) {
          flow.arm()
          order.push('make ready')
        } else if ((act === 2 || act === 3) && !sheet) {
          // The bar's press, then its fall back to the sheet.
          const taken = chosen.passage ? flow.pressNow(chosen) : false
          if (taken && !up) named = nameOf(chosen)
          if (!taken) s.open(chosen)
          order.push(`press the bar: ${nameOf(chosen)}`)
        } else if (act === 4 && sheet) {
          const states = nameOf(flow.shown(sheet.tip))
          const waits = flow.get().name === 'preparing'
          flow.create()
          if (!up && (s.up() || waits)) named = states
          order.push(`press the sheet: ${states}`)
        } else if (act === 5 && up) {
          s.stop(
            random() < 0.7 ? 'cancelled' : random() < 0.5 ? 'failed' : 'exists'
          )
          order.push('the passkey stops')
        } else if (act === 6 && sheet) {
          s.close()
          order.push('close the sheet')
        } else if (act === 7 && s.leaving()) {
          s.takeDown()
          order.push('the sheet is gone')
        } else if (act === 8) {
          s.later(random() < 0.8 ? PASSKEY_HINT_MS : 240_000)
          order.push('wait')
        } else if (act === 9 && sheet && up) {
          if (random() < 0.5) flow.cancelPrompt()
          else flow.promptAgain()
          order.push('Cancel, or Try again')
        } else if (act === 10) {
          flow.disarm()
          order.push('let go')
        } else if (act === 11 && up && step > 6) {
          await s.make()
          order.push('the passkey is made')
          sends++
          if (sentNow() !== named) wrong.push({ named, sent: sentNow(), order })
          break
        }
        if (random() < 0.7) await settle()
      }
      flow.stop()
    }
    expect(sends).toBeGreaterThan(ORDERS / 10)
    expect(wrong.slice(0, 3)).toEqual([])
  }, 120_000)
})
