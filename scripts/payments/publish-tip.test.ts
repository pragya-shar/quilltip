// @vitest-environment happy-dom
/**
 * From a press to its entry in the outbox (`lib/payments/publishTip.ts`): the
 * entry is there for other tabs only while its page load holds its lock, and
 * the wait for that lock ends in one way. The real outbox, the real page load
 * and store, over a stand-in for the browser's locks that answers late.
 */
import { A, A_AGAIN, B, tokenNames, writeToken } from './sessionToken'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createOutbox,
  pageOutbox,
  type OutboxEntry,
} from '../../lib/payments/outbox'
import { loadLockName, pageLoad } from '../../lib/payments/pageLoad'
import {
  forgetResults,
  mayBecomeTip,
} from '../../lib/payments/pressAfterResult'
import {
  letGoUnused,
  publishTip,
  type LetGo,
} from '../../lib/payments/publishTip'
import { onReserved, reservedTips } from '../../lib/payments/reservedTips'
import { OUTBOX_KEY } from '../../lib/payments/storedTips'
import { TAP_WAIT_MS, paymentsStore } from '../../lib/payments/store'
import { paymentsActions } from '../../lib/payments/storeActions'
import { createLateLocks, browserGives } from './lateLocks'

const READER = 'user-a'
let locks: ReturnType<typeof createLateLocks>
let detach = () => {}
const outbox = pageOutbox()
/** What another tab reads: this browser's storage. */
const stored = (): OutboxEntry[] =>
  JSON.parse(localStorage.getItem(OUTBOX_KEY) ?? '[]')
const ids = () => stored().map(({ requestId }) => requestId)
const holds = (mark = pageLoad.mark()) =>
  locks.browser.held.has(loadLockName(mark))
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

let made = 0
const tipOf = (over: Partial<OutboxEntry> = {}): OutboxEntry => ({
  requestId: `req-${++made}`,
  load: pageLoad.mark(),
  userId: READER,
  pressedFor: A,
  articleId: 'a1',
  passage: null,
  amountCents: 100,
  estimate: '1',
  createdAt: Date.now(),
  meta: { articleTitle: 'The ledger', writerName: 'Tomás', href: null },
  ...over,
})
/** Another tab writes, and this page hears of it. */
const elsewhere = (entries: OutboxEntry[]) => {
  localStorage.setItem(OUTBOX_KEY, JSON.stringify(entries))
  window.dispatchEvent(new StorageEvent('storage', { key: OUTBOX_KEY }))
}

/** One press, and each way it ended. */
function press(
  entry = tipOf(),
  now: () => OutboxEntry | null = () => entry,
  into = outbox
): { entry: OutboxEntry; ends: ('written' | LetGo)[] } {
  const ends: ('written' | LetGo)[] = []
  publishTip({
    entry,
    pair: A,
    outbox: into,
    now,
    written: () => ends.push('written'),
    letGo: (why) => ends.push(why),
  })
  return { entry, ends }
}

beforeEach(() => {
  vi.useFakeTimers()
  locks = createLateLocks()
  browserGives(locks.page)
  detach = paymentsStore.attachShell()
  tokenNames(A)
  paymentsStore.setAuth('signed-in')
  paymentsActions.claim(A)
  locks.late.ms = 400
})
afterEach(async () => {
  pageLoad.renew()
  await pass(TAP_WAIT_MS)
  expect(reservedTips()).toEqual([])
  paymentsStore.setAuth('signed-out')
  detach()
  tokenNames(null)
  localStorage.clear()
  forgetResults()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('the entry of a press', () => {
  it('is there for other tabs only once this load holds its lock', async () => {
    const heldAt: boolean[] = []
    const stop = outbox.subscribe(() => heldAt.push(holds()))
    const { entry, ends } = press()
    expect(reservedTips()).toEqual([entry])
    await pass(399)
    expect({ stored: ids(), ends, holds: holds() }).toEqual({
      stored: [],
      ends: [],
      holds: false,
    })
    await pass(2)
    expect(ids()).toEqual([entry.requestId])
    expect(ends).toEqual(['written'])
    expect(heldAt).toEqual([true])
    expect(reservedTips()).toEqual([])
    stop()
  })

  it('says each change of the presses that wait, and the end of one before it is written', async () => {
    const heard: [number, number][] = []
    const stop = onReserved(() =>
      heard.push([reservedTips().length, ids().length])
    )
    press()
    expect(heard).toEqual([[1, 0]])
    await pass(401)
    expect(ids()).toHaveLength(1)
    // One more look at the lock ends nothing again.
    await pass(TAP_WAIT_MS)
    expect(heard).toEqual([
      [1, 0],
      [0, 0],
    ])
    stop()
    press()
    expect(heard).toHaveLength(2)
  })

  it('is written in the press itself by a load that holds its lock already', async () => {
    press()
    await pass(500)
    const { entry, ends } = press()
    expect(ids()).toContain(entry.requestId)
    expect(ends).toEqual(['written'])
  })

  it('is written in the press itself where the browser has no locks', () => {
    browserGives(undefined)
    const { entry, ends } = press()
    expect(ids()).toEqual([entry.requestId])
    expect(ends).toEqual(['written'])
  })

  it('two presses in the wait: both, in their order', async () => {
    const one = press()
    await pass(100)
    const two = press(tipOf({ articleId: 'a2' }))
    await pass(400)
    expect(ids()).toEqual([one.entry.requestId, two.entry.requestId])
    expect([one.ends, two.ends]).toEqual([['written'], ['written']])
  })

  it('is what stands to be sent under the lock, not what stood at the press', async () => {
    const waits = tipOf({ requestId: 'kept', waiting: true })
    const { ends } = press(waits, () => ({ ...waits, waiting: undefined }))
    await pass(500)
    expect(stored()[0]).not.toHaveProperty('waiting')
    expect(ends).toEqual(['written'])
  })
})

describe('a press that is let go', () => {
  /** Nothing of it is stored or reserved, it ended once, no lock stays, and
   * the next press is an ordinary one. */
  const over = async (
    { entry, ends }: ReturnType<typeof press>,
    why: LetGo,
    pair: string | null = A
  ) => {
    expect(ends).toEqual([why])
    expect(reservedTips()).toEqual([])
    await pass(2 * TAP_WAIT_MS)
    expect(ends).toEqual([why])
    expect(ids()).not.toContain(entry.requestId)
    expect(holds()).toBe(false)
    expect(holds(entry.load)).toBe(false)
    if (pair !== A) return
    locks.late.ms = 0
    browserGives(locks.page)
    const next = press()
    await pass(1)
    expect(next.ends).toEqual(['written'])
  }

  it.each<[string, unknown]>([
    [
      'refuses at once',
      {
        request: () => {
          throw new Error('refused')
        },
      },
    ],
    ['refuses later', { request: () => Promise.reject(new Error('refused')) }],
  ])('the browser %s', async (_name, refusing) => {
    browserGives(refusing)
    const pressed = press()
    await pass(1)
    await over(pressed, 'not-sent')
  })

  it('the lock did not come within the time a press waits', async () => {
    locks.late.ms = 60_000
    const pressed = press()
    await pass(TAP_WAIT_MS - 1)
    expect(pressed.ends).toEqual([])
    await pass(1)
    await over(pressed, 'not-sent')
  })

  it('one press gives up, and a later one still has its own time', async () => {
    locks.late.ms = TAP_WAIT_MS + 500
    const one = press()
    await pass(1_000)
    const two = press(tipOf({ articleId: 'a2' }))
    await pass(TAP_WAIT_MS - 1_000)
    expect([one.ends, two.ends]).toEqual([['not-sent'], []])
    await pass(501)
    expect(two.ends).toEqual(['written'])
    expect(ids()).toEqual([two.entry.requestId])
  })

  it.each([
    ['slept', TAP_WAIT_MS + 60_000],
    ['had its clock set back', -60_000],
  ])(
    'the page %s in the wait, and the lock is there after it',
    async (_n, by) => {
      const pressed = press()
      await pass(100)
      vi.setSystemTime(Date.now() + by)
      await pass(400)
      await over(pressed, 'not-sent')
    }
  )

  it('this browser cannot store it', async () => {
    const full = createOutbox({
      getItem: (key) => localStorage.getItem(key),
      setItem: () => {
        throw new Error('full')
      },
    })
    const pressed = press(tipOf(), undefined, full)
    await pass(500)
    await over(pressed, 'not-sent')
  })

  it.each<[string, () => void]>([
    ['is put away', () => pageLoad.renew(true)],
    [
      'is put away and comes back',
      () => {
        pageLoad.renew(true)
        pageLoad.renew()
      },
    ],
  ])('the page %s in the wait', async (_name, goes) => {
    const pressed = press()
    await pass(100)
    goes()
    // Before anybody is told of the new load.
    expect(pressed.ends).toEqual(['gone'])
    await pass(1_000)
    pageLoad.renew()
    await over(pressed, 'gone')
  })

  it('the page is put away already as it is pressed', async () => {
    pageLoad.renew(true)
    const pressed = press()
    await pass(500)
    expect(pressed.ends).toEqual(['gone'])
    pageLoad.renew()
    await over(pressed, 'gone')
  })

  it.each([
    ['another reader', B],
    ['nobody', null],
    ['the same reader, signed in again', A_AGAIN],
  ])('this browser holds %s: at once, and for good', async (_name, pair) => {
    const pressed = press()
    await pass(100)
    tokenNames(pair)
    expect(pressed.ends).toEqual(['gone'])
    // Back again before the lock is there.
    tokenNames(A)
    paymentsActions.claim(A)
    await over(pressed, 'gone')
  })

  it('the session changed and no event has said so', async () => {
    const pressed = press()
    writeToken(B)
    await pass(500)
    await over(pressed, 'gone', B)
  })

  it.each<[string, () => void]>([
    ['the page is put away', () => pageLoad.renew(true)],
    ['this browser holds another session', () => tokenNames(B)],
  ])(
    'the page asks who is here, and then %s: it ends as one that is gone',
    async (_name, goes) => {
      const pressed = press()
      await pass(100)
      paymentsStore.setAuth('loading')
      goes()
      expect(pressed.ends).toEqual(['gone'])
      tokenNames(A)
      paymentsStore.setAuth('signed-in')
      paymentsActions.claim(A)
      pageLoad.renew()
      await over(pressed, 'gone')
    }
  )

  it('what was pressed cannot be sent any more', async () => {
    let stands = true
    const entry = tipOf()
    const pressed = press(entry, () => (stands ? entry : null))
    stands = false
    await pass(500)
    await over(pressed, 'gone')
  })

  describe('a tip of this reader crossed it', () => {
    const other = () =>
      tipOf({ requestId: 'other', load: 'another-load', createdAt: 1 })
    beforeEach(() => vi.setSystemTime(new Date('2027-01-01T10:00:00Z')))

    it('it came', async () => {
      const pressed = press()
      await pass(100)
      elsewhere([{ ...other(), createdAt: Date.now() }])
      await pass(400)
      await over(pressed, 'crossed')
    })

    it('it came from a tab that made another one in the same moment', async () => {
      const stands = { ...other(), createdAt: Date.now() }
      elsewhere([stands])
      const pressed = press()
      await pass(100)
      elsewhere([stands, { ...stands, requestId: 'second' }])
      await pass(400)
      await over(pressed, 'crossed')
    })

    it('it came, and the lock did not: the press itself was not sent', async () => {
      locks.late.ms = 60_000
      const pressed = press()
      await pass(100)
      elsewhere([{ ...other(), createdAt: Date.now() }])
      await pass(TAP_WAIT_MS)
      await over(pressed, 'not-sent')
    })

    it('it came, and no event has said so', async () => {
      const pressed = press()
      localStorage.setItem(
        OUTBOX_KEY,
        JSON.stringify([{ ...other(), createdAt: Date.now() }])
      )
      await pass(500)
      await over(pressed, 'crossed')
    })

    it('it stood, and ended', async () => {
      elsewhere([{ ...other(), createdAt: Date.now() }])
      const pressed = press()
      await pass(100)
      elsewhere([])
      await pass(400)
      await over(pressed, 'crossed')
    })

    it('it came and ended again', async () => {
      const pressed = press()
      await pass(100)
      elsewhere([{ ...other(), createdAt: Date.now() }])
      await pass(100)
      elsewhere([])
      await pass(300)
      await over(pressed, 'crossed')
    })

    it('the same tip went out again under its id', async () => {
      elsewhere([{ ...other(), createdAt: Date.now() - 1_000 }])
      const pressed = press()
      await pass(100)
      elsewhere([{ ...other(), createdAt: Date.now() }])
      await pass(400)
      await over(pressed, 'crossed')
    })

    it.each<[string, Partial<OutboxEntry>]>([
      ['stands on', {}],
      ['was signed', { submit: { prepareId: 'p' } as never }],
      ['goes on under a new id', { requestId: 'new', pastIds: ['other'] }],
    ])('not one that %s: the press is a tip', async (_name, change) => {
      const stands = { ...other(), createdAt: Date.now() }
      elsewhere([stands])
      const { entry, ends } = press()
      await pass(100)
      elsewhere([{ ...stands, ...change }])
      await pass(400)
      expect(ends).toEqual(['written'])
      expect(ids()).toContain(entry.requestId)
    })

    it('not one of another reader', async () => {
      const { ends } = press()
      await pass(100)
      elsewhere([{ ...other(), userId: 'user-b', createdAt: Date.now() }])
      await pass(400)
      expect(ends).toEqual(['written'])
    })
  })
})

describe('the lock while a press waits for it', () => {
  it('is not let go because the tip before has ended', async () => {
    const one = press()
    await pass(500)
    // It ends, and another is pressed before the engine has drawn that.
    outbox.remove(one.entry.requestId)
    pageLoad.renew()
    const two = press()
    letGoUnused(outbox, READER)
    await pass(500)
    expect(two.ends).toEqual(['written'])
    expect(holds()).toBe(true)
  })

  it('goes with the last tip', async () => {
    const { entry } = press()
    await pass(500)
    letGoUnused(outbox, READER)
    await pass(1)
    expect(holds()).toBe(true)
    outbox.remove(entry.requestId)
    letGoUnused(outbox, READER)
    await pass(1)
    expect(holds()).toBe(false)
  })
})

describe('once a press has ended', () => {
  it.each<[string, number]>([
    ['written', 400],
    ['let go', 60_000],
  ])('%s: it listens to nothing any more', async (_name, late) => {
    locks.late.ms = late
    let listening = 0
    const counted = (
      subscribe: (listener: () => void) => () => void
    ): typeof subscribe => {
      return (listener) => {
        listening += 1
        const stop = subscribe(listener)
        return () => {
          listening -= 1
          stop()
        }
      }
    }
    const sessions = counted(paymentsStore.subscribe)
    vi.spyOn(paymentsStore, 'subscribe').mockImplementation(sessions)
    const { ends } = press(tipOf(), undefined, {
      ...outbox,
      subscribe: counted(outbox.subscribe),
    })
    expect(listening).toBe(2)
    await pass(TAP_WAIT_MS)
    expect(ends).toHaveLength(1)
    expect(listening).toBe(0)
  })
})

describe('a press that is kept meanwhile (`mayBecomeTip`)', () => {
  it('is no tip while another press of its reader waits for the lock', async () => {
    const at = Date.now()
    await pass(100)
    // Pressed first, and taken only now: no time says which came before.
    press()
    expect(mayBecomeTip(READER, at)).toBe(false)
    expect(mayBecomeTip(READER, Date.now())).toBe(false)
    expect(mayBecomeTip('user-b', Date.now())).toBe(true)
  })
})
