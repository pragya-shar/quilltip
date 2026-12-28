/**
 * The passkeys sheet's own source (`components/you/passkeys/live.ts`) against
 * the functions it calls (`backup-sheet-world.ts`).
 */
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { CREATE_HOLD_MS } from '../../components/you/passkeys/live'
import { api } from '../../convex/_generated/api'
import type { Look } from '../../components/you/passkeys/flow'
import type {
  Ask,
  Made,
  Prepared,
  PromptStep,
  Removing,
} from '../../components/you/passkeys/prepared'
import {
  changedOutside,
  closeWorlds,
  keyOf,
  MINUTE,
  newPasskey,
  openWorlds,
  rule,
  signedInAgain,
  sourceOf,
  world,
  type World,
} from './backup-sheet-world'

/** The sheet's source with what the sheet would hold beside it. */
function sheetOf(w: World) {
  const source = sourceOf(w)
  const { live } = source
  const { signal } = new AbortController()
  let held: Prepared | null = null
  let made: Made | null = null
  /** The removal the next approval belongs to. */
  let of: Removing = 'open'
  const askOf = (name: PromptStep): Ask =>
    name === 'remove'
      ? { step: name, of }
      : name === 'check' || name === 'approve'
        ? { step: name, made: made! }
        : { step: name }
  const ready = async (name: PromptStep) => {
    const got = await live.ready(askOf(name), held, signal)
    held = 'held' in got ? got.held : null
    return got
  }
  const press = async () => {
    const end = await live.press(held!, signal)
    if (end.end === 'next') ({ made } = end)
    if (end.end !== 'cancelled') held = null
    if (end.end === 'answered') of = 'open'
    return end
  }
  return {
    ...source,
    ready,
    press,
    /** As the sheet does it: ready first, then the press. */
    step: async (name: PromptStep) => {
      expect(await ready(name), name).toHaveProperty('held')
      return press()
    },
    look: async (at: Look) => {
      const got = await live.look(at, signal)
      held = got.held ?? null
      if (at !== 'account') of = at
      return got
    },
  }
}

beforeEach(openWorlds)
afterEach(closeWorlds)

const later = (ms: number) => vi.setSystemTime(Date.now() + ms)
const done = (action: 'add' | 'remove', onlyStayKeyVerified = false) => ({
  end: 'answered',
  answer: { kind: 'done', action, onlyStayKeyVerified },
})

test('a backup is added with three prompts and tested with a fourth', async () => {
  const w = await world()
  const s = sheetOf(w)
  expect(await s.step('create')).toMatchObject({ end: 'next' })
  const [first, backup] = s.device.holds
  // The ledger is read before what came with the check can be approved.
  expect(await s.step('check')).toMatchObject({
    end: 'next',
    held: { step: 'approve', until: 0 },
  })
  expect(await s.step('approve')).toEqual(done('add'))
  expect(w.chain.state.signed).toBe(1)
  expect((await s.mine())!.passkeys.map((k) => [k.here, k.tested])).toEqual([
    [true, true],
    [false, false],
  ])

  // The device offers both. The first one tests nothing.
  expect(await s.step('test')).toEqual({
    end: 'answered',
    answer: { kind: 'needs_test' },
  })
  s.device.picks = backup!
  expect(await s.step('test')).toEqual(done('add'))
  expect((await s.mine())!.passkeys.every((k) => k.tested)).toBe(true)
  expect(s.device.limits).toEqual([
    [backup!.id],
    [first!.id],
    // As at a sign-in: any passkey of the site.
    null,
    null,
  ])
})

test('an older sign-in makes a backup too, and an ended one makes none', async () => {
  const s = sheetOf(await world())
  later(50 * MINUTE)
  for (const name of ['create', 'check'] as const)
    expect(await s.step(name)).toMatchObject({ end: 'next' })
  expect(await s.step('approve')).toEqual(done('add'))
  // The session of this world ends an hour after its start.
  const over = sheetOf(await world())
  later(11 * MINUTE)
  expect(await over.ready('create')).toEqual({
    answer: { kind: 'sign_in_again' },
  })
})

test('a closed approval prompt asks the server for nothing, and a later one is prepared anew', async () => {
  const w = await world()
  const s = sheetOf(w)
  await s.step('create')
  await s.step('check')
  const [first] = s.device.holds
  s.device.holds = s.device.holds.slice(1)
  expect(await s.step('approve')).toEqual({ end: 'cancelled' })
  s.device.holds.unshift(first!)
  const before = s.called.length
  expect(await s.ready('approve')).toHaveProperty('held')
  expect(s.called.length).toBe(before)

  // Its time is over: another request for the same new passkey.
  later(3 * MINUTE)
  w.chain.state.ledger += 36
  expect(await s.step('approve')).toEqual(done('add'))
  expect(s.called.slice(before)).toEqual([
    'completeAddProofAndPrepare',
    'submitAdd',
  ])
  expect(s.device.holds).toHaveLength(2)
})

test('a new passkey that waited too long is not approved', async () => {
  const s = sheetOf(await world())
  await s.step('create')
  await s.step('check')
  later(9 * MINUTE)
  expect(await s.ready('approve')).toEqual({
    answer: { kind: 'retry_now', lostStillWorks: false },
  })
})

test('a lost passkey is removed, and the answer carries the proof', async () => {
  const w = await world({ backup: 'tested' })
  const s = sheetOf(w)
  const lost = (await s.mine())!.passkeys.find((k) => !k.here)!
  const plan = await s.look({ lost: lost.id })
  expect(plan).toMatchObject({
    answer: {
      kind: 'next_step',
      doneCount: 0,
      totalToday: 1,
      remainingTomorrow: 0,
      nextUsesEndDate: false,
    },
    held: { until: expect.any(Number) },
  })
  expect(await s.step('remove')).toEqual(done('remove', true))
  expect(w.chain.state.signed).toBe(1)
  expect(await s.mine()).toMatchObject({
    passkeys: [{ here: true }],
    now: null,
  })
  // Prepared once: the look held what the press needed.
  expect(s.called).toEqual(['prepareRemoval', 'submitRemoval'])
})

test('another sheet goes on with a removal of two steps, without the lost passkey’s name', async () => {
  const w = await world({ backup: 'tested' })
  // The lost passkey stands in two rules on the account.
  w.chain.state.rules.push(rule(2, keyOf(w.k1)))
  w.chain.state.next = 3
  const s = sheetOf(w)
  const lost = (await s.mine())!.passkeys.find((k) => !k.here)!
  expect(await s.look({ lost: lost.id })).toMatchObject({
    answer: { doneCount: 0, totalToday: 2 },
  })
  w.chain.state.lands = false
  expect(await s.step('remove')).toEqual({
    end: 'answered',
    answer: { kind: 'waiting', left: { step: 1, today: 2, tomorrow: 0 } },
  })
  // The live read, which a sheet opened now would show, says the same.
  expect((await s.mine())!.now).toEqual({
    kind: 'waiting',
    left: { step: 1, today: 2, tomorrow: 0 },
  })
  await w.chain.land()

  const again = sheetOf(w)
  const mine = (await again.mine())!
  expect(mine.passkeys).toHaveLength(1)
  expect(mine.now).toMatchObject({
    kind: 'unfinished_removal',
    variant: 'chain_unreadable',
    cause: 'removal',
    mode: 'act',
  })
  // A button for a passkey added outside Quilltip never goes on with it.
  const stale = await sheetOf(w).look('added')
  expect(stale.answer).not.toMatchObject({ kind: 'next_step' })
  expect(stale).not.toHaveProperty('held')
  expect(await again.look('open')).toMatchObject({
    answer: { kind: 'next_step', doneCount: 1, totalToday: 2 },
    held: { until: expect.any(Number) },
  })
  expect(await again.step('remove')).toEqual(done('remove', true))
  expect((await again.mine())!.now).toBeNull()
})

test('a sign-in with a password shows nothing of an open removal, and one with the passkey that stays goes on with the same step', async () => {
  const w = await world({ backup: 'tested' })
  w.chain.state.rules.push(rule(2, keyOf(w.k1)))
  w.chain.state.next = 3
  const s = sheetOf(w)
  const lost = (await s.mine())!.passkeys.find((k) => !k.here)!
  await s.look({ lost: lost.id })
  await s.step('remove')
  const open = await s.mine()
  const next = {
    answer: { kind: 'next_step', doneCount: 1, totalToday: 2 },
    held: { until: expect.any(Number) },
  }
  expect(await sheetOf(w).look('open')).toMatchObject(next)

  const byPassword = await signedInAgain(w, 'password')
  const other = sheetOf(byPassword)
  expect(await other.mine()).toBeNull()
  // The profile still says that a removal is open: You has its row.
  const profile = await byPassword.t
    .withIdentity({
      subject: `${byPassword.ids.userId}|${byPassword.ids.sessionId}`,
    })
    .query(api.users.getCurrentUser, {})
  expect(profile).toMatchObject({
    passkeyBackup: { state: 'closed_removal', closedMode: 'act' },
  })
  expect(await other.look('open')).toMatchObject({
    answer: { kind: 'sign_in_again' },
  })

  const back = sheetOf(await signedInAgain(byPassword, 'passkey'))
  expect(await back.mine()).toEqual(open)
  expect(await back.look('open')).toMatchObject(next)
  expect(await back.step('remove')).toEqual(done('remove', true))
})

test('a second step that does not go through is asked for once more', async () => {
  const w = await world({ backup: 'tested' })
  w.chain.state.rules.push(rule(2, keyOf(w.k1)))
  w.chain.state.next = 3
  const s = sheetOf(w)
  const lost = (await s.mine())!.passkeys.find((k) => !k.here)!
  await s.look({ lost: lost.id })
  await s.step('remove')
  w.chain.state.lands = false
  await s.look('open')
  expect(await s.step('remove')).toMatchObject({
    answer: { kind: 'waiting' },
  })
  await w.chain.fail()
  // The live read says only that the account is still closed.
  expect((await s.mine())!.now).toMatchObject({
    kind: 'unfinished_removal',
    variant: 'chain_unreadable',
    cause: 'removal',
  })
  expect(await s.look('open')).toMatchObject({
    answer: { kind: 'next_step', doneCount: 1 },
  })
})

test('a passkey added outside Quilltip is removed, and both of the person’s own stay', async () => {
  const w = await world({ backup: 'tested' })
  const stranger = await newPasskey('c3RyYW5nZXI')
  const own = w.chain.state.rules
  await changedOutside(w, [...own, rule(2, keyOf(stranger))])
  const s = sheetOf(w)
  expect((await s.mine())!.now).toMatchObject({
    kind: 'unfinished_removal',
    cause: 'outside',
    mode: 'act',
  })
  expect(await s.look('account')).toMatchObject({
    answer: { variant: 'other_rule_active', cause: 'outside', mode: 'act' },
    added: true,
  })
  expect(await s.look('added')).toMatchObject({
    answer: { kind: 'next_step', doneCount: 0, totalToday: 1 },
    held: { until: expect.any(Number) },
  })
  expect(await s.step('remove')).toEqual(done('remove'))
  expect(w.chain.state.rules).toEqual(own)
  const mine = (await s.mine())!
  expect(mine.passkeys).toHaveLength(2)
  expect(mine.now).toBeNull()
})

test('with the switch off, the list still shows how a change ended', async () => {
  const removing = await world({ backup: 'tested' })
  vi.stubEnv('PASSKEY_BACKUP', '')
  const s = sheetOf(removing)
  const lost = (await s.mine())!.passkeys.find((k) => !k.here)!
  await s.look({ lost: lost.id })
  expect(await s.step('remove')).toEqual(done('remove', true))
  expect(await s.mine()).toMatchObject({
    addEnabled: false,
    passkeys: [{ here: true }],
    now: null,
  })
  expect(await s.look('account')).toEqual({ answer: 'none' })
})

test('with the switch off, the list still shows how an outside change ended', async () => {
  const one = await world()
  const stranger = await newPasskey('c3RyYW5nZXI')
  await changedOutside(one, [
    ...one.chain.state.rules,
    rule(1, keyOf(stranger)),
  ])
  vi.stubEnv('PASSKEY_BACKUP', '')
  const s = sheetOf(one)
  await s.look('added')
  expect(await s.step('remove')).toEqual(done('remove', true))
  expect(await s.mine()).toMatchObject({ passkeys: [{}], now: null })
})

test('with the switch turned off meanwhile, a backup that is not added leaves the list', async () => {
  const adding = await world()
  const s = sheetOf(adding)
  adding.chain.state.lands = false
  for (const name of ['create', 'check', 'approve'] as const) await s.step(name)
  vi.stubEnv('PASSKEY_BACKUP', '')
  expect((await s.mine())!.now).toEqual({ kind: 'waiting' })
  await adding.chain.fail()
  expect(await s.mine()).toMatchObject({
    passkeys: [{ here: true }],
    now: null,
  })
})

test('what does not go through leaves the list as it was, and no word of a change', async () => {
  const removing = await world({ backup: 'tested' })
  const s = sheetOf(removing)
  const before = (await s.mine())!
  const lost = before.passkeys.find((k) => !k.here)!
  removing.chain.state.lands = false
  await s.look({ lost: lost.id })
  await s.step('remove')
  expect(await s.mine()).toMatchObject({
    passkeys: [{ here: true }],
    now: { kind: 'waiting' },
  })
  await removing.chain.fail()
  expect(await s.mine()).toEqual(before)

  const adding = await world()
  const a = sheetOf(adding)
  adding.chain.state.lands = false
  for (const name of ['create', 'check', 'approve'] as const) await a.step(name)
  expect((await a.mine())!.now).toEqual({ kind: 'waiting' })
  await adding.chain.fail()
  expect(await a.mine()).toMatchObject({
    passkeys: [{ here: true, tested: true }],
    now: null,
  })
})

test('while something added outside Quilltip is still there, the account stays closed', async () => {
  const w = await world({ backup: 'tested' })
  const own = w.chain.state.rules
  const stranger = await newPasskey('c3RyYW5nZXI')
  await changedOutside(w, [...own, rule(2, keyOf(stranger))])
  const s = sheetOf(w)
  w.chain.state.lands = false
  await s.look('added')
  await s.step('remove')
  expect((await s.mine())!.now).toEqual({ kind: 'waiting' })
  await w.chain.fail()
  expect((await s.mine())!.now).toMatchObject({
    kind: 'unfinished_removal',
    cause: 'outside',
  })
  // It can be asked for again: the sheet says that this one did not go through.
  expect(await s.look('account')).toMatchObject({
    answer: { variant: 'other_rule_active', cause: 'outside', mode: 'act' },
    added: true,
  })
})

test('a passkey of the person’s own that another tool changed is not taken for an added one', async () => {
  const w = await world({ backup: 'tested' })
  const [first, second] = w.chain.state.rules
  await changedOutside(w, [{ ...first!, validUntil: 5_000 }, second!])
  const s = sheetOf(w)
  expect(await s.look('account')).toMatchObject({
    answer: { cause: 'outside' },
    added: false,
  })
  expect(w.chain.state.signed).toBe(0)
})

test('a read of an account with nothing open says so', async () => {
  const s = sheetOf(await world({ backup: 'tested' }))
  expect(await s.look('account')).toEqual({ answer: 'none' })
  // Nothing to go on with: the account is read in the same go.
  expect(await s.look('open')).toEqual({ answer: 'none' })
  expect(s.called).toEqual([
    'inspectAccount',
    'prepareRemoval',
    'inspectAccount',
  ])
})

test('the options of a prompt are used again while they hold, and not after', async () => {
  const s = sheetOf(await world())
  const first = await s.ready('create')
  expect(first).toMatchObject({ held: { until: Date.now() + CREATE_HOLD_MS } })
  later(CREATE_HOLD_MS - 1_000)
  expect(await s.ready('create')).toEqual(first)
  expect(s.called).toEqual(['startAddBackup'])
  later(1_000)
  expect(await s.press()).toEqual({ end: 'stale' })
  await s.ready('create')
  expect(s.called).toEqual(['startAddBackup', 'startAddBackup'])
})

test('a test is begun once while its options hold', async () => {
  const s = sheetOf(await world({ backup: 'untested' }))
  const first = await s.ready('test')
  expect(first).toHaveProperty('held')
  later(MINUTE)
  expect(await s.ready('test')).toEqual(first)
  expect(s.called).toEqual(['beginProveBackup'])
})

test('a change that can still be approved is not replaced by another one', async () => {
  const w = await world({ backup: 'tested' })
  const s = sheetOf(w)
  const lost = (await s.mine())!.passkeys.find((k) => !k.here)!
  const { held } = await s.look({ lost: lost.id })
  if (held?.step !== 'remove') throw new Error('nothing prepared')
  // The ledger ran ahead: it cannot be held longer than it is.
  w.chain.state.ledger = held.change.signatureExpirationLedger - 1
  expect(await s.ready('remove')).toEqual({ held })
  expect(s.called).toEqual(['prepareRemoval'])
  later(3 * MINUTE)
  const next = await s.ready('remove')
  expect(next).toHaveProperty('held')
  expect(next).not.toEqual({ held })
  expect(s.called).toEqual(['prepareRemoval', 'prepareRemoval'])
})
