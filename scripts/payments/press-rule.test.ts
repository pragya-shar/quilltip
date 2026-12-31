// @vitest-environment happy-dom
/**
 * One press between its button and the server's answers
 * (lib/payments/pressRule.ts): which ids and names it asks under, what each
 * call says of it, and what stays for the next press once it has ended.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OtherTips } from '@/lib/payments/crossedPress'
import { leftTips } from '@/lib/payments/leftTips'
import type { OutboxEntry } from '@/lib/payments/outbox'
import { pageLoad } from '@/lib/payments/pageLoad'
import {
  createPressRule,
  releaseEach,
  type ReleaseAnswer,
  type ToldTip,
} from '@/lib/payments/pressRule'
import { tipNumber } from '@/lib/payments/tipNumber'
import { tipOffers } from '@/lib/payments/tipOffers'

const ME = 'user-a|session-1'
const G = 'a'.repeat(16)
const at = (n: number) => `${G}:${n}`
const step = (from: number, to: number) => ({ from: at(from), to: at(to) })
const UUID =
  '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
const CHOICE = { articleId: 'a1', amountCents: 100, highlight: null }
const NOW = Date.UTC(2026, 11, 30, 12)

let compares: boolean
let told: ToldTip[]
/** Its button is on the page. */
let shows: boolean
const ruleOf = () =>
  createPressRule({
    pair: ME,
    comparesTips: () => compares,
    told: (tip) => {
      if (shows) told.push(tip)
      return shows
    },
  })
let rule: ReturnType<typeof ruleOf>
const clocks = () => ({ steady: performance.now(), wall: Date.now() })
const pass = (ms: number) => vi.advanceTimersByTime(ms)

/** A press on the button, and the entry that its page writes for it. */
function press(over: { seen?: string | null; waited?: boolean } = {}) {
  const { madeAt, ...begun } = rule.begin(CHOICE, {
    ...{ down: clocks(), seen: at(1), waited: false },
    ...over,
  })
  const entry: OutboxEntry = {
    ...{ userId: 'user-a', articleId: 'a1', passage: null, amountCents: 100 },
    ...{ estimate: '1', createdAt: Date.now(), meta: {} as never },
    ...{ load: pageLoad.mark() },
    ...begun,
  }
  return { entry, press: entry.press!, madeAt }
}
/** It ends with no tip, and its button says so. */
function ended(entry: OutboxEntry) {
  rule.leaves(entry)
  rule.offers(entry)
  pass(1_000)
}
const answer = (over: Partial<OtherTips> = {}): OtherTips => ({
  ...{ revision: step(1, 2), otherChangeAgoMs: null, otherOpen: [] },
  ...over,
})
/** The server's releases: what each id answers, and what was asked. */
function releases(says: Record<string, ReleaseAnswer> = {}) {
  const asked: { requestId: string; leftPressId?: string[] }[] = []
  const release = async (args: (typeof asked)[number]) => {
    asked.push(args)
    return says[args.requestId] ?? true
  }
  return { asked, release }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  window.localStorage.clear()
  leftTips.clear()
  tipOffers.clear()
  tipNumber.keepOnly(null)
  compares = true
  told = []
  shows = true
  rule = ruleOf()
  tipNumber.took(ME, at(1))
  pass(1_000)
})
afterEach(() => {
  vi.useRealTimers()
  window.localStorage.clear()
})

describe('a press on a button', () => {
  it('that offers no tip again is a tip of its own, under an id with the number it knew', () => {
    const { entry, madeAt } = press()
    expect(entry.requestId).toMatch(new RegExp(`^${G}-${UUID}$`))
    expect(entry).not.toHaveProperty('replacesRequestId')
    expect(entry.press).toMatchObject({ seen: at(1), waited: false, names: [] })
    expect(entry.press!.id).toMatch(new RegExp(`^${UUID}$`))
    expect(entry.press).not.toHaveProperty('first')
    // No server can have prepared it before.
    expect(madeAt).toBeNull()
  })

  it('before the page knew a number names itself in its id', () => {
    tipNumber.keepOnly(null)
    const { entry } = press({ seen: null })
    expect(entry.requestId).toBe(`none-${entry.press!.id}`)
  })

  it('that offers a tip again goes on with it: the same ids, every press before, and the first one', () => {
    const one = press().entry
    ended(one)
    const two = press()
    expect(two.entry.requestId).toBe(one.requestId)
    expect(two.press).toMatchObject({
      names: [one.press!.id],
      first: one.press!.id,
      madeAt: one.press!.madeAt,
    })
    expect(two.madeAt).toEqual(one.press!.madeAt)
    ended({ ...two.entry, requestId: 'next', replacesRequestId: one.requestId })
    const three = press()
    expect(three.entry).toMatchObject({
      requestId: 'next',
      replacesRequestId: one.requestId,
    })
    expect(three.press).toMatchObject({
      names: [two.press.id, one.press!.id],
      first: one.press!.id,
    })
  })

  it('goes on with what another page load of this session left', () => {
    const one = press().entry
    rule.leaves(one)
    pass(1_000)
    // Its own button never offered it.
    tipOffers.clear()
    const two = press()
    expect(two.entry.requestId).toBe(one.requestId)
    expect(two.press).toMatchObject({
      names: [one.press!.id],
      first: one.press!.id,
    })
  })

  it('of a first tip goes under the ids of its gift ask, and in its name', () => {
    const down = clocks()
    const madeAt = { steady: 5, wall: NOW - 60_000 }
    const ask = { requestId: 'none-p', ...CHOICE, madeAt }
    const how = { down, seen: null, waited: true }
    const named = { id: 'p', names: ['o'], first: 'o' }
    expect(rule.asked({ ...ask, press: named, replaces: 'x' }, how)).toEqual({
      ...{ requestId: 'none-p', replacesRequestId: 'x', madeAt },
      press: { ...named, ...how, madeAt },
    })
    // An ask that named no press: this one is its own first press.
    const { press: own, ...ids } = rule.asked(ask, how)
    expect(ids).toEqual({ requestId: 'none-p', madeAt })
    expect(own).toEqual({ id: own.id, names: [], ...how, madeAt })
    expect(own.id).toMatch(new RegExp(`^${UUID}$`))
  })

  it('that goes on with a tip of another load takes its age from the wall clock alone', () => {
    const one = { ...press().entry, load: 'another load' }
    rule.offers(one)
    pass(1_000)
    expect(press().madeAt).toEqual({
      steady: null,
      wall: one.press!.madeAt.wall,
    })
  })

  it('that sends a kept tip is a press of its own on that tip', () => {
    const one = press().entry
    pass(5_000)
    const again = rule.again(one, {
      ...{ down: clocks(), seen: at(3), waited: false },
    })
    expect(again).toMatchObject({
      ...{ seen: at(3), waited: false, names: [one.press!.id] },
      ...{ first: one.press!.id, madeAt: one.press!.madeAt },
    })
    expect(again.id).not.toBe(one.press!.id)
    // One that an earlier release wrote: its first id stands for its press.
    const { press: _, ...old } = { ...one, originId: 'first', requestId: 'new' }
    expect(
      rule.again(old, { down: clocks(), seen: null, waited: true })
    ).toMatchObject({
      waited: true,
      names: [],
      first: 'first',
      madeAt: { steady: null, wall: one.createdAt },
    })
  })
})

describe('what a call says of its press', () => {
  it('a prepare: the number at the press, itself, and every name, also when there is none', () => {
    const { press: one } = press()
    expect(rule.fields(one)).toEqual({
      seenRevision: at(1),
      pressId: one.id,
      leftPressId: [],
    })
    const none = press({ seen: null }).press
    expect(rule.fields(none)).toMatchObject({ seenRevision: null })
  })

  it('the number follows the steps of this page’s own tips, and no other change', () => {
    const { press: one } = press()
    tipNumber.stepped(ME, step(1, 2))
    tipNumber.stepped(ME, step(2, 3))
    expect(rule.fields(one)?.seenRevision).toBe(at(3))
    tipNumber.stepped(ME, step(5, 6))
    expect(rule.fields(one)?.seenRevision).toBe(at(3))
    tipNumber.took(ME, at(9))
    expect(rule.fields(one)?.seenRevision).toBe(at(3))
  })

  it('a server that compares no tips gets no prepare, and no new word in any other call', () => {
    const { entry } = press()
    compares = false
    expect(rule.fields(entry.press!)).toBeNull()
    expect([rule.signs(entry), rule.names(entry)]).toEqual([{}, {}])
    // Asked at each call: the server can be a new one by the next.
    compares = true
    const pressId = entry.press!.id
    expect([rule.signs(entry), rule.names(entry)]).toEqual([
      { pressId },
      { pressId, leftPressId: [] },
    ])
  })

  it('a tip of an earlier release names no press in any call', () => {
    const { press: _, ...old } = press().entry
    expect([rule.signs(old), rule.names(old)]).toEqual([{}, {}])
  })

  it('a new id begins with the newest number that the page heard', () => {
    const next = 'b'.repeat(16)
    const sent = rule.fields(press().press)!
    rule.refused(sent, `${next}:0`)
    expect(rule.newId()).toMatch(new RegExp(`^${next}-${UUID}$`))
  })
})

describe('the server’s answer to a prepare', () => {
  it('lets a press be a tip that knew the number, whatever else is open', async () => {
    const { release, asked } = releases()
    const { press: one } = press()
    const other = answer({ otherOpen: ['elsewhere'], otherChangeAgoMs: 5 })
    expect(await rule.isTip(one, other, clocks(), release)).toBe(true)
    expect(asked).toEqual([])
    // Its step is known to the presses that wait behind it.
    expect(tipNumber.after(ME, at(1))).toBe(at(2))
  })

  it('stops one that waited while another tip can be accepted, and closes nothing of others', async () => {
    const { release, asked } = releases()
    const { press: one } = press({ waited: true })
    const other = answer({ otherOpen: ['elsewhere'] })
    expect(await rule.isTip(one, other, clocks(), release)).toBe(false)
    expect(asked).toEqual([])
  })

  it('closes a tip that this browser left, newest id first, under its names, and only then goes on', async () => {
    const left = press().entry
    const renamed = { ...left, requestId: 'new', replacesRequestId: 'old' }
    leftTips.leave(ME, {
      ...{ requestId: 'new', replaces: 'old', names: [left.press!.id] },
      ...{ articleId: 'a2', amountCents: 100, highlight: null, first: 'f' },
      madeAt: clocks(),
    })
    pass(1_000)
    const { press: one } = press({ waited: true })
    const both = releases({ new: false, old: true })
    const other = answer({ otherOpen: ['old'] })
    expect(await rule.isTip(one, other, clocks(), both.release)).toBe(true)
    const named = { pressId: one.id, leftPressId: renamed.press!.id }
    expect(both.asked).toEqual(
      ['new', 'old'].map((requestId) => ({
        ...{ requestId, pressId: named.pressId },
        leftPressId: [named.leftPressId],
      }))
    )
    expect(leftTips.has(ME, 'new')).toBe(false)
  })

  it.each<[ReleaseAnswer]>([[false], ['another-press']])(
    'a left tip that the server does not call closed (%s) stops it, and stays on the list',
    async (says) => {
      leftTips.leave(ME, {
        ...{ requestId: 'left', names: ['p'], first: 'p', articleId: 'a2' },
        ...{ amountCents: 100, highlight: null, madeAt: clocks() },
      })
      const { release } = releases({ left: says })
      const { press: one } = press({ waited: true })
      const other = answer({ otherOpen: ['left'] })
      expect(await rule.isTip(one, other, clocks(), release)).toBe(false)
      expect(leftTips.has(ME, 'left')).toBe(true)
    }
  )

  it('closes nothing when something else stops the press anyway', async () => {
    leftTips.leave(ME, {
      ...{ requestId: 'left', names: ['p'], first: 'p', articleId: 'a2' },
      ...{ amountCents: 100, highlight: null, madeAt: clocks() },
    })
    const { release, asked } = releases()
    const { press: one } = press({ seen: null })
    pass(1_000)
    // Another tip changed the number after this press went down.
    const other = answer({ otherOpen: ['left'], otherChangeAgoMs: 500 })
    expect(await rule.isTip(one, other, clocks(), release)).toBe(false)
    expect(asked).toEqual([])
  })

  it('a second answer counts only with the step that decided the press', async () => {
    const { release } = releases()
    const { press: one } = press()
    const is = (from: number, to: number) =>
      rule.isTip(one, answer({ revision: step(from, to) }), clocks(), release)
    expect(await is(1, 2)).toBe(true)
    expect(await is(1, 2)).toBe(true)
    expect(await is(4, 5)).toBe(false)
  })

  it('a late saved refusal still updates the page without a step to sign', () => {
    rule.late({ stoppedRevision: step(1, 2), sameSavedTip: 'saved' })
    expect(tipNumber.after(ME, at(1))).toBe(at(2))
  })

  it('a missing saved id or conflicting steps cannot advance or sign', async () => {
    const { release } = releases()
    const stoppedRevision = step(1, 2)
    for (const reply of [
      { stoppedRevision },
      { stoppedRevision, revision: step(1, 3) },
      { stoppedRevision, revision: step(1, 3), sameSavedTip: 'saved' },
    ]) {
      const p = press().press
      expect(await rule.isTip(p, reply, clocks(), release)).toBe(false)
      rule.late(reply)
      expect(tipNumber.after(ME, at(1))).toBe(at(1))
    }
  })

  it('one that comes too late to be used still moves the number', () => {
    rule.late(answer())
    expect(tipNumber.after(ME, at(1))).toBe(at(2))
  })
})

describe('after a press has ended', () => {
  it('its entry goes only when the server says closed, and only while it is its own', () => {
    const one = press().entry
    ended(one)
    const two = press().entry
    rule.leaves(two)
    // The release of the older press is answered late.
    rule.closed(one)
    expect(leftTips.has(ME, one.requestId)).toBe(true)
    rule.closed(two)
    expect(leftTips.has(ME, one.requestId)).toBe(false)
    // Its button goes on with it all the same.
    expect(press().entry.requestId).toBe(one.requestId)
  })

  it('a tip of an earlier release is left and closed without a name', () => {
    const { press: _, ...old } = press().entry
    rule.leaves(old)
    expect(leftTips.has(ME, old.requestId)).toBe(true)
    rule.offers(old)
    expect(tipOffers.at(ME, CHOICE)).toBeNull()
    rule.closed(old)
    expect(leftTips.has(ME, old.requestId)).toBe(false)
  })

  it('a tip that was taken and will not be paid ends the offer: the next press is a new tip', () => {
    const one = press().entry
    ended(one)
    rule.ends(one)
    pass(1)
    const two = press()
    expect(two.entry.requestId).not.toBe(one.requestId)
    expect(two.press.names).toEqual([])
  })

  it('an accepted tip is marked under every id, and the button that offered it hears so', () => {
    const one = press().entry
    ended(one)
    const { entry: two } = press()
    // The press takes the entry off the list as it goes out.
    leftTips.take(two.requestId)
    rule.accepted([two.requestId], { entry: two, step: step(1, 2) })
    expect(tipNumber.after(ME, at(1))).toBe(at(2))
    expect(told).toMatchObject([{ choice: CHOICE }])
    expect(leftTips.has(ME, one.requestId)).toBe(false)
    // The late end of the older press does not bring it back as open.
    rule.leaves(one)
    expect(leftTips.has(ME, one.requestId)).toBe(false)
    pass(1)
    expect(press().entry.requestId).not.toBe(one.requestId)
  })

  it('one heard of from the balance alone ends the offer too', () => {
    const one = press().entry
    ended(one)
    rule.accepted([one.requestId])
    expect(told).toMatchObject([{ choice: CHOICE, ids: [one.requestId] }])
    pass(1)
    expect(press().press.names).toEqual([])
    rule.accepted([one.requestId])
    expect(told).toHaveLength(1)
  })

  it('stays on offer while no button says that it was sent: the next press there still asks under its id', () => {
    const one = press().entry
    ended(one)
    shows = false
    rule.accepted([one.requestId])
    pass(1)
    expect(press().entry.requestId).toBe(one.requestId)
    // Its button is back, and the balance is read again.
    shows = true
    rule.accepted([one.requestId])
    expect(told).toHaveLength(1)
    pass(1)
    expect(press().entry.requestId).not.toBe(one.requestId)
  })

  it.each([
    ['sent', { status: 'sent' }],
    [
      'found',
      { status: 'found', receipt: { amount: {}, writerName: '' } as never },
    ],
  ] as const)(
    'one that the page asked about and that was %s is no tip to go on with',
    (_how, job) => {
      const one = press().entry
      ended(one)
      const { entry: two } = press()
      leftTips.take(two.requestId)
      rule.concluded(two, ['an earlier id', two.requestId], job)
      expect(told).toHaveLength(1)
      rule.leaves(one)
      expect(leftTips.has(ME, one.requestId)).toBe(false)
      pass(1)
      expect(press().press.names).toEqual([])
    }
  )

  it.each([
    ['EXPIRED_CONFIRMED', true],
    ['TAB_NOT_ACCEPTED', false],
  ])(
    'one that the page asked about and that ended as %s is offered again: %s',
    (code, again) => {
      const { entry } = press()
      rule.concluded(entry, [entry.requestId], { status: 'failed', code })
      pass(1)
      const next = press()
      expect(next.entry.requestId === entry.requestId).toBe(again)
      expect(next.press.names).toEqual(again ? [entry.press!.id] : [])
      expect(told).toEqual([])
    }
  )

  it('one whose end the server cannot tell any more is offered again with its names, also in another tab, and is not called unsent', () => {
    const { entry } = press()
    rule.concluded(entry, [entry.requestId], {
      status: 'failed',
      code: 'OUTCOME_LOST',
    })
    pass(1)
    expect(leftTips.has(ME, entry.requestId)).toBe(true)
    expect(leftTips.isOf(ME, entry.requestId, entry.press!.id)).toBe(false)
    const here = press()
    // A new page has the list only.
    tipOffers.clear()
    for (const next of [here, press()]) {
      expect(next.entry.requestId).toBe(entry.requestId)
      expect(next.press.names).toEqual([entry.press!.id])
      expect(next.press.first).toBe(entry.press!.id)
    }
    expect(told).toEqual([])
  })

  it('one that nobody can say the end of is neither offered nor sent', () => {
    const { entry } = press()
    rule.concluded(entry, [entry.requestId], { status: 'unconfirmed' })
    pass(1)
    expect(press().entry.requestId).not.toBe(entry.requestId)
    expect(told).toEqual([])
  })
})

describe('both ids of one tip', () => {
  it.each<[ReleaseAnswer, string[], ReleaseAnswer]>([
    [true, ['new'], true],
    ['another-press', ['new'], 'another-press'],
    [false, ['new', 'old'], true],
  ])('the newest is closed first: %s', async (first, asked, end) => {
    const said: string[] = []
    const release = async (id: string) => {
      said.push(id)
      return id === 'new' ? first : true
    }
    const both = { requestId: 'new', replaces: 'old' }
    expect(await releaseEach(both, release)).toBe(end)
    expect(said).toEqual(asked)
  })

  it('a tip with one id is asked about once', async () => {
    const release = vi.fn(async () => false as const)
    expect(await releaseEach({ requestId: 'new' }, release)).toBe(false)
    expect(release).toHaveBeenCalledTimes(1)
  })
})
