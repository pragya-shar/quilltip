/**
 * The writer's words on this device, checked against a model of them over
 * seeded random orders of what can happen to a draft: two editor pages of
 * one browser and a third page that only loads, on one store and one
 * emergency slot, signed out and signed in.
 *
 * The model is every distinct set of words the writer typed and has not
 * typed over, deleted, published or changed on another device. After every
 * step:
 *  (a) each set is in a record (this device's or the account's) or in the
 *      emergency slot, unless an open page shows it and keeps the writer
 *      there (it needs the leave guard, or does not say it is saved);
 *  (b) no two records of one writer hold the same title and words;
 *  (d) no page says its words are safe, as the leave check reads it, while
 *      they are in no record and not in the slot;
 *  (i) a page that is left has put its words in a safe place, unless this
 *      browser's storage refuses them or holds another page's version of
 *      the same draft.
 * At the end, with every page settled, left and loaded again:
 *  (c) the emergency slot is empty, and (a) and (b) hold for every set;
 *  (e) a copy the writer deleted has not come back;
 *  (f) a copy is kept only where versions diverged: no two records of one
 *      writer, whatever their titles, hold words of which one was built on
 *      the other (one line of versions is never split in two), and no two
 *      of the account's drafts do;
 *  (g) with no divergence the draft itself holds the newest words: no
 *      record holds words the writer typed over;
 *  (h) signed in, each set is where the writer can open and edit it: in a
 *      record that is not a published article's, or in an account draft
 *      (words never sent are not hidden in a published article's record).
 * Words are built on others here when they start with them: each set
 * adds a word no other set has, so a fork has words of its own on both
 * sides and (f) holds for it.
 *
 * A failure prints its mode, seed and steps. MODEL_SEED=<n> replays one
 * seed (with MODEL_MODE), MODEL_TRACE=1 prints what each step left and
 * every store write, MODEL_RUNS=<n> sets how many run per mode (3,000).
 */
import { afterEach, beforeEach, describe, it, vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import {
  DEVICE_SLOW_MS,
  DraftSession,
  sendWaitingDrafts,
  type AccountPort,
  type DraftStatus,
  type OpenTarget,
  type Timers,
} from '../../lib/drafts/session'
import { documentWords } from '../../lib/drafts/documentText'
import {
  clearEmergency,
  emergencyCopies,
  openDeviceStore,
  readEmergency,
  recoverEmergency,
  type DeviceStore,
} from '../../lib/drafts/deviceStore'
import {
  EMERGENCY_KEY,
  newLocalId,
  type DraftRecord,
} from '../../lib/drafts/record'
import { FakeAccount, MemoryStorage, doc } from './helpers'

type Mode = 'signed-out' | 'signed-in'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
})
afterEach(() => {
  vi.useRealTimers()
})

/** Lets IndexedDB (which runs on real macrotasks) finish its work. */
async function settle() {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r))
}
async function tick(ms: number) {
  await settle()
  await vi.advanceTimersByTimeAsync(ms)
  await settle()
}

/** A small seeded generator (mulberry32). */
function generator(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const wordsOf = (content: DraftRecord['doc'] | null | undefined) =>
  documentWords(content)

/** What the leave check (draftSafety) reads as safe. */
function claimsSafe(status: DraftStatus): boolean {
  switch (status.kind) {
    case 'saved':
    case 'device':
    case 'unsent':
    case 'saving':
      return true
    case 'device-only':
      return status.reason !== 'held'
    default:
      return false
  }
}

const COPY_SUFFIX = ' (this device)'

/** One page of the browser. Frozen: in the back-forward cache, so nothing
 * of it runs. Stalled: its store does not answer (another page holds it).
 * Slow: its store does the work but answers late, so a page that goes away
 * meanwhile leaves the work done and never hears of it. */
type Page = {
  name: string
  /** Which load of the tab this is: the work of an earlier load, gone
   * with it, never runs again. */
  load: number
  store: DeviceStore | null
  session: DraftSession | null
  closing: boolean
  frozen: boolean
  stalled: boolean
  slow: boolean
  dead: boolean
  later: (() => void)[]
  waiters: (() => void)[]
  /** What the last leave said; null when typed since, or never left. */
  leftSafe: boolean | null
  holds: Map<string, number>
  rowKey: string | null
  /** A load's recovery still running (the third page). */
  pending: Promise<unknown> | null
}

function newPage(name: string, load = 0): Page {
  return {
    name,
    load,
    store: null,
    session: null,
    closing: false,
    frozen: false,
    stalled: false,
    slow: false,
    dead: false,
    later: [],
    waiters: [],
    leftSafe: null,
    holds: new Map(),
    rowKey: null,
    pending: null,
  }
}

function wake(page: Page) {
  const waiters = page.waiters
  page.waiters = []
  for (const resume of waiters) resume()
}

/** Waits while `blocked` holds; never returns for a page that is gone. */
async function gate(page: Page, load: number, blocked: () => boolean) {
  const gone = () => page.dead || page.load !== load
  while (blocked() || gone()) {
    if (gone()) return new Promise<never>(() => {})
    await new Promise<void>((resume) => page.waiters.push(resume))
  }
}

/** The store as one page sees it: nothing starts while the page is frozen
 * or the store is held, and no answer arrives while the page is frozen or
 * the store is slow. */
function pageStore(base: DeviceStore, page: Page): DeviceStore {
  const load = page.load
  const run = async <R>(op: () => Promise<R>): Promise<R> => {
    await gate(page, load, () => page.frozen || page.stalled)
    const result = await op()
    await gate(page, load, () => page.frozen || page.slow)
    return result
  }
  const note = (what: string) => {
    if (process.env.MODEL_TRACE) console.log(`   ${page.name} store: ${what}`)
  }
  return {
    kind: base.kind,
    get: (id) => run(() => base.get(id)),
    findByServerId: (id) => run(() => base.findByServerId(id)),
    list: () => run(() => base.list()),
    write: (record, expected) =>
      run(() => {
        note(
          `write ${record.localId.slice(-4)} rev ${record.rev} (${wordsOf(record.doc)}) over ${expected}`
        )
        return base.write(record, expected)
      }),
    update: (id, change) => run(() => base.update(id, change)),
    commit: (ops) =>
      run(() => {
        note(
          `commit ${JSON.stringify({ put: ops.put?.map((r) => r.localId.slice(-4)), remove: ops.remove?.map((r) => r.localId.slice(-4)) })}`
        )
        return base.commit(ops)
      }),
    remove: (id, ifRev) =>
      run(() => {
        note(`remove ${id.slice(-4)} at ${ifRev}`)
        return base.remove(id, ifRev)
      }),
    keep: (copy, from, how) =>
      run(() => {
        note(
          `keep ${copy.localId.slice(-4)} "${copy.title}" (${wordsOf(copy.doc)})`
        )
        return base.keep(copy, from, how)
      }),
  }
}

/** A page's timers: nothing fires while it is frozen (it fires on thaw). */
function pageTimers(page: Page): Timers {
  type Handle = { cancelled: boolean; id: unknown }
  const load = page.load
  return {
    setTimeout: (run, ms) => {
      const handle: Handle = { cancelled: false, id: null }
      handle.id = setTimeout(() => {
        if (handle.cancelled || page.dead || page.load !== load) return
        if (page.frozen)
          page.later.push(() => {
            if (!handle.cancelled) run()
          })
        else run()
      }, ms)
      return handle
    },
    clearTimeout: (h) => {
      const handle = h as Handle
      handle.cancelled = true
      clearTimeout(handle.id as ReturnType<typeof setTimeout>)
    },
  }
}

/** The account as one page reaches it: no answer while it is frozen. */
function pageAccount(account: FakeAccount, page: Page): AccountPort {
  const load = page.load
  const run = async <R>(op: () => Promise<R>): Promise<R> => {
    await gate(page, load, () => page.frozen)
    try {
      const result = await op()
      await gate(page, load, () => page.frozen)
      return result
    } catch (error) {
      await gate(page, load, () => page.frozen)
      throw error
    }
  }
  return {
    save: (request) => run(() => account.save(request)),
    readRow: (id) => run(() => account.readRow(id)),
  }
}

class ModelFailure extends Error {}

class World {
  readonly rng: () => number
  readonly idb = new IDBFactory()
  readonly storage = new MemoryStorage()
  readonly account = new FakeAccount('u1')
  readonly a = newPage('A')
  readonly b = newPage('B')
  /** A page that only loads (the desk in a third tab): it recovers. */
  readonly c = newPage('C')
  /** The model: every set of words to keep. */
  readonly words = new Set<string>()
  readonly deleted = new Set<string>()
  /** Words a page replaced by typing on them. */
  readonly typedOver = new Set<string>()
  readonly steps: string[] = []
  private token = 0
  private drafts = 0
  private names = new Map<string, string>()
  private background: Promise<unknown>[] = []
  checker!: DeviceStore

  constructor(
    readonly mode: Mode,
    readonly seed: number
  ) {
    this.rng = generator(seed * 2 + (mode === 'signed-in' ? 1 : 0))
  }

  get signedIn() {
    return this.mode === 'signed-in'
  }
  get editors() {
    return [this.a, this.b]
  }

  async start() {
    this.checker = await openDeviceStore({
      indexedDB: this.idb,
      storage: this.storage,
    })
  }

  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.rng() * items.length)]!
  }

  name(localId: string): string {
    let name = this.names.get(localId)
    if (!name) {
      name = `d${this.names.size + 1}`
      this.names.set(localId, name)
    }
    return name
  }

  openIds(): Set<string> {
    const ids = new Set<string>()
    for (const page of [this.a, this.b, this.c])
      if (!page.dead) for (const id of page.holds.keys()) ids.add(id)
    return ids
  }

  /** A fresh page load: the store opens, and moves the slot in. */
  async load(page: Page): Promise<DeviceStore> {
    Object.assign(
      page,
      newPage(page.name, page.dead ? page.load + 1 : page.load)
    )
    const raw = await openDeviceStore({
      indexedDB: this.idb,
      storage: this.storage,
    })
    page.store = pageStore(raw, page)
    return page.store
  }

  async open(page: Page, target: OpenTarget) {
    const store = await this.load(page)
    const session = await DraftSession.open(
      {
        store,
        storage: this.storage,
        userId: this.signedIn ? 'u1' : null,
        account: this.signedIn ? pageAccount(this.account, page) : null,
        timers: pageTimers(page),
        deviceDelayMs: 500,
        hold: (localId) => {
          page.holds.set(localId, (page.holds.get(localId) ?? 0) + 1)
          let released = false
          return () => {
            if (released) return
            released = true
            const left = (page.holds.get(localId) ?? 1) - 1
            if (left > 0) page.holds.set(localId, left)
            else page.holds.delete(localId)
          }
        },
      },
      target
    )
    page.session = session
    await tick(0)
  }

  /** The editor types: these words replace the ones it showed. */
  type(page: Page) {
    const session = page.session!
    const old = wordsOf(session.record.doc)
    const next = old ? `${old} w${++this.token}` : `w${++this.token}`
    session.change(
      session.record.rev === 0 && !old
        ? { title: `Draft ${++this.drafts}`, doc: doc(next) }
        : { doc: doc(next) }
    )
    this.words.delete(old)
    if (old) this.typedOver.add(old)
    this.words.add(next)
    page.leftSafe = null
  }

  thaw(page: Page) {
    page.frozen = false
    page.stalled = false
    page.slow = false
    const later = page.later
    page.later = []
    for (const run of later) run()
    wake(page)
  }

  evict(page: Page) {
    page.dead = true
    page.frozen = false
    page.later = []
    page.waiters = []
    page.session = null
    page.closing = false
    page.holds.clear()
  }

  /** The account's copy reaches each open editor, as its subscription
   * would: whenever it changes. */
  async deliverRows() {
    if (!this.signedIn) return
    for (const page of this.editors) {
      const session = page.session
      if (!session || page.dead || page.frozen) continue
      const id = session.serverId
      if (!id) continue
      const row = this.account.row(id)
      const key = row ? `${id}:${row.updatedAt}:${row.published}` : `${id}:-`
      if (key === page.rowKey) continue
      page.rowKey = key
      // Not awaited: a page whose store is held answers later.
      void session.applyAccountRow(row).catch(() => {})
      await settle()
    }
  }

  /** The desk sends drafts no page holds open. */
  async push() {
    let done = false
    const run = sendWaitingDrafts({
      store: this.checker,
      userId: 'u1',
      account: this.account,
      readRow: (id) => this.account.readRow(id),
      open: this.openIds(),
      storage: this.storage,
    }).finally(() => {
      done = true
    })
    await tick(2_500)
    if (!done) this.background.push(run)
  }

  async records(): Promise<DraftRecord[]> {
    return this.checker.list()
  }

  fail(problem: string): never {
    throw new ModelFailure(
      [
        `${problem}`,
        `mode ${this.mode}, seed ${this.seed} (MODEL_MODE=${this.mode} MODEL_SEED=${this.seed})`,
        ...this.steps.map((step, i) => `  ${i + 1}. ${step}`),
      ].join('\n')
    )
  }

  /** (i): asked as a page is left. */
  leave(page: Page): boolean {
    const session = page.session!
    const safe = session.pageHidden()
    if (
      !safe &&
      !this.storage.refuse &&
      !readEmergency(this.storage, session.localId)
    )
      this.fail(`page ${page.name} is left, and its words are not safe`)
    return safe
  }

  /** MODEL_TRACE=1: what each step left, for a replayed seed. */
  async trace(label: string) {
    if (!process.env.MODEL_TRACE) return
    const records = await this.records()
    const lines = [`-- ${label}`]
    for (const r of records)
      lines.push(
        `   record ${this.name(r.localId)} rev ${r.rev} "${r.title}" (${wordsOf(r.doc)}) server ${r.serverId} synced ${r.syncedRev}`
      )
    for (const slot of emergencyCopies(this.storage))
      lines.push(
        `   slot ${this.name(slot.localId)} rev ${slot.rev} (${wordsOf(slot.doc)})`
      )
    for (const row of this.account.rows.values())
      lines.push(
        `   row ${row.id} "${row.title}" (${wordsOf(row.content)})${row.published ? ' published' : ''}`
      )
    for (const page of this.editors)
      if (page.session)
        lines.push(
          `   page ${page.name} ${this.name(page.session.localId)} rev ${page.session.record.rev} (${wordsOf(page.session.record.doc)}) ${JSON.stringify(page.session.status)} guard ${page.session.needsLeaveGuard}`
        )
    lines.push(`   model: ${[...this.words].join(' | ')}`)
    console.log(lines.join('\n'))
  }

  async check(atRest: boolean) {
    const records = await this.records()
    const slots = emergencyCopies(this.storage)
    const rows = this.signedIn ? [...this.account.rows.values()] : []
    const has = (words: string) =>
      records.some((r) => wordsOf(r.doc) === words) ||
      slots.some((slot) => wordsOf(slot.doc) === words) ||
      rows.some((row) => wordsOf(row.content) === words)
    // (b)
    const seen = new Set<string>()
    for (const r of records) {
      const key = `${r.ownerId}|${r.title}|${wordsOf(r.doc)}`
      if (seen.has(key))
        this.fail(
          `two records of one writer hold the same title and words: ${key}`
        )
      seen.add(key)
    }
    const rowSeen = new Set<string>()
    for (const row of rows) {
      if (row.published) continue
      const key = `${row.title}|${wordsOf(row.content)}`
      if (rowSeen.has(key))
        this.fail(`two account drafts hold the same title and words: ${key}`)
      rowSeen.add(key)
    }
    // (d), for words the model keeps (a page may still show words typed
    // over in another page: they are kept as what was built on them).
    for (const page of this.editors) {
      const session = page.session
      if (!session || page.dead || page.frozen) continue
      const words = wordsOf(session.record.doc)
      if (!words || !this.words.has(words)) continue
      if (claimsSafe(session.status) && !session.needsLeaveGuard && !has(words))
        this.fail(
          `page ${page.name} says ${session.status.kind} while its words are in no record and not in the slot: "${words}"`
        )
    }
    // (a)
    const shownUnsaved = (words: string) =>
      this.editors.some((page) => {
        const session = page.session
        if (!session || page.dead) return false
        if (wordsOf(session.record.doc) !== words) return false
        return session.needsLeaveGuard || !claimsSafe(session.status)
      })
    for (const words of this.words) {
      if (has(words)) continue
      if (!atRest && shownUnsaved(words)) continue
      this.fail(`words the writer typed are lost: "${words}"`)
    }
    if (!atRest) return
    // (c)
    for (let i = 0; i < this.storage.length; i++)
      if (this.storage.key(i)!.startsWith(EMERGENCY_KEY))
        this.fail('the emergency slot is not empty at rest')
    // (e)
    for (const words of this.deleted)
      if (
        !this.words.has(words) &&
        records.some((r) => wordsOf(r.doc) === words)
      )
        this.fail(`a copy the writer deleted came back: "${words}"`)
    // (f)
    for (const a of records)
      for (const b of records) {
        const older = wordsOf(a.doc)
        if (a === b || !older || a.ownerId !== b.ownerId) continue
        if (wordsOf(b.doc).startsWith(`${older} `))
          this.fail(
            `record ${this.name(b.localId)} "${b.title}" is built on record ${this.name(a.localId)} "${a.title}" ("${older}") and kept beside it`
          )
      }
    const drafts = rows.filter((row) => !row.published)
    for (const a of drafts)
      for (const b of drafts) {
        const older = wordsOf(a.content)
        if (a === b || !older) continue
        if (wordsOf(b.content).startsWith(`${older} `))
          this.fail(
            `account draft ${b.id} "${b.title}" is built on account draft ${a.id} "${a.title}" ("${older}") and kept beside it`
          )
      }
    // (h)
    if (this.signedIn)
      for (const words of this.words) {
        const editable =
          records.some(
            (r) =>
              wordsOf(r.doc) === words &&
              !(r.serverId && this.account.row(r.serverId)?.published)
          ) || drafts.some((row) => wordsOf(row.content) === words)
        if (!editable)
          this.fail(
            `words the writer typed are only in the record of a published article: "${words}"`
          )
      }
    // (g)
    for (const r of records) {
      const words = wordsOf(r.doc)
      if (this.typedOver.has(words) && !this.words.has(words))
        this.fail(
          `record ${this.name(r.localId)} "${r.title}" holds words the writer typed over: "${words}"`
        )
    }
  }

  /** Every page settles: frozen ones come back or are dropped, stores
   * answer, the editors are left and closed, and a last page loads. */
  async rest() {
    this.storage.refuse = false
    for (const page of [this.a, this.b, this.c]) {
      if (page.dead) continue
      if (page.frozen && page !== this.c && this.rng() < 0.5) {
        this.steps.push(`(rest) ${page.name} is dropped from the cache`)
        this.evict(page)
      } else if (page.frozen || page.stalled || page.slow) {
        this.steps.push(`(rest) ${page.name} comes back`)
        this.thaw(page)
      }
    }
    for (let i = 0; i < 4; i++) {
      await this.deliverRows()
      await tick(31_000)
      await this.trace(`(rest) 31 s pass`)
    }
    for (const page of this.editors) {
      const session = page.session
      if (!session || page.dead) continue
      session.pageHidden()
      void session.close()
    }
    await tick(1_000)
    await this.deliverRows()
    await tick(31_000)
    await openDeviceStore({ indexedDB: this.idb, storage: this.storage })
    await settle()
    if (this.signedIn) {
      await this.push()
      await tick(31_000)
    }
    await this.trace('at rest')
    await this.check(true)
  }
}

type Step = {
  name: string
  weight: number
  signedInOnly?: boolean
  /** Runs the step and says what happened, or null when it cannot run. */
  run: (w: World) => Promise<string | null>
}

const live = (page: Page) => !page.dead && !page.frozen
const editable = (page: Page) => {
  const session = page.session
  if (!session || !live(page) || page.closing) return false
  const kind = session.status.kind
  return kind !== 'loading' && kind !== 'locked' && kind !== 'gone'
}

const STEPS: Step[] = [
  {
    name: 'open',
    weight: 3,
    run: async (w) => {
      const pages = w.editors.filter(
        (p) => !p.session && !p.closing && !p.frozen
      )
      if (!pages.length) return null
      const page = w.pick(pages)
      const other = page === w.a ? w.b : w.a
      const records = (await w.records()).filter((r) => r.rev > 0)
      let target: OpenTarget
      let what: string
      if (other.session && !other.dead && w.rng() < 0.6) {
        target = { kind: 'local', localId: other.session.localId }
        what = `the draft open in ${other.name} (${w.name(other.session.localId)})`
      } else if (records.length && w.rng() < 0.6) {
        const record = w.pick(records)
        target = { kind: 'local', localId: record.localId }
        what = w.name(record.localId)
      } else {
        const localId = newLocalId()
        target = { kind: 'local', localId, fresh: true }
        what = `a new draft ${w.name(localId)}`
      }
      await w.open(page, target)
      if (what.startsWith('a new') && editable(page)) {
        w.type(page)
        await tick(0)
      }
      return `${page.name} opens ${what}`
    },
  },
  {
    name: 'type',
    weight: 6,
    run: async (w) => {
      const pages = w.editors.filter(editable)
      if (!pages.length) return null
      const page = w.pick(pages)
      w.type(page)
      await tick(0)
      return `${page.name} types (${wordsOf(page.session!.record.doc)})`
    },
  },
  {
    name: 'debounced save',
    weight: 3,
    run: async () => {
      await tick(600)
      return 'time passes (0.6 s)'
    },
  },
  {
    name: 'stalled save',
    weight: 2,
    run: async (w) => {
      const pages = [w.a, w.b].filter((p) => live(p) && !p.stalled)
      if (!pages.length) return null
      const page = w.pick(pages)
      page.stalled = true
      await tick(DEVICE_SLOW_MS + 100)
      return `${page.name}'s store stops answering (2.1 s pass)`
    },
  },
  {
    name: 'leave',
    weight: 2,
    run: async (w) => {
      const pages = w.editors.filter((p) => p.session && live(p) && !p.closing)
      if (!pages.length) return null
      const page = w.pick(pages)
      page.leftSafe = w.leave(page)
      await tick(0)
      return `${page.name} is left (${page.leftSafe ? 'safe' : 'not safe'})`
    },
  },
  {
    name: 'slow answers',
    weight: 1,
    run: async (w) => {
      const pages = w.editors.filter(
        (p) => p.session && live(p) && !p.stalled && !p.slow
      )
      if (!pages.length) return null
      const page = w.pick(pages)
      page.slow = true
      await tick(0)
      return `${page.name}'s store saves but answers late`
    },
  },
  {
    name: 'navigate away',
    weight: 1,
    run: async (w) => {
      const pages = w.editors.filter((p) => p.session && live(p) && !p.closing)
      if (!pages.length) return null
      const page = w.pick(pages)
      // The writer goes to another page of the site: the editor hides and
      // is gone. Work its store already took is done; it hears no answer.
      // Not safe to leave: the leave guard keeps the writer here.
      if (!w.leave(page)) {
        page.leftSafe = false
        await tick(0)
        return `${page.name} is left (not safe), the writer stays`
      }
      w.evict(page)
      await tick(0)
      return `${page.name} navigates away`
    },
  },
  {
    name: 'freeze',
    weight: 2,
    run: async (w) => {
      const pages = w.editors.filter(
        (p) => p.session && live(p) && p.leftSafe === true
      )
      if (!pages.length) return null
      const page = w.pick(pages)
      page.frozen = true
      return `${page.name} is frozen`
    },
  },
  {
    name: 'thaw',
    weight: 2,
    run: async (w) => {
      const pages = [w.a, w.b, w.c].filter(
        (p) => !p.dead && (p.frozen || p.stalled || p.slow)
      )
      if (!pages.length) return null
      const page = w.pick(pages)
      const was = page.frozen ? 'comes back' : 'store answers again'
      w.thaw(page)
      await tick(0)
      return `${page.name} ${was}`
    },
  },
  {
    name: 'recover',
    weight: 2,
    run: async (w) => {
      if (w.c.pending) return null
      Object.assign(w.c, newPage('C', w.c.load + 1))
      const held = w.rng() < 0.5
      w.c.stalled = held
      let done = false
      w.c.pending = recoverEmergency(pageStore(w.checker, w.c), w.storage)
        .catch(() => {})
        .finally(() => {
          done = true
        })
      await tick(0)
      if (done) w.c.pending = null
      return held
        ? 'C loads; its store waits for another page'
        : 'C loads (recovery)'
    },
  },
  {
    name: 'fork by the returning page',
    weight: 2,
    run: async (w) => {
      const pages = w.editors.filter((p) => p.frozen && p.session && !p.dead)
      if (!pages.length) return null
      const page = w.pick(pages)
      w.thaw(page)
      await tick(0)
      if (!editable(page)) return `${page.name} comes back`
      w.type(page)
      await tick(600)
      return `${page.name} comes back and types (${wordsOf(page.session?.record.doc)})`
    },
  },
  {
    name: 'edit a kept copy',
    weight: 1,
    run: async (w) => {
      const pages = w.editors.filter(
        (p) => !p.session && !p.closing && !p.frozen
      )
      const copies = (await w.records()).filter((r) =>
        r.title.endsWith(COPY_SUFFIX)
      )
      if (!pages.length || !copies.length) return null
      const page = w.pick(pages)
      const copy = w.pick(copies)
      await w.open(page, { kind: 'local', localId: copy.localId })
      if (!editable(page))
        return `${page.name} opens copy ${w.name(copy.localId)}`
      w.type(page)
      await tick(600)
      return `${page.name} opens copy ${w.name(copy.localId)} and types (${wordsOf(page.session!.record.doc)})`
    },
  },
  {
    name: 'delete a kept copy',
    weight: 1,
    run: async (w) => {
      const open = w.openIds()
      const copies = (await w.records()).filter(
        (r) => r.title.endsWith(COPY_SUFFIX) && !open.has(r.localId)
      )
      if (!copies.length) return null
      const copy = w.pick(copies)
      if (w.signedIn && copy.serverId) w.account.deleteRow(copy.serverId)
      for (const record of await w.records())
        if (
          record.localId === copy.localId ||
          (copy.serverId && record.serverId === copy.serverId)
        )
          await w.checker.remove(record.localId)
      clearEmergency(copy.localId, w.storage)
      const words = wordsOf(copy.doc)
      w.words.delete(words)
      w.deleted.add(words)
      await tick(0)
      return `the writer deletes copy ${w.name(copy.localId)} (${words})`
    },
  },
  {
    name: 'close',
    weight: 1,
    run: async (w) => {
      const pages = w.editors.filter((p) => p.session && live(p) && !p.closing)
      if (!pages.length) return null
      const page = w.pick(pages)
      const session = page.session!
      page.closing = true
      void session.close().then(() => {
        if (page.session === session) {
          page.session = null
          page.closing = false
        }
      })
      await tick(0)
      return `${page.name} closes the editor`
    },
  },
  {
    name: 'storage refuses',
    weight: 1,
    run: async (w) => {
      w.storage.refuse = !w.storage.refuse
      return w.storage.refuse
        ? 'the emergency slot refuses writes'
        : 'the emergency slot takes writes again'
    },
  },
  {
    name: 'account push',
    weight: 2,
    signedInOnly: true,
    run: async (w) => {
      await w.push()
      return 'the desk sends waiting drafts'
    },
  },
  {
    name: 'account pull',
    weight: 1,
    signedInOnly: true,
    run: async (w) => {
      const rows = [...w.account.rows.values()].filter((r) => !r.published)
      if (!rows.length) return null
      const row = w.pick(rows)
      const old = wordsOf(row.content)
      const next = `${old} e${w.steps.length + 1}`
      w.account.editElsewhere(row.id, row.title, doc(next))
      w.words.delete(old)
      return `another device changes ${row.id} (${next})`
    },
  },
  {
    name: 'publish',
    weight: 1,
    signedInOnly: true,
    run: async (w) => {
      const pages = w.editors.filter(
        (p) =>
          editable(p) &&
          p.session!.status.kind === 'saved' &&
          p.session!.serverId !== null
      )
      if (pages.length && w.rng() < 0.5) {
        const page = w.pick(pages)
        const session = page.session!
        const id = session.serverId!
        w.account.publish(id)
        w.words.delete(wordsOf(session.record.doc))
        void session.forget()
        page.session = null
        await tick(0)
        return `${page.name} publishes ${id}`
      }
      const rows = [...w.account.rows.values()].filter((r) => !r.published)
      if (!rows.length) return null
      const row = w.pick(rows)
      w.account.publish(row.id)
      w.words.delete(wordsOf(row.content))
      return `${row.id} is published on another device`
    },
  },
]

/** Drawn in a series of its own only (MODEL_GONE=1 with MODEL_SEED), so the
 * seeds of the first one, and the fixed cases, draw what they always drew. */
const GONE_AT_ONCE: Step[] = [
  {
    name: 'close and load',
    weight: 4,
    run: async (w) => {
      const pages = w.editors.filter((p) => p.session && live(p) && !p.closing)
      if (!pages.length || w.storage.refuse) return null
      const page = w.pick(pages)
      const session = page.session!
      const words = wordsOf(session.record.doc)
      // Not where the slot holds another page's version of this very draft:
      // these words have no place then, and the page says so.
      const held = readEmergency(w.storage, session.localId)
      if (held && !words.startsWith(wordsOf(held.doc))) return null
      // The editor closes inside the app, and the next route loads the page
      // anew at once: nothing the close began is ever heard of again.
      void session.close()
      w.evict(page)
      await tick(0)
      return `${page.name} closes the editor and loads anew at once (${words})`
    },
  },
]

/** Each run starts from the same clock, after the previous run's work has
 * drained, so a seed replays the same alone and in a batch. */
const START = new Date('2026-01-01T00:00:00Z')

/** Runs one seeded sequence. With `script` (step names, in order) the steps
 * are not drawn: the seed picks only pages and branches, for a fixed case
 * whose order is too rare to be drawn. */
async function runOne(
  mode: Mode,
  seed: number,
  script?: readonly string[],
  more: Step[] = []
) {
  vi.clearAllTimers()
  for (let i = 0; i < 10; i++) await settle()
  vi.setSystemTime(START)
  const w = new World(mode, seed)
  await w.start()
  const steps = [...STEPS, ...more].filter((s) => !s.signedInOnly || w.signedIn)
  const total = steps.reduce((sum, s) => sum + s.weight, 0)
  const count = script ? script.length : 3 + Math.floor(w.rng() * 10)
  try {
    for (let n = 0; n < count; n++) {
      let said: string | null = null
      if (script) {
        const step = steps.find((s) => s.name === script[n])
        if (!step) throw new Error(`no step "${script[n]}"`)
        said = await step.run(w)
        if (said === null) continue
      }
      for (let tries = 0; tries < 20 && said === null; tries++) {
        let roll = w.rng() * total
        const step = steps.find((s) => (roll -= s.weight) < 0) ?? steps[0]!
        said = await step.run(w)
      }
      if (said === null) break
      w.steps.push(said)
      await w.deliverRows()
      await w.trace(said)
      await w.check(false)
    }
    await w.rest()
  } finally {
    vi.clearAllTimers()
  }
}

const RUNS = Number(process.env.MODEL_RUNS ?? 3_000)
const BATCH = 250

describe('the writer’s words, against a model of them', () => {
  if (process.env.MODEL_SEED) {
    const mode = (process.env.MODEL_MODE ?? 'signed-out') as Mode
    const seed = Number(process.env.MODEL_SEED)
    const more = process.env.MODEL_GONE ? GONE_AT_ONCE : []
    it(
      `${mode}, seed ${seed}`,
      () => runOne(mode, seed, undefined, more),
      60_000
    )
    return
  }
  for (const mode of ['signed-out', 'signed-in'] as const)
    for (let from = 0; from < RUNS; from += BATCH) {
      const to = Math.min(RUNS, from + BATCH)
      it(`${mode}: seeds ${from} to ${to - 1}`, async () => {
        for (let seed = from; seed < to; seed++) await runOne(mode, seed)
      }, 600_000)
      it(`${mode}, pages gone at once: seeds ${from} to ${to - 1}`, async () => {
        for (let seed = from; seed < to; seed++)
          await runOne(mode, seed, undefined, GONE_AT_ONCE)
      }, 600_000)
    }
})

/**
 * Orders that lost, doubled or split words before the fix each names, kept
 * as fixed cases: each one fails with that fix alone taken out. A case with
 * a `script` gives its steps in order (rare when drawn); its seed picks only
 * pages and branches.
 */
const FIXED: {
  mode: Mode
  seed: number
  fix: string
  script?: readonly string[]
}[] = [
  {
    mode: 'signed-in',
    seed: 11610,
    fix: 'a kept copy the account has is the copy a returning tab finds',
  },
  {
    mode: 'signed-out',
    seed: 1848,
    fix: 'a higher stored revision with other words keeps the slot’s words',
  },
  {
    mode: 'signed-in',
    seed: 605,
    fix: 'a slot write replaces only words it was built on',
  },
  {
    mode: 'signed-in',
    seed: 1038,
    fix: 'a stored write clears only the slot words it holds',
  },
  {
    mode: 'signed-out',
    seed: 0,
    fix: 'recovery clears only the slot version it read',
    // A stalled page puts its words in the slot; recovery reads them and
    // waits for the store; the page writes newer words to the slot; then
    // recovery stores what it read.
    script: [
      'open',
      'stalled save',
      'type',
      'debounced save',
      'debounced save',
      'debounced save',
      'debounced save',
      'recover',
      'type',
      'debounced save',
      'thaw',
    ],
  },
  {
    mode: 'signed-out',
    seed: 0,
    fix: 'a device write’s version is named when the write is sent',
    // A device write lands but its answer is late; the page types on and
    // goes to another page of the site; the next page recovers the slot.
    script: [
      'open',
      'debounced save',
      'slow answers',
      'type',
      'debounced save',
      'type',
      'navigate away',
      'recover',
    ],
  },
  {
    mode: 'signed-out',
    seed: 2163,
    fix: 'a page’s own write goes on top of a stored version its words were built on',
  },
  {
    mode: 'signed-out',
    seed: 5,
    fix: 'a page’s own write that meets a stored version built on its words shows it',
    // A tab leaves, types and stalls; recovery stores its slot; the tab
    // types on and its first write answers late.
    script: [
      'open',
      'leave',
      'type',
      'stalled save',
      'recover',
      'type',
      'debounced save',
      'open',
      'type',
    ],
  },
  {
    mode: 'signed-out',
    seed: 1697,
    fix: 'a fork clears an earlier version of its words from the slot',
  },
  {
    mode: 'signed-in',
    seed: 0,
    fix: 'a fork goes on top of an unchanged kept copy its words were built on (every fork keeps through keep)',
    // Two tabs of a sent draft; one types and forks when the account copy
    // changes elsewhere; the other has taken its words and types on.
    script: [
      'open',
      'debounced save',
      'account push',
      'account push',
      'type',
      'type',
      'open',
      'debounced save',
      'account pull',
      'type',
    ],
  },
  {
    mode: 'signed-in',
    seed: 6,
    fix: 'published elsewhere, a page that changed nothing keeps no copy',
    // A second tab opens the draft and never types; the first types, the
    // draft is sent and published.
    script: [
      'stalled save',
      'open',
      'debounced save',
      'open',
      'type',
      'storage refuses',
      'debounced save',
      'type',
      'account push',
      'recover',
      'publish',
    ],
  },
  {
    mode: 'signed-out',
    seed: 1226,
    fix: 'a closed editor does not keep again words whose copy was deleted',
  },
  {
    mode: 'signed-in',
    seed: 1,
    fix: 'reading the device for an account change keeps words typed meanwhile',
    script: [
      'open',
      'leave',
      'open',
      'type',
      'stalled save',
      'type',
      'debounced save',
      'storage refuses',
      'recover',
      'recover',
    ],
  },
  {
    mode: 'signed-in',
    seed: 5,
    fix: 'a first create answered already made does not take its words as sent',
    script: [
      'recover',
      'recover',
      'open',
      'type',
      'open',
      'account push',
      'type',
      'leave',
      'type',
      'account pull',
      'type',
    ],
  },
  {
    mode: 'signed-in',
    seed: 7,
    fix: 'publishing clears only this editor’s versions from the slot',
    script: [
      'debounced save',
      'stalled save',
      'open',
      'type',
      'open',
      'type',
      'stalled save',
      'type',
      'account push',
      'publish',
    ],
  },
  {
    mode: 'signed-in',
    seed: 2972,
    fix: 'words typed during a fork are its next version',
  },
  {
    mode: 'signed-in',
    seed: 783,
    fix: 'a stored write names the slot versions it was built on',
  },
  {
    mode: 'signed-in',
    seed: 1668,
    fix: 'memory names the version just stored',
  },
  {
    mode: 'signed-out',
    seed: 1518,
    fix: 'the version a page opens is named',
  },
  {
    mode: 'signed-out',
    seed: 1349,
    fix: 'a later slot replaces the stored record only when it names it',
  },
  {
    mode: 'signed-in',
    seed: 5700,
    fix: 'an account copy of a version these words were built on is their base, at open',
  },
  {
    mode: 'signed-in',
    seed: 7874,
    fix: 'an account copy of a version these words were built on is their base, when it comes',
  },
  {
    mode: 'signed-in',
    seed: 5128,
    fix: 'a page with nothing unstored shows a later stored version built on its words',
  },
  {
    mode: 'signed-in',
    seed: 9273,
    fix: 'an account copy older than the one the device record heard is not taken',
  },
  {
    mode: 'signed-in',
    seed: 2185,
    fix: 'an account copy of a version these words were built on is their base, when a save is refused',
  },
  {
    mode: 'signed-out',
    seed: 4569,
    fix: 'recovery keeps a slot version only while the slot holds it',
  },
  {
    mode: 'signed-in',
    seed: 1,
    fix: 'a first create answered already made goes on top of the account copy its words were built on',
    // Two tabs of a new draft send their first create at once: the second
    // tab typed on the first tab's words, and its create meets the draft
    // the first one made.
    script: [
      'open',
      'debounced save',
      'open',
      'type',
      'debounced save',
      'debounced save',
      'debounced save',
    ],
  },
  {
    mode: 'signed-in',
    seed: 2,
    fix: 'forks run one at a time: words typed while the first stores its copy are not forked again',
    // The store stalls; the account copy changes elsewhere, and the page
    // forks while its copy waits for the store; the writer types; the
    // account copy changes again.
    script: [
      'open',
      'debounced save',
      'debounced save',
      'debounced save',
      'debounced save',
      'stalled save',
      'type',
      'account pull',
      'type',
      'account pull',
      'type',
    ],
  },
  {
    mode: 'signed-in',
    seed: 835,
    fix: 'published elsewhere, words stored here and never sent are kept where the writer can edit them',
  },
  {
    mode: 'signed-in',
    seed: 2429,
    fix: 'published elsewhere, words stored here and never sent are kept where the writer can edit them',
  },
  {
    mode: 'signed-in',
    seed: 20979,
    fix: 'published elsewhere, words stored here and never sent are kept where the writer can edit them',
  },
  {
    mode: 'signed-in',
    seed: 23745,
    fix: 'published elsewhere, words stored here and never sent are kept where the writer can edit them',
  },
  {
    mode: 'signed-in',
    seed: 24221,
    fix: 'published elsewhere, words stored here and never sent are kept where the writer can edit them',
  },
  {
    mode: 'signed-in',
    seed: 0,
    fix: 'published elsewhere, the desk keeps and sends words a closed tab stored and never sent',
    // A tab sends its first words to the account, types more, the device
    // stores them, and the tab goes before its next save; the draft is
    // published on another device; the desk sends waiting drafts.
    script: [
      'open',
      'debounced save',
      'debounced save',
      'debounced save',
      'debounced save',
      'type',
      'debounced save',
      'navigate away',
      'publish',
      'account push',
    ],
  },
  {
    mode: 'signed-out',
    seed: 2350,
    fix: 'a cleared slot does not prove another page took the words: the record a closed editor’s late write made stays',
  },
  {
    mode: 'signed-out',
    seed: 24778,
    fix: 'a cleared slot does not prove another page took the words: the record a closed editor’s late write made stays',
  },
  {
    mode: 'signed-out',
    seed: 25550,
    fix: 'a cleared slot does not prove another page took the words: the record a closed editor’s late write made stays',
  },
  {
    mode: 'signed-in',
    seed: 23928,
    fix: 'a cleared slot does not prove another page took the words: the record a closed editor’s late write made stays',
  },
]

describe('orders that lost, doubled or split words before', () => {
  for (const { mode, seed, fix, script } of FIXED)
    it(
      `${mode}, seed ${seed}: ${fix}`,
      () => runOne(mode, seed, script),
      60_000
    )
})
