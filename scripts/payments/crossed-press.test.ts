/**
 * Whether a press is still a tip once the server has answered its prepare
 * (lib/payments/crossedPress.ts). The second half plays every order in which
 * two presses can meet, against a small model of what the server must do.
 */
import { describe, expect, it } from 'vitest'
import {
  clocksAt,
  crossed,
  seenAfter,
  stillLeft,
  type OtherTips,
  type Press,
  type PressEnd,
  type RevisionStep,
} from '../../lib/payments/crossedPress'

const HOUR = 3_600_000
const at = (ms: number, moved = 0) => ({ steady: ms, wall: HOUR + ms + moved })
const step: RevisionStep = { from: 'a', to: 'b' }
const early = (over: Partial<Press> = {}): Press => ({
  seen: null,
  waited: true,
  down: at(1_000),
  step: null,
  ...over,
})
/** An answer that made or found this press's prepare. */
function told(answer: OtherTips | string): OtherTips {
  expect(answer).toHaveProperty('revision')
  return answer as OtherTips
}
const says = (over: OtherTips = {}): OtherTips => ({
  revision: step,
  otherChangeAgoMs: null,
  otherOpen: [],
  ...over,
})

describe('a press whose page did not know the number', () => {
  // Down at 1,000; the answer is here at 1,500.
  const received = at(1_500)

  it.each([
    ['no other tip, ever', null, false],
    ['another tip changed it a minute before the down', 60_500, false],
    ['1 ms before the down', 501, false],
    ['in the moment of the down', 500, true],
    ['while the finger was down', 300, true],
    ['in the moment of the answer', 0, true],
  ])('%s', (_, otherChangeAgoMs, no) => {
    expect(crossed(early(), says({ otherChangeAgoMs }), received)).toBe(no)
  })

  it('an answer that was long on its way counts against the press, never for it', () => {
    // Changed 200 ms before the down, asked 100 ms after it: 300 ms ago.
    const answer = says({ otherChangeAgoMs: 300 })
    expect(crossed(early(), answer, at(1_100))).toBe(false)
    expect(crossed(early(), answer, at(9_000))).toBe(true)
  })

  it.each([undefined, NaN, -1])('an age the answer cannot have: %s', (ago) => {
    const answer = says({ otherChangeAgoMs: ago })
    expect(crossed(early(), answer, received)).toBe(true)
  })

  it('a clock set by two hours, either way, or one that slept: the larger age counts', () => {
    const during = says({ otherChangeAgoMs: 300 })
    const long = says({ otherChangeAgoMs: 60_500 })
    const back = at(1_500, -2 * HOUR)
    expect(crossed(early(), during, back)).toBe(true)
    expect(crossed(early(), long, back)).toBe(false)
    expect(crossed(early(), during, at(1_500, 2 * HOUR))).toBe(true)
    // A minute's sleep between the down and the answer: the page's clock
    // stood still, and the other tip came in that minute.
    const slept = at(1_500, 60_000)
    expect(crossed(early(), says({ otherChangeAgoMs: 30_000 }), slept)).toBe(
      true
    )
  })

  it('with the wall clock alone: one that was set back has no age', () => {
    const down = { ...at(1_000), steady: null }
    const press = early({ down })
    const long = says({ otherChangeAgoMs: 60_500 })
    expect(crossed(press, long, received)).toBe(false)
    expect(crossed(press, long, at(1_500, -HOUR))).toBe(true)
  })
})

describe('what the answer must say', () => {
  const received = at(1_500)
  const ready = early({ seen: 'a', waited: false })

  it('a press whose page knew the number: the server compared it, and no age counts', () => {
    const answer = says({ otherChangeAgoMs: 0, otherOpen: ['other'] })
    expect(crossed(ready, answer, received)).toBe(false)
  })

  it('another tip that can still be accepted stops a press that waited, and one whose page knew no number', () => {
    const open = says({ otherChangeAgoMs: 60_500, otherOpen: ['other'] })
    expect(crossed(early(), open, received)).toBe(true)
    expect(crossed(early({ seen: 'a' }), open, received)).toBe(true)
    expect(crossed(early({ waited: false }), open, received)).toBe(true)
    expect(crossed(ready, open, received)).toBe(false)
  })

  it('a server that knows no such rule: no tip, from a ready button either', () => {
    expect(crossed(ready, {}, received)).toBe(true)
    expect(crossed(early(), {}, received)).toBe(true)
    const { otherOpen: _, ...silent } = says()
    expect(crossed(early({ seen: 'a' }), silent, received)).toBe(true)
  })
})

describe('a press that was decided', () => {
  const received = at(1_500)
  const decided = early({ step })

  it('a fresh prepare brings the same step: it goes on, however slow the answer', () => {
    const later = says({ otherChangeAgoMs: 501, otherOpen: ['later'] })
    expect(crossed(decided, later, received)).toBe(false)
    expect(crossed(decided, later, at(60_000))).toBe(false)
  })

  it.each([undefined, { from: 'a', to: 'c' }, { from: 'c', to: 'b' }])(
    'a fresh prepare with another step or none (%o): no tip',
    (revision) => {
      expect(crossed(decided, says({ revision }), received)).toBe(true)
    }
  )
})

describe('when a press went down', () => {
  const now = { steady: 5_000, wall: 9 * HOUR }
  const counted = (wall: number) => clocksAt({ at: wall, steady: null }, now)

  it('counted back from now: an hour of sleep before it moves nothing', () => {
    // The page's clock stood still for that hour, the wall clock did not.
    const down = counted(9 * HOUR - 120)
    expect(down).toEqual({ steady: 4_880, wall: 9 * HOUR - 120 })
    const press = early({ down })
    expect(crossed(press, says({ otherChangeAgoMs: 121 }), now)).toBe(false)
    expect(crossed(press, says({ otherChangeAgoMs: 120 }), now)).toBe(true)
  })

  it('a minute of sleep after it, before the engine takes it: that minute counts', () => {
    const during = says({ otherChangeAgoMs: 30_000 })
    const at = 9 * HOUR - 60_000
    expect(crossed(early({ down: counted(at) }), during, now)).toBe(true)
    // Noted at the down, 120 ms ago by the clock that stood still.
    const down = clocksAt({ at, steady: 4_880 }, now)
    expect(crossed(early({ down }), during, now)).toBe(true)
  })

  it('ten minutes of sleep under the finger, on a page five seconds old: its steady time lies before the page began', () => {
    const long = 10 * 60_000
    const down = clocksAt({ at: 9 * HOUR - long, steady: 5_000 - long }, now)
    const answer = (ago: number) => says({ otherChangeAgoMs: ago })
    expect(crossed(early({ down }), answer(long), now)).toBe(true)
    expect(crossed(early({ down }), answer(long + 1), now)).toBe(false)
  })

  it('the wall clock set back before the engine takes it: no age, or the one the page noted', () => {
    const during = says({ otherChangeAgoMs: 100 })
    const before = says({ otherChangeAgoMs: 121 })
    const ahead = early({ down: counted(11 * HOUR) })
    expect(crossed(ahead, says({ otherChangeAgoMs: HOUR }), now)).toBe(true)
    expect(crossed(ahead, says(), now)).toBe(false)
    // Set back by 100 ms only: by the wall clock the press is 20 ms old.
    const down = clocksAt({ at: 9 * HOUR - 20, steady: 4_880 }, now)
    expect(crossed(early({ down }), during, now)).toBe(true)
    expect(crossed(early({ down }), before, now)).toBe(false)
  })
})

/** A prepare that nobody signed can be accepted for so long. */
const LIFE = 5 * 60_000
/** And for so much longer the same tip is refused under another id. */
const MARGIN = 60_000

/**
 * What the server must do with the number, in one mutation each.
 *
 * - A press is compared once, by its own id (`press`), and changes the number
 *   once as it is prepared and once as it is accepted. Asked again, or prepared
 *   afresh under another request id, it goes on while its prepare is open:
 *   every later tip was compared with it. Once that prepare is closed no tip
 *   is, so it goes on only if nothing has changed since it was made, also a
 *   press that brought no number.
 * - A row belongs to one press, and a call for another press changes nothing.
 *   A request id can belong to an earlier press that never signed it. The next
 *   press under it names that one (`left`), is compared, changes the number
 *   like any new one, and has the row from then on. A press that does not name
 *   the row's own press never gets it: a prepare of the earlier press can
 *   arrive late, with no number to compare. It may name more than one: when
 *   no answer came, its page cannot know which of them has the row.
 * - The same tip (article, line and amount) is refused under any other id
 *   while a prepare of it is open. So an id that the page loses costs the next
 *   presses too, not only one.
 * - The prepare that a press takes over is no other tip: nobody can send it any
 *   more. If nothing else has changed the number, it does not stop the press.
 * - What an answer says of other tips is what stood at this press's step, in a
 *   repeat and at a fresh prepare too: not a tip prepared later, and still one
 *   that was accepted since. The same millisecond counts against the press.
 * - An old copy of the data brings old numbers back. The text in front of them
 *   is then made new, for every reader at once, and that counts as a change.
 */
function server(now: () => number) {
  type Row = RevisionStep & {
    press: string
    tip: string
    is: 'open' | 'closed' | 'replaced' | 'accepted' | 'stranded'
    made: number
    stepped: number
    sent?: number
    before: number | null
  }
  const rows = new Map<string, Row>()
  let front = 'start'
  let number = 'r0'
  let count = 0
  let changedAt: number | null = null
  const revision = () => `${front}:${number}`
  const change = (): RevisionStep => {
    const from = revision()
    number = `r${++count}`
    changedAt = now()
    return { from, to: revision() }
  }
  const open = (row?: Row) => row?.is === 'open' && now() - row.made <= LIFE
  const release = (id: string, press: string) => {
    const row = rows.get(id)
    if (row && row.press !== press) return 'another press' as const
    if (row?.is === 'open') row.is = 'closed'
    return row?.is === 'closed' || row?.is === 'replaced'
      ? ('closed' as const)
      : ('not closed' as const)
  }
  return {
    revision,
    /** `accepted`: that tip was sent already. `ended`: nothing goes under this
     * id any more, and the page asks under a fresh one (`replaces`). */
    prepare(
      id: string,
      press: string,
      seen: string | null,
      { replaces = '', left = '' as string | readonly string[], tip = id } = {}
    ):
      | OtherTips
      | 'crossed'
      | 'another press'
      | 'accepted'
      | 'ended'
      | 'the same tip' {
      const old = rows.get(id)
      const own = old ?? rows.get(replaces)
      const again = own?.press === press
      if (own && !again && ![left].flat().includes(own.press))
        return 'another press'
      // Its press went on under another id, which this caller does not name.
      if (!old && own?.is === 'replaced') return 'another press'
      if (own?.is === 'accepted') return 'accepted'
      // All that has changed is the prepare that this press now takes over.
      const only = !!own && !again && own.to === revision()
      if (again && !open(own) && own.to !== revision()) return 'crossed'
      if (!again && seen !== null && seen !== revision())
        if (!only || seen !== own.from) return 'crossed'
      if (old && !open(old)) return 'ended'
      const stands = (each: Row) =>
        each.is === 'open' && now() - each.made <= LIFE + MARGIN
      if (
        [...rows.values()].some((e) => e !== own && e.tip === tip && stands(e))
      )
        return 'the same tip'
      // The moment is read before the change, and kept with the row: a tip
      // made after this prepare was compared with it.
      const before = again || only ? own!.before : changedAt
      const step = again ? { from: own!.from, to: own!.to } : change()
      // A row that is taken over does not live longer for it.
      const made = old ? old.made : now()
      const stepped = again ? own!.stepped : now()
      if (own) own.is = 'replaced'
      rows.set(id, { ...step, press, tip, is: 'open', made, stepped, before })
      return {
        revision: step,
        otherChangeAgoMs: before === null ? null : now() - before,
        otherOpen: [...rows]
          .filter(
            ([other, each]) =>
              other !== id &&
              each.stepped <= stepped &&
              (open(each) || (each.sent ?? -1) >= stepped)
          )
          .map(([other]) => other),
      }
    },
    /** `closed`: that press can never be accepted. */
    release,
    /** The session that prepared it has ended: nobody can send or close it. */
    endSession: (id: string) => void (rows.get(id)!.is = 'stranded'),
    accept(id: string, press: string): RevisionStep | null {
      const row = rows.get(id)
      if (!row || !open(row) || row.press !== press) return null
      row.is = 'accepted'
      row.sent = now()
      return change()
    },
    /** Gives what puts the data back as it is now. */
    copy() {
      const kept = [...rows].map(([id, row]) => [id, { ...row }] as const)
      const was = { front, number, changedAt }
      return () => {
        rows.clear()
        for (const [id, row] of kept) rows.set(id, row)
        ;({ front, number, changedAt } = was)
      }
    },
    renew() {
      front = `new ${++count}`
      changedAt = now()
    },
    /** The requests a press has left open. */
    openOf: (press: string) =>
      [...rows].filter(([, row]) => row.press === press && open(row)).length,
  }
}

/** Every order of the steps of two presses, each press's own in order. */
function orders<T>(a: T[], b: T[]): T[][] {
  if (!a.length || !b.length) return [[...a, ...b]]
  return [
    ...orders(a.slice(1), b).map((rest) => [a[0]!, ...rest]),
    ...orders(a, b.slice(1)).map((rest) => [b[0]!, ...rest]),
  ]
}

/** `renew`: the signer asks for a fresh prepare, under a new request id. */
const STEPS = ['down', 'ask', 'answer', 'renew', 'accept'] as const
type Id = 'p' | 'q'
type Kind = 'ready' | 'kept' | 'sheet'
const KINDS: Kind[] = ['ready', 'kept', 'sheet']

/**
 * Two pages of one reader. Neither hears anything of the other but through the
 * server: no storage, no event. `left`: ids under which an earlier press
 * prepared a tip and never signed it. Both pages have that list as it was then,
 * and never hear that an id was used again. `old` is one of a session that has
 * ended since. `lost`: the presses whose first answer is lost; they ask again.
 * `same`: both press the same tip, and see one list at once. A press stands on
 * it from its first call to its acceptance, so the other one names it while it
 * is still going.
 */
function play(
  order: string[],
  kinds: Record<Id, Kind>,
  left: string[],
  lost: string[],
  same = false
) {
  let time = 1_000
  const clocks = () => at(time)
  const backend = server(() => time)
  const earlier = (id: string) => `an earlier press of ${id}`
  const tipOf = (id: string) => (same ? 'tip' : id)
  for (const id of left)
    backend.prepare(id, earlier(id), null, { tip: tipOf(id) })
  if (left.includes('old')) backend.endSession('old')
  time += 60_000
  let list = left.map((id) => ({ id, presses: [earlier(id)] }))
  /** The id a press goes under, and whom it names: read once, at its first
   * call. A repeat says the same. */
  const goes = {} as Record<Id, { id: string; left: string[]; tip: string }>
  const enter = (id: Id) => {
    const found = same ? list[0] : list.find((each) => each.id === id)
    if (same)
      list = [{ id: found?.id ?? id, presses: [id, ...(found?.presses ?? [])] }]
    return {
      id: found?.id ?? id,
      left: found?.presses ?? [],
      tip: tipOf(id),
    }
  }
  const presses = {} as Record<Id, Press>
  const answers = {} as Record<Id, ReturnType<typeof backend.prepare>>
  /** The request each press goes under now. */
  const under = {} as Record<Id, string>
  const signs = new Set<Id>()
  const sent: string[] = []
  const ask = (id: Id) => {
    const { seen } = presses[id]
    const said = (goes[id] ??= enter(id))
    under[id] ??= said.id
    if (under[id] === said.id)
      answers[id] = backend.prepare(said.id, id, seen, said)
    if (under[id] === said.id && answers[id] !== 'ended') return
    under[id] = `${id} fresh`
    answers[id] = backend.prepare(under[id], id, seen, {
      ...said,
      replaces: said.id,
    })
  }
  /** What the page does with each answer. An id it may leave out is closed
   * first, and only when nothing else stops the press. */
  const read = (id: Id) => {
    const answer = answers[id]
    signs.delete(id)
    if (typeof answer === 'string') return
    const no = (otherOpen: readonly string[]) =>
      crossed(presses[id], { ...answer, otherOpen }, clocks())
    const open = answer.otherOpen!
    const stays = (other: string) =>
      same ||
      !left.includes(other) ||
      backend.release(other, earlier(other)) !== 'closed'
    if (no([]) || no(open.filter(stays))) backend.release(under[id], id)
    else {
      signs.add(id)
      presses[id].step = answer.revision!
    }
  }
  for (const event of order) {
    const [id, what] = event.split(' ') as [Id, (typeof STEPS)[number]]
    // A press comes later after a tip than its own answer takes: one that is
    // sooner, with no number, can be dropped ('an answer that was long ...').
    time += what === 'down' ? 1_000 : 100
    if (what === 'down')
      presses[id] = {
        seen: kinds[id] === 'kept' ? null : backend.revision(),
        waited: kinds[id] !== 'ready',
        down: clocks(),
        step: null,
      }
    if (what === 'ask') ask(id)
    if (what === 'answer') {
      if (lost.includes(id)) ask(id)
      read(id)
    }
    if (what === 'renew' && signs.has(id)) {
      const replaces = under[id]
      under[id] = `${id} renewed`
      answers[id] = backend.prepare(under[id], id, presses[id].seen, {
        ...goes[id],
        replaces,
      })
      read(id)
    }
    if (what === 'accept' && signs.has(id) && backend.accept(under[id], id)) {
      sent.push(id)
      if (same) list = []
    }
  }
  return sent.sort()
}

describe('two presses of one reader in two browsers, in every order', () => {
  const all = orders(
    STEPS.map((what) => `p ${what}`),
    STEPS.map((what) => `q ${what}`)
  )
  const pairs = KINDS.flatMap((p) => KINDS.map((q) => ({ p, q })))
  const lefts = [[], ['p'], ['q'], ['p', 'q'], ['old']]
  const losts = [[], ['p'], ['q'], ['p', 'q']]
  const beside = lefts.flatMap((left) => losts.map((lost) => ({ left, lost })))

  it.each(pairs)('$p and $q: never two from one crossing', (kinds) => {
    expect(all).toHaveLength(252)
    let two = 0
    for (const { left, lost } of beside)
      for (const order of all) {
        const sent = play(order, kinds, left, lost)
        const when = (event: string) => order.indexOf(event)
        const said = `${order.join(', ')}; left: ${left.join(' ')}; lost: ${lost.join(' ')}`
        const [first, second] =
          when('p ask') < when('q ask')
            ? (['p', 'q'] as const)
            : (['q', 'p'] as const)
        if (sent.length === 2) {
          two += 1
          // No step of the first lies between the second's down and its
          // prepare; and one that waited went down after the first had ended.
          for (const step of [when(`${first} ask`), when(`${first} accept`)])
            expect(
              step > when(`${second} down`) && step < when(`${second} ask`),
              said
            ).toBe(false)
          if (kinds[second] !== 'ready')
            expect(when(`${second} down`), said).toBeGreaterThan(
              when(`${first} accept`)
            )
        }
        // A press begun after the other tip has ended is one tip.
        if (when(`${second} down`) > when(`${first} accept`))
          expect(sent, said).toEqual(['p', 'q'])
        // One crossing takes both only here: both waited, and the second took
        // over an id that the first was about to close.
        if (!sent.length) {
          expect([kinds.p, kinds.q], said).not.toContain('ready')
          expect(left, said).toContain(second)
          expect(when(`${second} ask`), said).toBeLessThan(
            when(`${first} answer`)
          )
        }
      }
    expect(two).toBeGreaterThan(0)
  })

  it.each(pairs)(
    '$p and $q on the same tip, each naming the other while it is still going: exactly one from one crossing',
    (kinds) => {
      for (const left of [[], ['x']])
        for (const lost of losts)
          for (const order of all) {
            const sent = play(order, kinds, left, lost, true)
            const when = (event: string) => order.indexOf(event)
            const apart =
              when('q down') > when('p accept') ||
              when('p down') > when('q accept')
            expect(
              sent,
              `${order.join(', ')}; left: ${left.join(' ')}; lost: ${lost.join(' ')}`
            ).toHaveLength(apart ? 2 : 1)
          }
    }
  )
})

describe('tips of one page, one after the other', () => {
  /** Lines pressed while the first tip is on its way; `elsewhere`: a whole
   * tip of another browser after that many own steps. */
  function queue(lines: string[], elsewhere = -1, held = '') {
    const backend = server(() => 0)
    const start = backend.revision()
    const waiting = new Map<string, string | null>(
      lines.filter((id) => id !== held).map((id) => [id, start])
    )
    const sent: string[] = []
    /** What the page's own tips that still stand have changed. */
    const stands: RevisionStep[] = []
    let steps = 0
    const own = (change: RevisionStep) => {
      for (const [id, seen] of waiting) waiting.set(id, seenAfter(seen, change))
      stands.push(change)
      if (++steps === elsewhere) {
        backend.prepare('other', 'other', backend.revision())
        backend.accept('other', 'other')
      }
    }
    for (const id of lines) {
      const answer = backend.prepare(id, id, waiting.get(id)!)
      if (typeof answer === 'string') continue
      own(answer.revision!)
      // Its finger comes up now, and only now does it stand in the queue.
      if (held && !waiting.has(held))
        waiting.set(held, stands.reduce<string | null>(seenAfter, start))
      sent.push(id)
      own(backend.accept(id, id)!)
    }
    return sent
  }

  it('ten lines pressed before the first has its answer: ten tips', () => {
    const lines = Array.from({ length: 10 }, (_, i) => `line-${i}`)
    expect(queue(lines)).toEqual(lines)
  })

  it.each([1, 2])(
    'a tip from elsewhere after step %i of the first: the ones that wait are no tips',
    (elsewhere) => {
      expect(queue(['one', 'two', 'three'], elsewhere)).toEqual(['one'])
    }
  )

  it("a finger goes down on the second line before the first one's prepare is answered, and comes up after it: two tips", () => {
    expect(queue(['one', 'two'], -1, 'two')).toEqual(['one', 'two'])
  })

  it('the same, and a tip from elsewhere came before the finger was up: one tip', () => {
    expect(queue(['one', 'two'], 1, 'two')).toEqual(['one'])
  })
})

/** The finger goes down at 2,000. The page is busy and handles it only at
 * 2,300, and has learned the number of now after the finger. So it counts as a
 * press whose page knew none. */
describe('a down that the page handles late, on a ready button', () => {
  it.each([
    {
      tip: 'was prepared under the finger',
      from: 2_100,
      to: null,
      goes: false,
    },
    {
      tip: 'was accepted under the finger',
      from: 1_000,
      to: 2_100,
      goes: false,
    },
    { tip: 'ended before the finger', from: 1_000, to: 1_800, goes: true },
    {
      tip: 'still stands from before the finger',
      from: 1_800,
      to: null,
      goes: false,
    },
  ])('the tip of another tab $tip: it goes: $goes', ({ from, to, goes }) => {
    let time = from
    const backend = server(() => time)
    backend.prepare('other', 'other', null)
    if (to !== null) {
      time = to
      expect(backend.accept('other', 'other')).not.toBeNull()
    }
    time = 2_300
    const press = early({ waited: false, down: at(2_000) })
    const answer = told(backend.prepare('one', 'one', press.seen))
    expect(crossed(press, answer, at(time))).toBe(!goes)
    // With the number of now the server would find nothing to refuse.
    expect(backend.prepare('two', 'two', backend.revision())).toHaveProperty(
      'revision'
    )
  })
})

describe('a press asked again', () => {
  it.each(['known', 'not known'])(
    'after a lost answer and prepared afresh, beside a tip that knew of it, its number %s: two tips',
    (number) => {
      let time = 0
      const backend = server(() => time)
      const seen = number === 'known' ? backend.revision() : null
      const first = backend.prepare('one', 'press', seen)
      expect(first).toHaveProperty('revision')
      // The answer was lost. Another tab knows of this tip, and its next
      // press goes through.
      time += 1_000
      const knows = backend.revision()
      expect(backend.prepare('other', 'next', knows)).toHaveProperty('revision')
      expect(backend.accept('other', 'next')).not.toBeNull()
      expect(backend.prepare('one', 'press', seen)).toEqual(first)
      expect(
        backend.prepare('two', 'press', seen, { replaces: 'one' })
      ).toEqual(first)
      expect(backend.accept('one', 'press')).toBeNull()
      expect(backend.accept('two', 'press')).not.toBeNull()
    }
  )

  it.each(['one', 'fresh'])(
    'another tab has closed its prepare and sent a tip: refused, under the id %s',
    (id) => {
      const backend = server(() => 0)
      const seen = backend.revision()
      expect(backend.prepare('one', 'press', seen)).toHaveProperty('revision')
      const other = backend.prepare('other', 'next', backend.revision())
      expect(other).toMatchObject({ otherOpen: ['one'] })
      expect(backend.release('one', 'press')).toBe('closed')
      expect(backend.accept('other', 'next')).not.toBeNull()
      expect(backend.prepare(id, 'press', seen, { replaces: 'one' })).toBe(
        'crossed'
      )
    }
  )

  it('its prepare was closed with nothing changed since: it goes on', () => {
    const backend = server(() => 0)
    const seen = backend.revision()
    backend.prepare('one', 'press', seen)
    backend.release('one', 'press')
    expect(backend.prepare('one', 'press', seen)).toBe('ended')
    expect(
      backend.prepare('two', 'press', seen, { replaces: 'one' })
    ).toHaveProperty('revision')
    expect(backend.accept('two', 'press')).not.toBeNull()
  })
})

describe('a new press under the id of an earlier one', () => {
  const left = 'earlier'

  it('the earlier one went on under another id, which stays open: refused', () => {
    const backend = server(() => 0)
    backend.prepare('one', left, null)
    backend.prepare('two', left, null, { replaces: 'one' })
    const seen = backend.revision()
    expect(backend.prepare('one', 'next', seen, { left })).toBe('ended')
    expect(
      backend.prepare('three', 'next', seen, { replaces: 'one', left })
    ).toBe('another press')
    expect(backend.accept('two', left)).not.toBeNull()
  })

  it.each(['known', 'not known'])(
    'the earlier one was prepared only after it went down, its number %s: one tip, and it changes the number',
    (number) => {
      let time = 1_000
      const backend = server(() => time)
      const seen = number === 'known' ? backend.revision() : null
      const down = at(time)
      // No connection: both prepares leave once it is back, in their order.
      time += 16_000
      backend.prepare('one', left, null)
      const knows = backend.revision()
      const answer = told(backend.prepare('one', 'next', seen, { left }))
      const press = early({ seen, waited: false, down })
      expect(crossed(press, answer, at(time))).toBe(false)
      expect(backend.prepare('other', 'same moment', knows)).toBe('crossed')
      expect(backend.accept('one', 'next')).not.toBeNull()
    }
  )

  it('another tab, which knew of the earlier one, prepared in between: it is no tip', () => {
    let time = 1_000
    const backend = server(() => time)
    const seen = backend.revision()
    const down = at(time)
    time += 1_000
    backend.prepare('one', left, seen)
    backend.prepare('other', 'other', backend.revision())
    expect(backend.prepare('one', 'next', seen, { left })).toBe('crossed')
    const answer = told(backend.prepare('one', 'next', null, { left }))
    const press = early({ waited: false, down })
    expect(crossed(press, answer, at(time))).toBe(true)
  })

  it('its answer was lost, and it asks again: one tip', () => {
    const backend = server(() => 0)
    backend.prepare('one', left, backend.revision())
    const now = backend.revision()
    const first = backend.prepare('one', 'next', now, { left })
    expect(backend.prepare('one', 'next', now, { left })).toEqual(first)
    expect(backend.accept('one', 'next')).not.toBeNull()
    expect(backend.accept('one', 'next')).toBeNull()
    expect(backend.prepare('one', 'next', now, { left })).toBe('accepted')
  })

  it.each(['time', 'another press'])(
    'its row was ended by %s: it goes under a fresh id, one tip',
    (by) => {
      let time = 0
      const backend = server(() => time)
      backend.prepare('one', left, null)
      if (by === 'time') time += LIFE + 1
      else backend.release('one', left)
      const now = backend.revision()
      expect(backend.prepare('one', 'next', now, { left })).toBe('ended')
      const under = (named: string) =>
        backend.prepare('two', 'next', now, { replaces: 'one', left: named })
      expect(under('')).toBe('another press')
      expect(under(left)).toHaveProperty('revision')
      expect(backend.accept('one', left)).toBeNull()
      expect(backend.accept('two', 'next')).not.toBeNull()
    }
  )

  it('its row runs out under it while another tab tips: its fresh prepare is refused', () => {
    let time = 0
    const backend = server(() => time)
    backend.prepare('one', left, null)
    time = LIFE - 1_000
    const next = { left }
    expect(
      backend.prepare('one', 'next', backend.revision(), next)
    ).toHaveProperty('revision')
    const seen = backend.revision()
    time = LIFE + 1_000
    // A press that waited: the row cannot be accepted any more, so it is not
    // named.
    expect(backend.prepare('other', 'other', seen)).toMatchObject({
      otherOpen: [],
    })
    expect(backend.accept('one', 'next')).toBeNull()
    expect(backend.accept('other', 'other')).not.toBeNull()
    expect(backend.prepare('two', 'next', seen, { replaces: 'one' })).toBe(
      'crossed'
    )
  })

  /** Calls of the earlier press that arrive once the next one has the row. */
  const late: [string, (backend: ReturnType<typeof server>) => unknown][] = [
    ['release', (backend) => backend.release('one', left)],
    ['submit', (backend) => backend.accept('one', left) ?? 'another press'],
    [
      'fresh prepare',
      (backend) => backend.prepare('two', left, null, { replaces: 'one' }),
    ],
    [
      'prepare, with no number',
      (backend) => backend.prepare('one', left, null),
    ],
  ]

  it.each(
    late.flatMap(([name, call]) => [
      { name, call, came: true },
      { name, call, came: false },
    ])
  )(
    'a late $name of the earlier press (its first prepare came: $came): the next one is one tip',
    ({ call, came }) => {
      const backend = server(() => 0)
      if (came) backend.prepare('one', left, null)
      const next = backend.prepare('one', 'next', backend.revision(), { left })
      expect(next).toHaveProperty('revision')
      const now = backend.revision()
      expect(call(backend)).toBe('another press')
      expect(backend.revision()).toBe(now)
      expect(backend.accept('one', 'next')).not.toBeNull()
      expect(call(backend)).toBe('another press')
      expect(backend.openOf(left)).toBe(0)
    }
  )
})

describe('a press that waited asks again after its first answer was lost', () => {
  it.each(['the same prepare', 'a fresh prepare'])(
    'the tip of another tab went through meanwhile, on %s: exactly one tip',
    (on) => {
      let time = 1_000
      const backend = server(() => time)
      const seen = backend.revision()
      const one = early({ seen, down: at(time) })
      time += 1_000
      backend.prepare('one', 'one', seen)
      time += 1_000
      const knows = backend.revision()
      const two = early({ seen: knows, down: at(time) })
      time += 1_000
      backend.prepare('two', 'two', knows)
      time += 1_000
      const goes = (id: string, press: Press) => {
        const answer = told(backend.prepare(id, id, press.seen))
        return !crossed(press, answer, at(time))
      }
      expect(goes('one', one)).toBe(true)
      if (on === 'a fresh prepare') {
        const replaces = { replaces: 'one' }
        told(backend.prepare('one again', 'one', seen, replaces))
        expect(backend.accept('one again', 'one')).not.toBeNull()
      } else expect(backend.accept('one', 'one')).not.toBeNull()
      // The first tip was still open when the second was prepared.
      expect(goes('two', two)).toBe(false)
    }
  )

  it.each([
    { name: 'minutes before it', fresh: null, asked: 290_000 },
    // Its press stepped longer ago than a prepare lives; its row did not.
    { name: 'and afresh minutes before it', fresh: 239_000, asked: 480_000 },
  ])(
    'the other tip was prepared $name and went through after it: no tip, also two minutes later',
    ({ fresh, asked }) => {
      let time = 0
      const backend = server(() => time)
      backend.prepare('one', 'one', null)
      let under = 'one'
      if (fresh !== null) {
        time = fresh
        under = 'one again'
        told(backend.prepare(under, 'one', null, { replaces: 'one' }))
      }
      time = asked
      const seen = backend.revision()
      const press = early({ seen, down: at(asked - 100) })
      const first = told(backend.prepare('two', 'two', seen))
      expect(first.otherOpen).toEqual([under])
      time += 500
      expect(backend.accept(under, 'one')).not.toBeNull()
      time += 120_000
      const answer = told(backend.prepare('two', 'two', seen))
      expect(answer).toEqual({ ...first, otherChangeAgoMs: 120_500 + asked })
      expect(crossed(press, answer, at(time))).toBe(true)
    }
  )
})

describe('the ids that a browser left', () => {
  const tip = 'the tip'

  it('the same tip under another id: refused while a prepare of it is open, for six minutes', () => {
    let time = 0
    const backend = server(() => time)
    backend.prepare('one', 'one', null, { tip })
    const next = () =>
      backend.prepare('two', 'two', backend.revision(), { tip })
    expect(next()).toBe('the same tip')
    time = LIFE + MARGIN
    expect(next()).toBe('the same tip')
    time += 1
    expect(next()).toHaveProperty('revision')
  })

  /** What becomes of a call: `late`, it arrives with the next press. */
  const CALLS = ['answered', 'no answer', 'late', 'never'] as const
  type Call = (typeof CALLS)[number]
  type Turn = {
    prepare: Call
    release: Call
    /** Another tip goes through under its finger. */
    crossed: boolean
    /** No answer came, and it asks again 15 seconds later. */
    again?: { prepare: 'answered' | 'no answer'; crossed: boolean }
    /** Its prepare is answered, and it asks for a fresh one. */
    fresh?: Call
  }

  /**
   * One browser and one tip. Each press goes under the ids that its list has,
   * the newest one in place of the one before, and ends with nothing signed;
   * what it leaves decides the next one. Then a last press, whose calls are all
   * answered: `late` calls arrive before its finger goes down, under the
   * finger, or after its prepare. `gap`: between two presses. `wait`: before
   * the last one. `both`: the page closes both ids as it ends, or the newest
   * only. `slow`: a late call comes with the last press, not with the next.
   * Gives how many presses it took.
   */
  function presses(
    turns: Turn[],
    late: 'before' | 'under' | 'after',
    { wait = 0, gap = 0, both = false, slow = false } = {}
  ) {
    let time = 1_000
    const backend = server(() => time)
    let list: { id: string; was: string; presses: readonly string[] } | null =
      null
    let arrive: (() => void)[] = []
    const lateOnes = () => {
      const all = arrive
      arrive = []
      for (const call of all) call()
    }
    let others = 0
    const otherTip = () => {
      const id = `other ${++others}`
      backend.prepare(id, id, null)
      backend.accept(id, id)
    }
    /** `null`: no answer. */
    const call = <T>(how: Call, run: () => T): T | null => {
      if (how === 'late') arrive.push(run)
      if (how === 'late' || how === 'never') return null
      const answer = run()
      return how === 'answered' ? answer : null
    }
    /** A press that goes down now, under the ids of the list. */
    const begins = (press: string) => {
      const seen = backend.revision()
      const left = list?.presses ?? []
      let id = list?.id ?? press
      let was = list?.was ?? ''
      list = null
      const ask = (how: Call) => {
        const [under, replaces] = [id, was]
        return call(how, () =>
          backend.prepare(under, press, seen, { left, replaces, tip })
        )
      }
      return {
        ask,
        fresh(how: Call) {
          was = id
          id = `${press} fresh`
          return ask(how)
        },
        accept: () => backend.accept(id, press),
        /** It ends with nothing signed. */
        ends(answer: ReturnType<typeof ask>, release: Call) {
          const [under, before] = [id, was]
          const end = (): PressEnd => {
            if (answer === 'another press' || answer === 'the same tip')
              return 'another press'
            const said = call(release, () => {
              if (both && before) backend.release(before, press)
              return backend.release(under, press)
            })
            return said === 'closed' ? 'closed' : 'not known'
          }
          const keeps = stillLeft(press, left, end())
          if (keeps.length) list = { id, was, presses: keeps }
        },
      }
    }
    turns.forEach((turn, i) => {
      if (i > 0) time += gap
      const press = begins(`press ${i}`)
      time += 100
      if (i > 0 && !slow) lateOnes()
      if (turn.crossed) otherTip()
      let answer = press.ask(turn.prepare)
      if (turn.again) {
        time += 15_000
        if (turn.again.crossed) otherTip()
        answer = press.ask(turn.again.prepare)
      }
      if (answer === 'ended') answer = press.fresh(turn.fresh ?? 'answered')
      else if (turn.fresh && typeof answer !== 'string')
        answer = press.fresh(turn.fresh)
      press.ends(answer, turn.release)
    })
    time += wait
    if (late === 'before') lateOnes()
    for (let tries = 1; tries <= 3; tries++) {
      const press = begins(`last ${tries}`)
      time += 100
      if (late === 'under') lateOnes()
      let answer = press.ask('answered')
      if (answer === 'ended') answer = press.fresh('answered')
      lateOnes()
      if (press.accept()) return tries
      press.ends(answer, 'never')
    }
    return Infinity
  }

  /** The chains and orders in which the last press is not a tip at once. */
  const notAtOnce = (
    chains: Turn[][],
    also: Parameters<typeof presses>[2],
    most = (_chain: Turn[], _late: string) => 1
  ) => {
    const bad: string[] = []
    for (const chain of chains)
      for (const late of ['before', 'under', 'after'] as const) {
        const tries = presses(chain, late, also)
        if (tries > most(chain, late))
          bad.push(`${JSON.stringify(chain)}; late: ${late}; ${tries}`)
      }
    return { count: bad.length, first: bad.slice(0, 3) }
  }
  const none = { count: 0, first: [] }

  const turns: Turn[] = CALLS.flatMap((prepare) =>
    CALLS.flatMap((release) =>
      [false, true].map((crossed) => ({ prepare, release, crossed }))
    )
  )

  it.each([0, LIFE + MARGIN / 2, LIFE + 2 * MARGIN])(
    'up to three presses ended unsigned, their calls answered, late or lost, and %i ms later the next one: it is one tip',
    (wait) => {
      const chains = [
        ...turns.map((one) => [one]),
        ...turns.flatMap((one) => turns.map((two) => [one, two])),
        ...turns.flatMap((one) =>
          turns.flatMap((two) => turns.map((three) => [one, two, three]))
        ),
      ]
      expect(chains).toHaveLength(33_824)
      expect(notAtOnce(chains, { wait })).toEqual(none)
      // Two late prepares that arrive under one finger are two changes that
      // its page could not know of: it can be refused once.
      const once = (chain: Turn[], late: string) =>
        late === 'under' &&
        chain.filter(({ prepare }) => prepare === 'late').length > 1
          ? 2
          : 1
      expect(notAtOnce(chains, { wait, slow: true }, once)).toEqual(none)
    }
  )

  // The same with more calls each: a fresh prepare, or the first one again.
  const longer = turns.flatMap((turn): Turn[] => [
    turn,
    ...(turn.prepare === 'answered'
      ? CALLS.map((fresh) => ({ ...turn, fresh }))
      : (['answered', 'no answer'] as const).flatMap((prepare) =>
          [false, true].map((crossed) => ({
            ...turn,
            again: { prepare, crossed },
          }))
        )),
  ])

  describe.each([
    { gap: 0, wait: 0 },
    { gap: 0, wait: LIFE + MARGIN / 2 },
    // The first prepare runs out while the second press asks again.
    { gap: LIFE - 10_000, wait: 0 },
  ])('$gap ms between two presses, $wait ms before the last one', (times) => {
    it.each([false, true])(
      'two presses that ask for a fresh prepare or ask again, ended unsigned, and the next one: it is one tip (both ids closed: %s)',
      (both) => {
        const chains = [
          ...longer.map((one) => [one]),
          ...longer.flatMap((one) => longer.map((two) => [one, two])),
        ]
        expect(chains).toHaveLength(25_760)
        expect(notAtOnce(chains, { ...times, both })).toEqual(none)
      }
    )
  })

  it('no page names more than eight: the oldest go', () => {
    const eight = Array.from({ length: 8 }, (_, i) => `press ${i}`)
    expect(stillLeft('now', eight, 'not known')).toEqual([
      'now',
      ...eight.slice(0, 7),
    ])
  })
})

it('the first tip beside a prepare of another device: refused each time, nothing left open, one tip once that prepare has run out', () => {
  let time = 0
  const backend = server(() => time)
  backend.prepare('device', 'device', null)
  const tries: boolean[] = []
  for (let i = 0; i <= 6; i++) {
    time = i * 60_000 + 500
    const id = `try-${i}`
    const seen = backend.revision()
    const answer = told(backend.prepare(id, id, seen))
    const no = crossed(early({ seen, down: at(time) }), answer, at(time))
    tries.push(!no)
    if (!no) break
    backend.release(id, id)
    expect(backend.openOf(id)).toBe(0)
  }
  expect(tries).toEqual([false, false, false, false, false, true])
  expect(backend.accept('device', 'device')).toBeNull()
  expect(backend.accept('try-5', 'try-5')).not.toBeNull()
})

describe('an old copy of the data is put back', () => {
  it.each([
    { number: 'known', tips: true },
    { number: 'known', tips: false },
    { number: 'not known', tips: true },
    { number: 'not known', tips: false },
  ])(
    'a press from before it, its number $number (tips before: $tips): refused once, and the next one is one tip',
    ({ number, tips }) => {
      let time = 1_000
      const backend = server(() => time)
      if (tips) {
        backend.prepare('before', 'before', null)
        backend.accept('before', 'before')
      }
      /** A press on that page: whether it is one tip. */
      const presses = (id: string, seen: string | null, at0: number) => {
        const answer = backend.prepare(id, id, seen)
        if (typeof answer === 'string') return false
        const press = early({ seen, waited: seen === null, down: at(at0) })
        if (!crossed(press, answer, at(time)))
          return backend.accept(id, id) !== null
        backend.release(id, id)
        return false
      }
      const putBack = backend.copy()
      const held = backend.revision()
      // The page is cut off from here on, and another device tips.
      time += 1_000
      backend.prepare('device', 'device', null)
      expect(backend.accept('device', 'device')).not.toBeNull()
      time += 1_000
      const down = time
      time += 1_000
      putBack()
      expect(backend.revision()).toBe(held)
      backend.renew()
      time += 1_000
      const seen = number === 'known' ? held : null
      expect(presses('one', seen, down)).toBe(false)
      expect(backend.openOf('one')).toBe(0)
      time += 1_000
      expect(presses('two', backend.revision(), time)).toBe(true)
    }
  )
})
