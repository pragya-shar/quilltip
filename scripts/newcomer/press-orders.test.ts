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
// press. The orders are random and the same on every run.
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
  /** The wallet sheet's help with the same tip's passkey in it
   * (components/read/sheets/PasskeyHere.tsx): not a sheet of the flow's. */
  let help: { tip: TipIntent; body: object } | null = null
  let opened = 0
  /** The account being opened, until it is answered. */
  let account: {
    opened: (made: { account: string; user: string }) => void
    failed: (error: unknown) => void
  } | null = null
  const count = { passkeys: 0, accounts: 0 }
  /** Who is signed in in this browser, as this page has read it. */
  let session: string | null = null
  /** A live session is stored in this browser (its token and its refresh
   * token), read or not (lib/passkey/signedInHere.ts). */
  let stored = false
  /** A token the server rejected is stored alone: no session. */
  let rejected = false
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
    // As the passkey step: a stored live session refuses before any
    // prompt, and one stored during the prompt is refused at the finish.
    createPasskey: () =>
      stored
        ? (refusals++,
          refused++,
          Promise.reject(new NewcomerError('signed-in')))
        : new Promise<CreatedPasskey>((made, stopped) => {
            count.passkeys++
            prompt = { made, stopped }
          }),
    openAccount: () =>
      new Promise((opened, failed) => {
        count.accounts++
        account = { opened, failed }
      }),
    deviceKey: async () => ({ publicKey: 'key', extractable: false }),
    grantGift: async () => ({ ok: true }),
    registerGiftKey: async () => ({ ok: true }),
    giftKey: async () => ({ held: false }),
    forgetGiftKey: async () => {},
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
    sessionUser: () => session,
    signedIn: () => stored,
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
    count,
    up: () => prompt !== null,
    opening: () => account !== null,
    session: () => session,
    signInElsewhere: () => {
      session = 'someone else'
      stored = true
    },
    /** Another tab stored its session; this page has not read it yet. */
    storeElsewhere: () => void (stored = true),
    /** Another tab signed out: nothing is stored, and the page reads it. */
    signOutElsewhere: () => {
      session = null
      stored = false
      refusals = 0
      flow.sessionChanged()
    },
    /** A token the server rejected, stored alone. */
    storeRejected: () => void (rejected = true),
    stored: () => stored,
    rejected: () => rejected,
    refusals: () => refusals,
    refused: () => refused,
    async openAccount(well: boolean) {
      const asked = account!
      account = null
      if (well) {
        // The new account's own sign-in replaces any other here.
        session = 'reader'
        stored = true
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
      if (stored) {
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
      elsewhere: 0,
      retried: 0,
      helped: 0,
      afterHelp: 0,
      afterSheet: 0,
      stored: 0,
      left: 0,
      rejected: 0,
      refused: 0,
    }
    /** Presses on a start whose session left before the page showed it
     * (a closed sheet, or a refusal answered after the sign-out): rare. */
    let leftPresses = 0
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
      const fault = (what: string) => wrong.push({ what, order })
      let chosen = TIPS[0]!
      /** The last press: what its button named, and what came of it. */
      let press = { named: null as string | null, asks: 0, accounts: 0 }
      let tips = 0
      /** The bar itself asked for the passkey: it holds its line. */
      let held = false
      /** Something happened since the passkey was asked for. */
      let late = false
      /** The bar's press was made ready, and nothing let it go since. */
      let ready = false
      /** The refusals counted when the bar was made ready. */
      let readyAt = 0
      /** A refusal since the bar was made ready, or its signed-in start,
       * let go of its press. */
      const letGo = () => {
        if (s.refused() !== readyAt) ready = false
        if (s.refusals() > 0 && flow.signedInStart()) ready = false
      }
      /** What last opened and closed over the bar since then. */
      let over: 'help' | 'sheet' | null = null
      let counted = { ...s.count }
      const pressed = (named: string) => {
        press = { named, asks: 0, accounts: 0 }
        tips = 0
        late = false
      }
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
          random() < 0.1
            ? 19 + Math.floor(random() * 3)
            : Math.floor(random() * 19)
        /** This step presses a start whose session has left. */
        let leftStart = false
        const double = random() < 0.3
        const sheet = s.sheet()
        const help = s.help()
        const up = s.up()
        const signedOut = s.session() === null
        if (!up) held = false
        if (act === 0 && !held && !sheet && !help) {
          flow.disarm()
          ready = false
          chosen = TIPS[Math.floor(random() * TIPS.length)]!
          order.push(`choose ${nameOf(chosen)}`)
        } else if (act === 1 && signedOut) {
          // A refusal's signed-in start takes no ready press.
          ready = !flow.signedInStart()
          readyAt = s.refused()
          void flow.arm()
          over = null
          order.push('make ready')
        } else if ((act === 2 || act === 3) && !sheet && !help && signedOut) {
          // The bar's press, then its fall back to the sheet.
          const named = nameOf(chosen)
          // With no line, its passkey is asked for at the press.
          if (!chosen.passage) {
            // A passkey that stopped and has not settled yet: this arm
            // finds it still asking and makes nothing ready; its own end
            // makes the press ready again, a moment later.
            const settling = flow.get().name === 'prompting'
            ready = !flow.signedInStart() && !settling
            readyAt = s.refused()
            await flow.arm()
            over = null
          }
          const tap = () => flow.pressNow(chosen)
          // A line's challenge and its place are here a moment after it is
          // chosen; a press with none waited for both.
          if (ready && chosen.passage) {
            await settle()
            await settle()
          }
          letGo()
          const { name: before } = flow.get()
          const opened = s.sheet() !== null
          const taken = tap()
          if (
            ready &&
            !taken &&
            !opened &&
            !s.leaving() &&
            (before === 'start' || before === 'preparing')
          )
            fault(`the sheet, for a bar that was ready (over it: ${over})`)
          if (ready && taken && !up) {
            if (over === 'help') seen.afterHelp++
            if (over === 'sheet') seen.afterSheet++
          }
          if (taken && !up) {
            pressed(named)
            held = true
          } else if (taken && named !== press.named)
            fault(`took ${named} for ${press.named}`)
          // Over a sheet that the first one opened, there is no bar to press.
          if (double && taken && !s.sheet()) {
            seen.double++
            if (!tap()) fault('the second press was another press')
          }
          if (!taken) s.open(chosen)
          order.push(`press the bar${double ? ' twice' : ''}: ${named}`)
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
          const long = random() >= 0.8
          s.later(long ? 240_000 : PASSKEY_HINT_MS)
          // Its challenge is older than the server keeps.
          if (long) ready = false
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
          flow.disarm()
          ready = false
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
          flow.disarm()
          ready = false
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
          letGo()
          s.signOutElsewhere()
          order.push('signed out in another tab')
          // A start its refusal made, shown now, is gone at once.
          const shows = s.sheet() || s.help()
          if (shows && flow.get().name === 'start' && flow.signedInStart())
            fault('the signed-in start outlived its session')
        } else if (act === 21 && !s.rejected()) {
          seen.rejected++
          s.storeRejected()
          order.push('a rejected token is stored alone')
        }
        if (random() < 0.7) await settle()
        // Refused as signed in: the bar's press is let go.
        letGo()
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
      flow.stop()
    }
    expect(wrong.slice(0, 3)).toEqual([])
    // Each kind of order came often enough to mean something.
    expect(seen.sent).toBeGreaterThan(ORDERS / 20)
    for (const times of Object.values(seen)) expect(times).toBeGreaterThan(500)
    expect(leftPresses).toBeGreaterThan(20)
  }, 120_000)
})
