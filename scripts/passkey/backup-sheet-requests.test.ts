// @vitest-environment happy-dom
/**
 * The passkeys sheet as a page draws it, against the functions it calls
 * (`backup-sheet-world.ts`), where requests are slow and come back in another
 * order. Whatever happens, a press signs what the screen names, or nothing.
 */
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { getFunctionName } from 'convex/server'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { PasskeysFlow } from '../../components/you/passkeys/PasskeysFlow'
import type { PasskeysSource } from '../../components/you/passkeys/source'
import type { LiveDeps } from '../../components/you/passkeys/live'
import type { MyPasskeys } from '../../lib/passkey/backupAnswers'
import {
  changedOutside,
  closeWorlds,
  keyOf,
  newPasskey,
  openWorlds,
  rule,
  sourceOf,
  world,
  type World,
} from './backup-sheet-world'

// Every press here is meant for the screen it is made on. On a slow machine
// a step takes longer than a press counts as recent, and the sheet would hold
// the next one: that hold has its own cases (settling-presses.test.tsx).
vi.mock('@/system/pressGuard', async (original) => ({
  ...(await original<object>()),
  SELF_CLOSE_HOLD_MS: 0,
}))

const LOST = 'I lost this passkey'
const REMOVE_LOST = 'Remove the passkey'
const REMOVE_ADDED = 'Remove that passkey'
const ADD = 'Add a backup passkey'
const UNCHANGED = 'This did not go through, and nothing changed.'

const moment = () => new Promise((r) => setTimeout(r, 4))
const PATIENCE_MS = 3_000
/** Waits by the machine's own clock: the cases stand still in `Date`. */
async function until(is: () => boolean, what: string) {
  const start = performance.now()
  while (!is()) {
    if (performance.now() - start > PATIENCE_MS) throw new Error(`no ${what}`)
    await moment()
  }
}

type Slow = {
  /** The page has sent it. */
  sent: boolean
  arrive: () => void
  reply: () => void
}
type Gate = { its: Slow; arrives: Promise<void>; replies: Promise<void> }

/** The way to the server: named calls wait on it, there and back, until the
 * case lets them go. */
function wayOf() {
  const gates = new Map<string, Gate[]>()
  const changes = new Map<string, (got: object) => object>()
  /** Calls the server or this page works on now. */
  let running = 0
  const work = async <T>(call: () => Promise<T>) => {
    running += 1
    try {
      return await call()
    } finally {
      running -= 1
    }
  }
  const through = (convex: LiveDeps['convex']) =>
    ({
      action: async (fn: never, args: never) => {
        const name = getFunctionName(fn).split(':')[1]!
        const gate = gates.get(name)?.shift()
        if (gate) gate.its.sent = true
        await gate?.arrives
        const got = await work(() => convex.action(fn, args) as Promise<object>)
        await gate?.replies
        return changes.get(name)?.(got) ?? got
      },
      mutation: (fn: never, args: never) =>
        work(() => convex.mutation(fn, args)),
    }) as unknown as LiveDeps['convex']
  return {
    through,
    busy: () => running > 0,
    /** The next call of this name that nothing holds yet. */
    slow(name: string): Slow {
      const its = { sent: false } as Slow
      const gate = {
        its,
        arrives: new Promise<void>((r) => (its.arrive = r)),
        replies: new Promise<void>((r) => (its.reply = r)),
      }
      gates.set(name, [...(gates.get(name) ?? []), gate])
      return its
    },
    /** Every answer of this name is another one from now on. */
    change(name: string, to: ((got: object) => object) | null) {
      if (to) changes.set(name, to)
      else changes.delete(name)
    },
  }
}

const opened: { close: () => void }[] = []

/** An open sheet: the live read is drawn again after every change. */
async function open(w: World, way = wayOf()) {
  const s = sourceOf(w, way.through)
  const source = {
    ...s.live,
    usePasskeys: () => ({ status: 'loading' }),
    useSignOut: () => async () => {},
  } as unknown as PasskeysSource
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  let seen = ''
  let gone = false
  const read = async () => {
    const mine = (await s.mine()) as MyPasskeys
    if (gone || JSON.stringify(mine) === seen) return
    seen = JSON.stringify(mine)
    root.render(
      createElement(PasskeysFlow, { mine, source, signOutFirst: null })
    )
  }
  /** Everything that can happen now has happened. */
  const rest = async () => {
    for (let still = 0; still < 4; still = way.busy() ? 0 : still + 1) {
      await moment()
      await read()
    }
  }
  const screen = () =>
    host.querySelector('.qt-passkeys')?.getAttribute('data-screen') ?? ''
  const button = (label: string) =>
    [...host.querySelectorAll('button')].find(
      (b) =>
        b.textContent?.trim() === label &&
        b.getAttribute('aria-busy') !== 'true' &&
        b.getAttribute('aria-disabled') !== 'true' &&
        !b.disabled
    )
  const sheet = {
    ...s,
    rest,
    screen,
    button,
    text: () => host.textContent ?? '',
    async press(label: string, on?: string) {
      const ready = () => !!button(label) && (!on || screen() === on)
      const start = performance.now()
      while (!ready() && performance.now() - start < PATIENCE_MS) await rest()
      await until(ready, `"${label}" to press on "${on ?? screen()}"`)
      button(label)!.click()
      await rest()
    },
    close() {
      if (gone) return
      gone = true
      root.unmount()
      host.remove()
    },
  }
  opened.push(sheet)
  await read()
  await rest()
  return sheet
}

/** A second tool added a passkey, and the account closed. */
async function addedOutside(w: World) {
  const stranger = await newPasskey('c3RyYW5nZXI')
  const { rules, next } = w.chain.state
  await changedOutside(w, [...rules, rule(next, keyOf(stranger))])
}
const statuses = (w: World) =>
  w.t.run(async (ctx) =>
    (await ctx.db.query('passkeyBackupOps').collect()).map((op) => op.status)
  )
const stages = (w: World) =>
  w.t.run(async (ctx) =>
    (await ctx.db.query('passkeyBackupEnrollments').collect()).map(
      (one) => one.stage
    )
  )
/** The removals that can still be signed, by their reason. */
const live = (w: World) =>
  w.t.run(async (ctx) =>
    (await ctx.db.query('passkeyBackupOps').collect()).flatMap((op) =>
      op.status === 'prepared' ? [op.reason?.kind] : []
    )
  )

beforeEach(openWorlds)
afterEach(() => {
  for (const sheet of opened.splice(0)) sheet.close()
  document.body.replaceChildren()
  closeWorlds()
})

test('a removal of what was added outside never takes the person’s own passkey, however late an earlier look answers', async () => {
  const w = await world({ backup: 'tested' })
  const own = w.chain.state.rules
  const way = wayOf()
  const s = await open(w, way)
  const [first, second] = [
    way.slow('prepareRemoval'),
    way.slow('prepareRemoval'),
  ]
  await s.press(LOST)
  await s.press('Back')
  await addedOutside(w)
  await s.press(REMOVE_ADDED, 'unfinished-added')
  // The first one reaches the server after the second, and answers last.
  second.arrive()
  await s.rest()
  first.arrive()
  await s.rest()
  second.reply()
  await s.rest()
  first.reply()
  await s.rest()
  await s.press(REMOVE_ADDED, 'review-1-0')
  await until(() => s.called.includes('submitRemoval'), 'approval')
  await s.rest()
  expect(w.chain.state.rules).toEqual(own)
  expect(w.chain.state.signed).toBe(1)
  expect((await s.mine())!.passkeys).toHaveLength(2)
})

test('an approval of a new passkey is the one its screen prepared, however late an earlier one answers', async () => {
  const w = await world()
  const way = wayOf()
  const s = await open(w, way)
  const [first, second] = [
    way.slow('completeAddProofAndPrepare'),
    way.slow('completeAddProofAndPrepare'),
  ]
  await s.press(ADD)
  await s.press('Create the backup passkey')
  await s.press('Use the new passkey')
  await until(() => first.sent, 'first request')
  await s.press('Back')
  await s.press(ADD)
  const { length } = s.device.limits
  await s.press('Use the new passkey')
  await until(() => s.device.limits.length > length, 'second prompt')
  // Long enough for the page to send what follows from it.
  for (let i = 0; i < 5; i++) await s.rest()
  first.arrive()
  await s.rest()
  second.arrive()
  await s.rest()
  second.reply()
  await s.rest()
  first.reply()
  await s.rest()
  await s.press('Approve the backup passkey')
  await until(() => s.called.includes('submitAdd'), 'approval')
  await s.rest()
  expect(s.screen()).toBe('added')
  expect(w.chain.state.rules).toHaveLength(2)
  expect(w.chain.state.signed).toBe(1)
  expect(s.device.holds).toHaveLength(2)
})

test('a second press before the page has drawn does nothing', async () => {
  const w = await world({ backup: 'tested' })
  const s = await open(w)
  const twice = async (label: string) => {
    await until(() => !!s.button(label), `"${label}"`)
    const it = s.button(label)!
    it.click()
    it.click()
    await s.rest()
  }
  await twice(LOST)
  expect(s.called).toEqual(['prepareRemoval'])
  await twice(REMOVE_LOST)
  await until(() => s.screen() === 'removed', 'end')
  // One prompt, and it was the one that was answered.
  expect(s.device.limits).toHaveLength(1)
  expect(w.chain.state.signed).toBe(1)
  expect(s.called.filter((name) => name === 'submitRemoval')).toHaveLength(1)
})

describe('a sheet that is closed', () => {
  for (const late of ['on its way there', 'on its way back'] as const)
    test(`while a look is ${late} leaves nothing that can be signed`, async () => {
      const w = await world({ backup: 'tested' })
      const way = wayOf()
      const s = await open(w, way)
      const look = way.slow('prepareRemoval')
      if (late === 'on its way back') look.arrive()
      await s.press(LOST)
      s.close()
      look.arrive()
      look.reply()
      await s.rest()
      expect(await statuses(w)).toEqual(['cancelled'])

      // Opened again, it starts at the beginning, with nothing of that one.
      const again = await open(w)
      expect(again.screen()).toBe('home')
      await again.press(LOST)
      expect(again.screen()).toBe('review-1-0')
      expect(await statuses(w)).toEqual(['cancelled', 'prepared'])
    })

  test('while a new passkey is begun leaves nothing begun', async () => {
    const w = await world()
    const way = wayOf()
    const s = await open(w, way)
    const begin = way.slow('startAddBackup')
    await s.press(ADD)
    s.close()
    begin.arrive()
    begin.reply()
    await s.rest()
    expect(await stages(w)).toEqual(['cancelled'])
  })

  for (const late of ['on its way there', 'on its way back'] as const)
    test(`while the approval of a new passkey is ${late} leaves neither`, async () => {
      const w = await world()
      const way = wayOf()
      const s = await open(w, way)
      const prepare = way.slow('completeAddProofAndPrepare')
      if (late === 'on its way back') prepare.arrive()
      await s.press(ADD)
      await s.press('Create the backup passkey')
      await s.press('Use the new passkey')
      await until(() => prepare.sent, 'request')
      await s.rest()
      s.close()
      prepare.arrive()
      prepare.reply()
      await s.rest()
      expect(await stages(w)).toEqual(['cancelled'])
      // One that comes after the new passkey was let go prepares nothing.
      expect(await statuses(w)).toEqual(
        late === 'on its way back' ? ['cancelled'] : []
      )
    })

  test('lets go of what nobody approved, and of nothing else', async () => {
    const w = await world()
    const s = await open(w)
    await s.press(ADD)
    await s.press('Create the backup passkey')
    await s.press('Use the new passkey')
    await until(() => !!s.button('Approve the backup passkey'), 'approval')
    s.close()
    await s.rest()
    expect(await statuses(w)).toEqual(['cancelled'])
    expect(await stages(w)).toEqual(['cancelled'])

    // Sent, and not confirmed: that is the person's word, and it stays.
    w.chain.state.lands = false
    const sent = await open(w)
    await sent.press(ADD)
    await sent.press('Create the backup passkey')
    await sent.press('Use the new passkey')
    await sent.press('Approve the backup passkey')
    await until(() => sent.called.includes('submitAdd'), 'approval sent')
    await sent.rest()
    const calls = sent.called.length
    sent.close()
    await sent.rest()
    expect(sent.called).toHaveLength(calls)
    expect((await sent.mine())!.now).toEqual({ kind: 'waiting' })
  })
})

test('a look that was left before it was sent is not sent', async () => {
  const w = await world({ backup: 'tested' })
  const way = wayOf()
  const s = await open(w, way)
  const first = way.slow('prepareRemoval')
  // Three looks. The first one is on its way, and the others wait for it.
  await s.press(LOST)
  await s.press('Back')
  await s.press(LOST)
  await s.press('Back')
  await s.press(LOST)
  first.arrive()
  first.reply()
  await s.rest()
  expect(s.screen()).toBe('review-1-0')
  expect(s.called.filter((name) => name === 'prepareRemoval')).toHaveLength(2)
  expect(await statuses(w)).toEqual(['cancelled', 'prepared'])
})

test('a prompt that is answered after "Back" approves nothing', async () => {
  const w = await world({ backup: 'tested' })
  const own = w.chain.state.rules
  const s = await open(w)
  await s.press(LOST)
  await until(() => !!s.button(REMOVE_LOST), 'approval')
  // This device does not close its prompt when the page asks for it.
  s.button(REMOVE_LOST)!.click()
  s.button('Back')!.click()
  await s.rest()
  expect(s.device.limits).toHaveLength(1)
  expect(s.called).not.toContain('submitRemoval')
  expect(await statuses(w)).toEqual(['cancelled'])
  expect(w.chain.state.rules).toEqual(own)
  expect(s.screen()).toBe('home')
})

test('closing after an approval does not take it back', async () => {
  const w = await world({ backup: 'tested' })
  const way = wayOf()
  const s = await open(w, way)
  const submit = way.slow('submitRemoval')
  await s.press(LOST)
  await s.press(REMOVE_LOST)
  await until(() => submit.sent, 'approval sent')
  s.close()
  await s.rest()
  expect(s.called).toEqual(['prepareRemoval'])
  submit.arrive()
  submit.reply()
  await s.rest()
  expect(w.chain.state.rules).toHaveLength(1)
  expect(w.chain.state.signed).toBe(1)
})

test('a change that came too late to be approved is let go', async () => {
  const w = await world({ backup: 'tested' })
  const way = wayOf()
  const s = await open(w, way)
  way.change('prepareRemoval', (got) => ({ ...got, maxTime: 1 }))
  await s.press(LOST)
  await until(() => s.screen() === 'unclear', 'end')
  expect(s.device.limits).toEqual([])
  expect(new Set(await statuses(w))).toEqual(new Set(['cancelled']))
})

test('going back lets go of the change of the screen that was left', async () => {
  const w = await world({ backup: 'tested' })
  const s = await open(w)
  await s.press(LOST)
  expect(await statuses(w)).toEqual(['prepared'])
  await s.press('Back')
  expect(await statuses(w)).toEqual(['cancelled'])
})

describe('no prompt opens for a change the screen does not name', () => {
  type Names = { reason: string; passkeyId: string | null }
  const removal =
    (names: (own: Names) => Names) =>
    (got: object): object =>
      'names' in got ? { ...got, names: names(got.names as Names) } : got

  const others: [string, (own: Names) => Names][] = [
    ['another reason', (own) => ({ ...own, reason: 'stray' })],
    ['another passkey', (own) => ({ ...own, passkeyId: 'another' })],
    ['no passkey', (own) => ({ ...own, passkeyId: null })],
  ]
  for (const [what, names] of others)
    test(`a lost passkey, and the server prepared ${what}`, async () => {
      const w = await world({ backup: 'tested' })
      const way = wayOf()
      const s = await open(w, way)
      way.change('prepareRemoval', removal(names))
      await s.press(LOST)
      await s.press(REMOVE_LOST)
      expect(s.device.limits).toEqual([])
      expect(s.text()).toContain(UNCHANGED)
      expect(await statuses(w)).toEqual(['cancelled'])

      // Trying again is a new look, and that one is what the screen says.
      way.change('prepareRemoval', null)
      await s.press('Try again')
      await s.press(REMOVE_LOST)
      await until(() => s.screen() === 'removed', 'end')
      expect(w.chain.state.rules).toHaveLength(1)
    })

  test('what was added outside, and the server names a passkey of the person', async () => {
    const w = await world({ backup: 'tested' })
    const way = wayOf()
    const s = await open(w, way)
    const own = (await s.mine())!.passkeys[0]!.id
    way.change(
      'prepareRemoval',
      removal(() => ({ reason: 'lost', passkeyId: own }))
    )
    await addedOutside(w)
    await s.press(REMOVE_ADDED, 'unfinished-added')
    await s.press(REMOVE_ADDED, 'review-1-0')
    expect(s.device.limits).toEqual([])
    expect(s.text()).toContain(UNCHANGED)
    expect(w.chain.state.signed).toBe(0)
  })

  test('a new passkey, and the server prepared another one', async () => {
    const w = await world()
    const way = wayOf()
    const s = await open(w, way)
    way.change('completeAddProofAndPrepare', (got) =>
      'credentialId' in got ? { ...got, credentialId: 'another' } : got
    )
    await s.press(ADD)
    await s.press('Create the backup passkey')
    await s.press('Use the new passkey')
    const prompts = s.device.limits.length
    await s.press('Approve the backup passkey')
    expect(s.device.limits).toHaveLength(prompts)
    expect(s.text()).toContain(UNCHANGED)
    expect(w.chain.state.rules).toHaveLength(1)
  })
})

/**
 * Two looks with "Back" between them, and each look's way to the server and
 * back: every order these can come in, and a press at every moment of it where
 * the look the person is at has answered.
 */
describe('two looks, "Back" and two answers, in every order', () => {
  const PAGE = ['look 1', 'back', 'look 2'] as const
  type Event = (typeof PAGE)[number] | `${'arrive' | 'reply'} ${1 | 2}`
  const next = (done: readonly Event[]): Event[] => {
    const has = (event: Event) => done.includes(event)
    const page = PAGE.find((event) => !has(event))
    const ways = ([1, 2] as const).flatMap((n): Event[] =>
      !has(`look ${n}`)
        ? []
        : !has(`arrive ${n}`)
          ? [`arrive ${n}`]
          : !has(`reply ${n}`)
            ? [`reply ${n}`]
            : []
    )
    // Once the first look has answered, "Back" leaves its review.
    return page ? [page, ...ways] : ways
  }
  const orders: Event[][] = []
  const walk = (done: Event[]) => {
    if (done.length) orders.push(done)
    for (const event of next(done)) walk([...done, event])
  }
  walk([])

  test('that is 15 orders', () => {
    expect(orders.filter((order) => order.length === 7)).toHaveLength(15)
  })
  /** Where the look the person is at has answered: only there can a review
   * stand, and be pressed. */
  const moments = orders.filter((order) =>
    order.includes('look 2')
      ? order.includes('reply 2')
      : order.includes('reply 1') && !order.includes('back')
  )

  for (const second of ['added', 'lost'] as const)
    describe(`the second look is for ${second === 'added' ? 'what was added outside' : 'the lost passkey again'}`, () => {
      test.each(moments.map((order) => [order.join(', '), order] as const))(
        '%s',
        async (_, order) => {
          const w = await world({ backup: 'tested' })
          const mineAtFirst = w.chain.state.rules
          const way = wayOf()
          const s = await open(w, way)
          const looks = [way.slow('prepareRemoval'), way.slow('prepareRemoval')]
          for (const event of order) {
            if (event === 'look 1') await s.press(LOST)
            else if (event === 'back') await s.press('Back')
            else if (event === 'look 2') {
              if (second === 'added') {
                await addedOutside(w)
                await s.press(REMOVE_ADDED, 'unfinished-added')
              } else await s.press(LOST)
            } else {
              const [what, n] = event.split(' ') as ['arrive' | 'reply', string]
              looks[Number(n) - 1]![what]()
              await s.rest()
            }
            // Never two changes that can be signed.
            expect((await live(w)).length).toBeLessThanOrEqual(1)
          }
          const label = [REMOVE_LOST, REMOVE_ADDED].find((l) => s.button(l))
          if (s.screen() !== 'review-1-0' || !label) {
            expect(w.chain.state.signed).toBe(0)
            return
          }
          const before = w.chain.state.rules
          s.button(label)!.click()
          for (const look of looks) {
            look.arrive()
            look.reply()
          }
          await until(() => s.called.includes('submitRemoval'), 'approval')
          await s.rest()
          expect(s.screen()).toBe('removed')
          // The screen named one of them, and that one is gone.
          expect(w.chain.state.rules).toEqual(
            label === REMOVE_ADDED
              ? mineAtFirst
              : before.filter((r) => r.id !== 0)
          )
          expect(await live(w)).toEqual([])
        }
      )
    })
})
