// The first tip under many orders of presses, double presses, closed and late
// passkeys, closed sheets, the wallet help opened and closed, lines and
// articles chosen, and a sign-in in another tab: every tip sent is the one
// that the last pressed button named, one press asks for one passkey, opens
// one account and sends one tip at most, and a bar made ready answers its
// press itself until it is let go, whatever opened and closed over it. Also
// a session another tab stored that this page has not read, a sign-out in
// another tab, and a rejected token left in this browser: no passkey is
// asked for again over a stored session, and a signed-in start whose
// session left is gone from the sheet at once, or sends nothing at its next
// press. The bar's own press is the real one (components/read/firstTipParts),
// with its code and its challenges late at times: each press ends in the
// passkey, our sheet or words, never in nothing. The orders are random and
// the same on every run.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { tipIntent } from '@/lib/auth/intent'
import { firstTip, firstTipUnderWay, firstTipWriter } from '@/shell/firstTip'
import { createFlow, type TipIntent } from '@/components/newcomer/flow'
import { HELD_PRESS_MS } from '@/components/newcomer/flowLimit'
import { PASSKEY_HINT_MS } from '@/lib/passkey/promptWait'
import { signedInHere } from '@/lib/passkey/signedInHere'
import { refreshKey } from '@/lib/auth/rejectedToken'
import { paymentsStore, tokenKey } from '@/lib/payments/store'
import {
  ARM_AFTER_MS,
  PAGE_LOOK_MS,
  SAME_PRESS_MS,
  keepReady,
  openPress,
  pressReady,
  stopWait,
} from '@/components/read/firstTipParts'
import type { ArmedFirstTip } from '@/shell/firstTipBar'
import type { ChosenLine } from '@/components/read/LineEngine'
import {
  NewcomerError,
  type CreatedPasskey,
  type NewcomerFailure,
  type NewcomerServices,
} from '@/components/newcomer/services'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_CONVEX_URL = 'https://orders.invalid'
  process.env.NEXT_PUBLIC_FIRST_TIP = 'passkey'
})
/** What the bar asked of the server: only its warm-up, answered here, so no
 * order reaches the network or waits on its timers. */
const asked = vi.hoisted(() => {
  const paths = new Set<string>()
  globalThis.fetch = async (_url, init) => {
    paths.add(String(JSON.parse(String(init?.body)).path))
    return new Response(JSON.stringify({ status: 'success', value: null }))
  }
  return paths
})
/** The page the bar is on: its flow, once its code has loaded. */
const page = vi.hoisted(() => ({
  arm: async (): Promise<unknown> => null,
  open: (_tip: unknown, _options?: unknown): void => {},
  toasts: 0,
}))
vi.mock('@/shell/firstTipBar', async (original) => ({
  ...((await original()) as object),
  armFirstTip: () => page.arm(),
  openFirstTip: (tip: unknown, options: unknown) => (
    page.open(tip, options),
    true
  ),
}))
vi.mock('@/system/toast', () => ({ showToast: () => void page.toasts++ }))
vi.mock('@/components/read/FirstTipHandoff', () => ({ default: () => null }))
vi.mock('@/components/read/FirstTipView', () => ({ default: () => null }))
const { armedOn } = await import('@/shell/firstTipBar')
/** The page's address, as the stubbed `location` gives it. */
const here = { pathname: '/w/a1' }

const ORDERS = 150_000
const STEPS = 40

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
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

/** This browser's storage, the page's timers and what hears its sight. */
const kept = new Map<string, string>()
let setTimer: (run: () => void, ms: number) => () => void = () => () => {}
const sight = new Set<() => void>()
beforeAll(() => {
  const localStorage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  }
  vi.stubGlobal('window', { localStorage, dispatchEvent: () => true })
  vi.stubGlobal('location', here)
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    querySelector: () => null,
    addEventListener: (_: string, heard: () => void) => sight.add(heard),
    removeEventListener: (_: string, heard: () => void) => sight.delete(heard),
    documentElement: {
      toggleAttribute() {},
      setAttribute() {},
      removeAttribute() {},
    },
  })
})
afterAll(() => void vi.unstubAllGlobals())
const tokenOf = (user: string) =>
  `h.${btoa(JSON.stringify({ sub: `${user}|session` }))}.s`

/** The flow, with a passkey prompt, a sheet and a clock to steer. */
function stage() {
  let clock = 0
  let timers: { at: number; run: () => void }[] = []
  let prompt: {
    made: (made: CreatedPasskey) => void
    stopped: (error: unknown) => void
  } | null = null
  let sheet: { key: string; tip: TipIntent; body: object } | null = null
  /** The wallet sheet's help with the same tip's passkey in it
   * (components/read/sheets/PasskeyHere.tsx): not a sheet of the flow's. */
  let help: { tip: TipIntent; body: object } | null = null
  let opened = 0
  /** The account being opened, until it is answered. */
  let account: {
    opened: (made: { account: string; user: string }) => void
    failed: (error: unknown) => void
  } | null = null
  const count = { passkeys: 0, accounts: 0, unasked: 0, failed: 0 }
  /** Who is signed in in this browser, as this page has read it. */
  let session: string | null = null
  kept.clear()
  paymentsStore.setAuth('signed-out')
  /** A live session is stored in this browser (its token and its refresh
   * token), read or not; or a token the server rejected, stored alone. */
  const store = (user: string | null, alone = false) => {
    if (user) kept.set(tokenKey()!, tokenOf(user))
    else kept.delete(tokenKey()!)
    if (user && !alone) kept.set(refreshKey()!, 'refresh')
    else kept.delete(refreshKey()!)
  }
  const reads = (user: string | null) => {
    session = user
    paymentsStore.setAuth(user ? 'signed-in' : 'signed-out')
  }
  const userStored = () =>
    signedInHere()
      ? (
          JSON.parse(atob(kept.get(tokenKey()!)!.split('.')[1]!)) as {
            sub: string
          }
        ).sub.split('|')[0]!
      : null
  /** Passkey steps refused as signed in since the last sign-out. */
  let refusals = 0
  /** Passkey steps refused as signed in, ever. */
  let refused = 0
  /** The bodies of closed sheets, not taken down yet. */
  const leaving: object[] = []
  const stop = (why: NewcomerFailure) => {
    const asked = prompt
    prompt = null
    asked?.stopped(new NewcomerError(why))
  }
  // As the passkey code: a prompt uses its challenge, and the next one is
  // asked for as that prompt ends. `slow`: it comes when the order says so.
  let here = false
  let coming: Promise<void> | null = null
  let arrive: ((well: boolean) => void) | null = null
  let slow = false
  let fails = false
  const challenge = (): Promise<void> => {
    if (here) return Promise.resolve()
    if (coming) return coming
    const mine = new Promise<void>((come, failed) => {
      arrive = (well) => {
        arrive = coming = null
        here = well
        if (well) return come()
        count.failed++
        failed(new NewcomerError('network'))
      }
    })
    coming = mine
    if (!slow) arrive!(!fails)
    return mine
  }
  /** The grant, when it waits to be answered. */
  let grant: (() => void) | null = null
  let slowGrant = false
  const services = {
    support: () => 'yes',
    prepare: async () => {
      await challenge()
      return {
        create: 'challenge',
        mode: 'grant',
        gift: five,
        perTip: five,
        keys: 'yes',
      }
    },
    nextChallenge: () => (here ? null : challenge()),
    notePress: async () => 0.1,
    passkeyPrompt: {
      open: () => prompt !== null,
      cancel: () => stop('cancelled'),
    },
    // As the passkey step: a stored live session refuses before any
    // prompt, and one stored during the prompt is refused at the finish.
    createPasskey: () => {
      if (signedInHere()) {
        refusals++
        refused++
        return Promise.reject(new NewcomerError('signed-in'))
      }
      if (!here) {
        count.unasked++
        return Promise.reject(new NewcomerError('expired'))
      }
      here = false
      return new Promise<CreatedPasskey>((made, stopped) => {
        count.passkeys++
        asked?.()
        prompt = {
          made,
          stopped: (error) => {
            challenge().catch(() => {})
            stopped(error)
          },
        }
      })
    },
    openAccount: () =>
      new Promise((opened, failed) => {
        count.accounts++
        account = { opened, failed }
      }),
    deviceKey: async () => ({ publicKey: 'key', extractable: false }),
    // Only for the session that asks, while it lasts.
    grantGift: () =>
      new Promise((answer) => {
        const reader = userStored()
        grant = () => {
          grant = null
          answer(
            reader && userStored() === reader
              ? { ok: true }
              : { ok: false, reason: 'sign-in-again' }
          )
        }
        if (!slowGrant) grant()
      }),
    registerGiftKey: async () => ({ ok: true }),
    giftKey: async () => ({ held: false }),
    forgetGiftKey: async () => {},
    account: () => null,
    // Given back: the next one asks for its own.
    dispose: () => void (here = false),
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
  /** Told as the system's passkey sheet comes up. */
  let asked: (() => void) | null = null
  // As the browser's Web Lock: this tab's own only once it has answered.
  let place: Promise<void> | null = null
  let placed = false
  const lock = {
    take: () => placed,
    release() {},
    prime() {
      if (place) return place
      const mine: Promise<void> = settle().then(() => {
        if (place === mine) placed = true
      })
      return (place = mine)
    },
    drop() {
      place = null
      placed = false
    },
  }
  const flow: ReturnType<typeof createFlow> = createFlow({
    services,
    ui: { open, close, shown: () => sheet?.key ?? null },
    lock,
    now: () => clock,
    activation: () => true,
    sessionUser: () => userStored() ?? session,
    signedIn: signedInHere,
    after: (ms, run) => setTimer(run, ms),
  })
  setTimer = (run, ms) => {
    const timer = { at: clock + ms, run }
    timers.push(timer)
    return () => {
      timers = timers.filter((other) => other !== timer)
    }
  }
  // The first tip's code, which a press may be ahead of.
  let load: (() => void) | null = null
  let loaded: Promise<void> = Promise.resolve()
  page.arm = async () => {
    if (firstTipUnderWay()) return null
    await loaded
    return armedOn(flow)
  }
  page.open = (tip) => open(tip as TipIntent)
  return {
    flow,
    onPrompt: (told: () => void) => void (asked = told),
    /** What the next challenges do: come at once, later, or not. */
    network(next: { slow?: boolean; fails?: boolean; slowGrant?: boolean }) {
      slow = !!next.slow
      fails = !!next.fails
      slowGrant = !!next.slowGrant
    },
    loadLate: () => void (loaded = new Promise((done) => (load = done))),
    load: () => {
      load?.()
      load = null
    },
    loading: () => load !== null,
    /** Asked for, and not here yet. */
    waits: () => arrive !== null,
    arrive: (well: boolean) => arrive?.(well),
    granting: () => grant !== null,
    grant: () => grant?.(),
    placed: () => place !== null,
    open,
    close,
    stop,
    count,
    up: () => prompt !== null,
    opening: () => account !== null,
    session: () => session,
    signInElsewhere: () => {
      store('someone else')
      reads('someone else')
    },
    /** Another tab stored its session; this page has not read it yet. */
    storeElsewhere: () => store('someone else'),
    /** Another tab signed out: nothing is stored, and the page hears it,
     * unless it was out of reach then (restored from the browser's cache). */
    signOutElsewhere: (missed: boolean) => {
      store(null)
      reads(null)
      refusals = 0
      if (!missed) flow.sessionChanged()
    },
    /** A token the server rejected, stored alone. */
    storeRejected: () => store('gone', true),
    stored: () => signedInHere(),
    rejected: () => kept.has(tokenKey()!) && !signedInHere(),
    refusals: () => refusals,
    refused: () => refused,
    async openAccount(well: boolean) {
      const asked = account!
      account = null
      if (well) {
        // The new account's own sign-in replaces any other here.
        store('reader')
        reads('reader')
        asked.opened({ account: 'credential', user: 'reader' })
      } else asked.failed(new NewcomerError('network'))
      await settle()
    },
    sheet: () => sheet,
    help: () => help,
    openHelp(tip: TipIntent) {
      help = { tip, body: {} }
      flow.open(tip)
      flow.sheetShown(help.body)
    },
    closeHelp() {
      const { body } = help!
      help = null
      if (flow.get().name === 'prompting') flow.cancelPrompt()
      flow.dismiss(body)
    },
    takeDown: () => flow.dismiss(leaving.shift()!),
    leaving: () => leaving.length > 0,
    now: () => clock,
    later(ms: number) {
      clock += ms
      const due = timers.filter((timer) => timer.at <= clock)
      timers = timers.filter((timer) => timer.at > clock)
      for (const timer of due) timer.run()
    },
    async make() {
      const asked = prompt!
      prompt = null
      // A session stored while the prompt was up: the server refuses the
      // finish, and no account is made.
      if (signedInHere()) {
        refusals++
        refused++
        asked.stopped(new NewcomerError('signed-in'))
      } else asked.made({ passkey: 'made' })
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
      const names = new Set<string>()
      s.flow.subscribe(() => names.add(nameOf(s.flow.shown(other))))
      s.flow.promptAgain()
      await settle()
      expect(s.up()).toBe(true)
      // Also while its new challenge is on the way.
      expect([...names]).toEqual([nameOf(line)])
      expect(s.flow.shown(other)).toBe(line)
      await s.make()
      expect(sentNow()).toBe(nameOf(line))
    }
  )

  it('"Try again" closed too: the sheet names its own tip again, and its press sends that', async () => {
    const line = tipOf(100, 10)
    const other = tipOf(200, null)
    const s = stage()
    s.open(line)
    await settle()
    s.flow.create()
    s.later(PASSKEY_HINT_MS)
    s.close()
    s.takeDown()
    s.open(other)
    s.flow.promptAgain()
    await settle()
    expect(s.flow.shown(other)).toBe(line)
    s.stop('cancelled')
    await settle()
    expect(s.flow.shown(other)).toBe(other)
    s.flow.create()
    await s.make()
    expect(sentNow()).toBe(nameOf(other))
  })

  it('a press on another line while the passkey is up is not taken as the same press', async () => {
    const line = tipOf(100, 10)
    const other = tipOf(100, 200)
    const s = stage()
    s.open(line)
    await settle()
    s.flow.create()
    s.close()
    s.takeDown()
    // The line is still chosen: the bar keeps its press ready.
    void s.flow.arm()
    expect(s.flow.pressNow(line)).toBe(true)
    // The sheet answers it, and names the tip the passkey is for.
    expect(s.flow.pressNow(other)).toBe(false)
    s.open(other)
    expect(s.flow.shown(other)).toBe(line)
    s.stop('cancelled')
    await settle()
    expect(s.flow.shown(other)).toBe(other)
    s.flow.create()
    await s.make()
    expect(sentNow()).toBe(nameOf(other))
  })

  it(`in ${ORDERS} orders`, async () => {
    const unheard = vi.fn()
    process.on('unhandledRejection', unheard)
    // The page's own timers are the order's clock.
    const realTimers = { set: setTimeout, clear: clearTimeout }
    const ends = new Map<number, () => void>()
    let timer = 0
    vi.stubGlobal(
      'setTimeout',
      (run: (at: unknown) => void, ms = 0, at?: unknown) => {
        const id = ++timer
        ends.set(
          id,
          setTimer(() => (ends.delete(id), run(at)), ms)
        )
        return id
      }
    )
    vi.stubGlobal('clearTimeout', (id: number) => {
      ends.get(id)?.()
      ends.delete(id)
    })
    const TIPS = [
      tipOf(100, 10),
      tipOf(500, 10),
      tipOf(100, 200),
      tipOf(200, null),
      tipOf(100, null),
      tipOf(100, null, 'a2', 'Ana Silva'),
    ]
    const wrong: { what: string; order: string[] }[] = []
    const seen = {
      sent: 0,
      late: 0,
      double: 0,
      followed: 0,
      leftWaiting: 0,
      stoppedWait: 0,
      elsewhere: 0,
      retried: 0,
      helped: 0,
      afterHelp: 0,
      afterSheet: 0,
      stored: 0,
      left: 0,
      rejected: 0,
      refused: 0,
      waited: 0,
      early: 0,
      tooLate: 0,
      soonAfter: 0,
      overRejected: 0,
      unread: 0,
      afterRefusal: 0,
      idle: 0,
      noNext: 0,
    }
    /** Presses after a signed-in start whose own press was refused, with its
     * session gone: rare. */
    let afterDead = 0
    /** Presses on a start whose session left before the page showed it
     * (a closed sheet, or a refusal answered after the sign-out): rare. */
    let leftPresses = 0
    /** "Try again" on a refused tip whose session has gone: rare. */
    let afterGone = 0
    // The bar's own clock (a double tap, a later press) is the stage's.
    const started = Date.now()
    let clock = () => 0
    const dateNow = vi
      .spyOn(Date, 'now')
      .mockImplementation(() => started + clock())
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
      clock = s.now
      const order: string[] = []
      const fault = (what: string) => wrong.push({ what, order })
      let chosen = TIPS[0]!
      /** The last press: what its button named, and what came of it. */
      let press = { named: null as string | null, asks: 0, accounts: 0 }
      let tips = 0
      /** Something happened since the passkey was asked for. */
      let late = false
      /** What last opened and closed over the bar since its last passkey. */
      let over: 'help' | 'sheet' | null = null
      /** The last passkey was closed a moment ago. */
      let closedNow = false
      // The bar (components/read/firstTipKit.tsx): what its press asks for,
      // and the chosen line kept ready.
      let asking: unknown = false
      let ready: { current: ArmedFirstTip | null } = { current: null }
      /** The page the bar is on: a press answers only its own page's bar. */
      let pageNow = 0
      here.pathname = TIPS[0]!.path
      let letGo = null as (() => void) | null
      const keeps = () => {
        const wanted = !!chosen.passage && s.session() === null
        if (wanted === !!letGo) return
        letGo?.()
        letGo = wanted
          ? keepReady(
              { warmFirstTip() {}, armFirstTip: page.arm as never },
              ready,
              () => {}
            )
          : null
      }
      /** The bar's press that waits for its passkey. */
      let waiting: {
        named: string
        since: number
        /** Until when its passkey is still for this tap; 0 once something
         * else is in its way. */
        until: number
        failed: number
      } | null = null
      s.onPrompt(() => {
        if (!waiting) return
        pressed(waiting.named)
        waiting = null
      })
      /** When the bar was last pressed, on the stage's clock. */
      let lastTap = -Infinity
      const tap = (bar = pageNow) => (
        (lastTap = s.now()),
        pressReady(
          ready,
          {
            kind: 'tip',
            article: {
              id: chosen.articleId,
              href: chosen.path,
              title: 'An article',
              writer: { name: chosen.writer },
            } as never,
            passage: chosen.passage ?? null,
            ceiling: chosen.amount as never,
            short: (amount) => ({ ...amount, display: amount.short! }),
            away: false,
            at: chosen.path,
            next: () => fault('the sign-in page'),
            unasked: false,
          },
          (chosen.passage ?? null) as ChosenLine | null,
          () => () => {},
          (next) => {
            if (bar === pageNow) asking = next
          }
        )
      )
      /** A press has ended with nothing to see: no passkey, no sheet, no
       * words, and no tip on its way. */
      const silent = (toasts: number) =>
        asking === false &&
        !s.up() &&
        !s.sheet() &&
        page.toasts === toasts &&
        firstTip.get().phase === 'idle'
      let counted = { ...s.count }
      const pressed = (named: string) => {
        press = { named, asks: 0, accounts: 0 }
        tips = 0
        late = false
      }
      if (random() < 0.2) s.loadLate()
      const sentIds = new Set<string>()
      // The bar's part: a ready tip is sent, once.
      const stopSend = firstTip.subscribe(() => {
        const now = firstTip.get()
        if (now.phase !== 'ready' || sentIds.has(now.id)) return
        sentIds.add(now.id)
        tips++
        seen.sent++
        order.push(`sent: ${sentNow()}`)
        if (sentNow() !== press.named)
          fault(`sent ${sentNow()}, pressed ${press.named}`)
        if (tips > 1) fault('two tips from one press')
      })
      for (let step = 0; step < STEPS && !sentIds.size; step++) {
        // Main's acts at their own odds; a session event in one step of ten.
        const act =
          // After a refusal as signed in, what its few ways on are made of.
          flow.signedInStart() && random() < 0.8
            ? flow.get().name !== 'refused'
              ? [4, 20, 6, 7, 2][Math.floor(random() * 5)]!
              : s.stored()
                ? 20
                : s.sheet()
                  ? [6, 15][Math.floor(random() * 2)]!
                  : s.leaving()
                    ? 7
                    : 2
            : random() < 0.1
              ? 19 + Math.floor(random() * 5)
              : Math.floor(random() * 19)
        /** This step presses a start whose session has left. */
        let leftStart = false
        const double = random() < 0.3
        const sheet = s.sheet()
        const help = s.help()
        const up = s.up()
        const signedOut = s.session() === null
        const toasts = page.toasts
        /** The bar's own press is under way: it holds its line. */
        const held =
          asking === true || asking === 'waiting' || asking === 'made'
        s.network({
          slow: random() < 0.3,
          fails: random() < 0.03,
          slowGrant: random() < 0.5,
        })
        if (act === 0 && !held && !sheet && !help) {
          chosen = TIPS[Math.floor(random() * TIPS.length)]!
          asking = false
          keeps()
          order.push(`choose ${nameOf(chosen)}`)
        } else if (act === 1) {
          s.later(ARM_AFTER_MS)
          order.push('a moment')
        } else if ((act === 2 || act === 3) && !sheet && !help && signedOut) {
          const named = nameOf(chosen)
          const view = flow.get().name
          const refusal = flow.signedInStart()
          const { passkeys, unasked, failed } = s.count
          /** Nothing here is in the way of the passkey. */
          const clear =
            !up &&
            !held &&
            !s.leaving() &&
            !s.stored() &&
            !s.opening() &&
            firstTip.get().phase === 'idle' &&
            (view === 'start' ||
              view === 'preparing' ||
              (view === 'refused' && refusal))
          /** A later press while the bar's press waits: it ends the wait. */
          const stops =
            asking === 'waiting' && s.now() - lastTap >= SAME_PRESS_MS
          if (!held) {
            asking = false
            waiting = {
              named,
              since: step,
              until: clear ? s.now() + HELD_PRESS_MS : 0,
              failed,
            }
          }
          order.push(`press the bar${double ? ' twice' : ''}: ${named}`)
          if (!tap()) fault('the bar did not take its press')
          if (double) {
            seen.double++
            tap()
          }
          await settle()
          await settle()
          await settle()
          if (stops) {
            seen.stoppedWait++
            if (typeof asking !== 'object' || asking === null)
              fault('a wait stopped with nothing said')
            if (s.count.passkeys !== passkeys)
              fault('a passkey asked for by a press that stopped its wait')
            waiting = null
            press = { named: null, asks: 0, accounts: 0 }
          } else if (s.count.unasked !== unasked)
            fault('a press that asked for no passkey, with its challenge used')
          if (!stops && silent(toasts))
            fault('a press that did nothing and said nothing')
          const asks = s.count.passkeys - passkeys
          if (stops) {
            // Ended above.
          } else if (asking === 'waiting') {
            seen.waited++
            if (s.loading()) seen.early++
            if (!s.loading() && !s.waits()) fault('the bar waits for nothing')
          } else if (clear && asks !== 1 && s.count.failed === failed)
            fault(`no passkey, for a bar with nothing over it (${over})`)
          else if (clear && asks === 1) {
            if (over === 'help') seen.afterHelp++
            if (over === 'sheet') seen.afterSheet++
            if (closedNow) seen.soonAfter++
            if (s.rejected()) seen.overRejected++
            if (refusal) seen.afterRefusal++
            if (view === 'refused') afterDead++
            over = null
          }
          if (s.stored()) seen.unread++
        } else if (act === 4 && sheet) {
          const states = nameOf(flow.shown(sheet.tip))
          const view = flow.get()
          leftStart =
            !s.stored() &&
            view.name === 'start' &&
            flow.signedInStart() &&
            !s.opening()
          if (leftStart) leftPresses++
          if (
            view.name === 'start' ||
            (view.name === 'preparing' && !view.held)
          )
            pressed(states)
          flow.create()
          if (double) {
            seen.double++
            flow.create()
          }
          order.push(`press the sheet${double ? ' twice' : ''}: ${states}`)
        } else if (act === 5 && up) {
          closedNow = true
          s.stop(
            random() < 0.7 ? 'cancelled' : random() < 0.5 ? 'failed' : 'exists'
          )
          order.push('the passkey stops')
        } else if (act === 6 && sheet) {
          s.close()
          late = up
          over = 'sheet'
          order.push('close the sheet')
        } else if (act === 7 && s.leaving()) {
          s.takeDown()
          order.push('the sheet is gone')
        } else if (act === 8) {
          closedNow = false
          s.later(random() < 0.8 ? PASSKEY_HINT_MS : 240_000)
          late = up
          order.push('wait')
        } else if (act === 9 && sheet && up) {
          const states = nameOf(flow.shown(sheet.tip))
          const view = flow.get()
          if (random() < 0.5) flow.cancelPrompt()
          else {
            if (view.name === 'prompting' && view.again) pressed(states)
            flow.promptAgain()
            if (double) flow.promptAgain()
          }
          order.push(`Cancel, or Try again: ${states}`)
        } else if (act === 10) {
          // Out of sight and back: the line is let go, and kept ready again.
          for (const visibilityState of ['hidden', 'visible']) {
            Object.assign(document, { visibilityState })
            for (const heard of [...sight]) heard()
          }
          order.push('let go')
        } else if ((act === 11 || act === 12) && up && step > 6) {
          if (late) seen.late++
          // A session stored meanwhile: the server refuses the finish.
          const refused = s.stored()
          const accounts = s.count.accounts
          order.push(
            `the passkey is made${late ? ', late' : ''}${refused ? ', refused as signed in' : ''}`
          )
          await s.make()
          if (refused) {
            seen.refused++
            if (sentIds.size) fault('a tip sent from a refused passkey')
            if (s.count.accounts !== accounts)
              fault('an account opened from a refused passkey')
          } else if (sentNow() !== press.named)
            fault(`sends ${sentNow()}, pressed ${press.named}`)
        } else if (act === 13 && signedOut && random() < 0.1) {
          seen.elsewhere++
          s.signInElsewhere()
          keeps()
          order.push('signed in in another tab')
        } else if (act === 14 && s.opening()) {
          const well = random() < 0.6
          order.push(well ? 'the account opens' : 'no answer on the account')
          await s.openAccount(well)
        } else if (act === 15 && sheet) {
          const states = nameOf(flow.shown(sheet.tip))
          const view = flow.get().name
          if (view === 'account-failed' && !flow.retryEnded()) {
            seen.retried++
            pressed(states)
            flow.retry()
            if (double) flow.retry()
            order.push(`Try again: ${states}`)
          } else if (view === 'refused' && flow.signedInStart()) {
            const gone = !s.stored() && s.session() === null
            pressed(states)
            flow.retry()
            order.push(`Try again, refused: ${states}`)
            if (gone && flow.signedInStart())
              fault('a refused tip tried again for no one')
            if (gone) afterGone++
          }
        } else if (
          act === 16 &&
          !sheet &&
          !help &&
          !held &&
          signedOut &&
          chosen.passage &&
          firstTip.get().phase === 'idle'
        ) {
          seen.helped++
          s.openHelp(chosen)
          order.push(`open the wallet help: ${nameOf(chosen)}`)
        } else if (act === 17 && help && flow.get().name === 'start') {
          const states = nameOf(flow.shown(help.tip))
          pressed(states)
          flow.create()
          order.push(`press the help: ${states}`)
        } else if (act === 18 && help) {
          s.closeHelp()
          late = up
          over = 'help'
          order.push('close the wallet help')
        } else if (act === 19 && !s.stored() && random() < 0.3) {
          seen.stored++
          s.storeElsewhere()
          order.push('another tab stores its session, not read here yet')
        } else if (act === 20 && s.stored() && s.session() !== 'reader') {
          seen.left++
          const missed = random() < 0.5
          s.signOutElsewhere(missed)
          keeps()
          order.push(
            `signed out in another tab${missed ? ', missed here' : ''}`
          )
          // A start its refusal made, shown now, is gone at once.
          const shows = !missed && (s.sheet() || s.help())
          const now = flow.get()
          if (
            shows &&
            flow.signedInStart() &&
            (now.name === 'start' ||
              (now.name === 'refused' && now.reason === 'sign-in-again'))
          )
            fault('the signed-in start outlived its session')
        } else if (act === 22 && !sheet && !help && !up) {
          // A link to another article: a new page. Its bar is a new one (the
          // old one goes, and ends its press's wait), or, at times, the same
          // bar stays: its wait ends as it sees the page change, within the
          // time any page takes to show.
          seen.followed++
          const stays = random() < 0.5
          const wasWaiting = asking === 'waiting'
          const away = TIPS.filter((other) => other.path !== here.pathname)
          chosen = away[Math.floor(random() * away.length)]!
          if (!stays) {
            stopWait(ready)
            pageNow++
            letGo?.()
            letGo = null
            ready = { current: null }
            asking = false
          }
          here.pathname = chosen.path
          waiting = null
          keeps()
          order.push(
            `follow a link${stays ? ', the bar stays' : ''}: ${nameOf(chosen)}`
          )
          if (stays && wasWaiting) {
            seen.leftWaiting++
            s.later(PAGE_LOOK_MS)
            await settle()
            if (asking === 'waiting')
              fault('a press that waits on for a page left')
            else if (asking !== false)
              fault('words for a press whose page was left')
          }
        } else if (act === 23 && asking === 'waiting') {
          // Past a double tap, the press waits still: a later press, or
          // Escape, ends the wait, with nothing sent and the words said.
          s.later(SAME_PRESS_MS)
          if (asking === 'waiting') {
            seen.stoppedWait++
            const escape = random() < 0.5
            order.push(
              escape ? 'Escape while it waits' : 'press again while it waits'
            )
            if (escape) stopWait()
            else tap()
            await settle()
            await settle()
            if (typeof asking !== 'object' || asking === null)
              fault('a wait stopped with nothing said')
            if (s.up()) fault('a passkey asked for after its wait was stopped')
            waiting = null
            press = { named: null, asks: 0, accounts: 0 }
          }
        } else if (act === 21 && !s.rejected() && !s.stored()) {
          seen.rejected++
          s.storeRejected()
          order.push('a rejected token is stored alone')
        }
        // What was on its way comes, or not: at its own odds, in any order.
        if (s.loading() && random() < 0.15) {
          s.load()
          order.push('(the code is here)')
        }
        if (s.waits() && random() < 0.25) {
          const well = random() < 0.95
          if (!well) seen.noNext++
          s.arrive(well)
          order.push(well ? '(the challenge is here)' : '(no challenge comes)')
        }
        if (s.granting() && random() < 0.3) {
          s.grant()
          order.push('(the grant is answered)')
        }
        await settle()
        await settle()
        // The hand-off has the tip: its own state holds the line.
        if (asking === 'made') asking = false
        // A press that waited too long: our sheet, or the passkey in time.
        if (waiting && asking !== true && asking !== 'waiting') {
          if (waiting.since !== step) seen.tooLate++
          if (
            s.now() < waiting.until &&
            s.count.failed === waiting.failed &&
            !s.stored() &&
            s.session() === null
          )
            fault('our sheet, for a press whose passkey came in time')
          if (!s.sheet() && silent(toasts))
            fault('a press that waited ended in nothing')
          waiting = null
        }
        // This tab wants nothing and shows nothing: the browser's one place
        // is another tab's to take.
        if (
          act === 8 &&
          !chosen.passage &&
          asking !== true &&
          !s.sheet() &&
          !s.help() &&
          !s.leaving() &&
          !s.up() &&
          !s.opening() &&
          !s.granting() &&
          firstTip.get().phase === 'idle'
        ) {
          seen.idle++
          if (s.placed()) fault('an idle tab keeps the browser’s one place')
        }
        // Signed in in another tab: a sheet that waits for a press closes.
        const view = flow.get().name
        if (
          s.session() === 'someone else' &&
          s.sheet() &&
          ['start', 'other-tab', 'preparing', 'no-gift'].includes(view)
        )
          s.close()
        // Its passkey is made: the help closes, and the bar has the tip.
        if (s.help() && view === 'away') s.closeHelp()
        press.asks += s.count.passkeys - counted.passkeys
        press.accounts += s.count.accounts - counted.accounts
        counted = { ...s.count }
        if (press.asks > 1) fault('two passkeys asked for by one press')
        if (press.accounts > 1) fault('two accounts from one press')
        // Refused as signed in once: no passkey is asked for again until
        // the session leaves.
        if (s.refusals() > 1)
          fault('a passkey asked for again over a stored session')
        // The session left: a press on a start its refusal made sends
        // nothing, and the passkey start is back.
        if (leftStart) {
          if (flow.signedInStart())
            fault('the signed-in start outlived its session')
          if (sentIds.size)
            fault('a tip sent by a press after the session left')
        }
      }
      stopSend()
      // The press under way ends with its page, for the next order's.
      letGo?.()
      here.pathname = TIPS[0]!.path
      s.load()
      s.arrive(true)
      s.stop('cancelled')
      flow.stop()
      s.later(HELD_PRESS_MS)
      await settle()
      await settle()
      if (asking === true || asking === 'waiting') fault('a bar busy for ever')
    }
    dateNow.mockRestore()
    vi.stubGlobal('setTimeout', realTimers.set)
    vi.stubGlobal('clearTimeout', realTimers.clear)
    await new Promise((done) => setTimeout(done, 0))
    process.off('unhandledRejection', unheard)
    expect(unheard).not.toHaveBeenCalled()
    expect(wrong.slice(0, 3)).toEqual([])
    expect([...asked]).toEqual(['practice:warm'])
    // Each kind of order came often enough to mean something.
    expect(seen.sent).toBeGreaterThan(ORDERS / 20)
    for (const times of Object.values(seen)) expect(times).toBeGreaterThan(500)
    expect(leftPresses).toBeGreaterThan(20)
    expect(afterDead).toBeGreaterThan(20)
    expect(afterGone).toBeGreaterThan(20)
  }, 120_000)
})

const payeeIntent = tipIntent({
  path: '/tomas/ledger',
  articleId: 'a1',
  passage: null,
  amount: { cents: 100, display: '$1.00', short: '$1' },
  writer: 'Tomás Reyes',
})!

describe('the writer the page shows goes with the press', () => {
  // The orders above may end with a reader signed in.
  beforeEach(() => paymentsStore.setAuth('signed-out'))

  it('to the first-tip sheet the press opens', () => {
    const bar = {
      openFirstTip: vi.fn(() => true),
      tipFromPracticeHere: vi.fn(() => true),
    }
    expect(
      openPress(
        bar,
        payeeIntent,
        null,
        { title: 'The ledger', payTo: 'GWRITERPAYEE' },
        () => {},
        undefined
      )
    ).toBe(true)
    expect(bar.openFirstTip).toHaveBeenCalledWith(payeeIntent, {
      anchor: null,
      articleTitle: 'The ledger',
      payTo: 'GWRITERPAYEE',
    })
  })

  it('with the page the press was made on, when it is not the article', () => {
    const bar = {
      openFirstTip: vi.fn(() => true),
      tipFromPracticeHere: vi.fn(),
    }
    openPress(
      bar,
      payeeIntent,
      null,
      { title: 'The ledger', payTo: null, from: '/tomas' },
      () => {},
      undefined
    )
    expect(bar.openFirstTip).toHaveBeenCalledWith(
      payeeIntent,
      expect.objectContaining({ from: '/tomas' })
    )
  })

  it.each([
    ['on the writer’s page: that page', true, { from: here.pathname }],
    ['on the article: none', false, {}],
  ])(
    'when the press waited, and the sheet takes it, %s',
    async (_name, away, from) => {
      const open = vi.fn()
      Object.assign(page, { open, arm: async () => null })
      const taken = pressReady(
        { current: null },
        {
          kind: 'tip',
          article: {
            id: 'a1',
            href: '/tomas/ledger',
            title: 'The ledger',
            writer: { name: 'Tomás Reyes', payTo: 'GWRITERPAYEE' },
          } as never,
          passage: null,
          ceiling: { cents: 100, display: '$1.00', short: '$1' } as never,
          short: (amount) => ({ ...amount, display: amount.short! }),
          away,
          at: here.pathname,
          next: () => {},
          unasked: false,
        },
        null,
        () => () => {},
        () => {}
      )
      expect(taken).toBe(true)
      await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1))
      expect(open).toHaveBeenCalledWith(payeeIntent, {
        articleTitle: 'The ledger',
        payTo: 'GWRITERPAYEE',
        ...from,
      })
    }
  )

  it('to a ready press', () => {
    const press = vi.fn((_tip: unknown, _options: unknown) => true)
    const pressed = pressReady(
      { current: { press } as never },
      {
        kind: 'tip',
        article: {
          id: 'a1',
          href: '/tomas/ledger',
          title: 'The ledger',
          writer: { name: 'Tomás Reyes', payTo: 'GWRITERPAYEE' },
        } as never,
        passage: null,
        ceiling: { cents: 100, display: '$1.00', short: '$1' } as never,
        short: (amount) => ({ ...amount, display: amount.short! }),
        away: false,
        at: '/tomas/ledger',
        next: () => {},
        unasked: false,
      },
      null,
      () => () => {},
      () => {}
    )
    expect(pressed).toBe(true)
    expect(press.mock.calls[0]![1]).toMatchObject({
      articleTitle: 'The ledger',
      payTo: 'GWRITERPAYEE',
    })
  })
})
