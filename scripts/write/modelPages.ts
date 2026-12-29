/**
 * The pages of one browser, for the models of a writer's words: each page is
 * its own editor over one shared store and emergency slot, and can be frozen,
 * held up, answered late or gone at any step.
 */
import { vi } from 'vitest'
import { documentWords } from '../../lib/drafts/documentText'
import type { DeviceStore } from '../../lib/drafts/deviceStore'
import { OWN_EMERGENCY_KEY, type DraftRecord } from '../../lib/drafts/record'
import type {
  AccountPort,
  DraftSession,
  DraftStatus,
  Timers,
} from '../../lib/drafts/session'
import type { FakeAccount } from './helpers'

/** Lets IndexedDB (which runs on real macrotasks) finish its work. */
export async function settle() {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r))
}
export async function tick(ms: number) {
  await settle()
  await vi.advanceTimersByTimeAsync(ms)
  await settle()
}

/** A small seeded generator (mulberry32). */
export function generator(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export const wordsOf = (content: DraftRecord['doc'] | null | undefined) =>
  documentWords(content)

/** What the leave check (draftSafety) reads as safe. */
export function claimsSafe(status: DraftStatus): boolean {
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

/** One page of the browser. Frozen: in the back-forward cache, so nothing
 * of it runs. Stalled: its store does not answer (another page holds it).
 * Slow: its store does the work but answers late, so a page that goes away
 * meanwhile leaves the work done and never hears of it. */
export type Page = {
  name: string
  /** A page of an earlier version: it knows the slot's first place only. */
  old: boolean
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

export function newPage(name: string, load = 0): Page {
  return {
    name,
    old: false,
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

export function wake(page: Page) {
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
export function pageStore(
  base: DeviceStore,
  page: Page,
  noPlace: () => void
): DeviceStore {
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
        return base.write(record, expected).then((result) => {
          if (!result.ok && result.reason === 'failed') noPlace()
          return result
        })
      }),
    update: (id, change) => run(() => base.update(id, change)),
    remove: (id, when) =>
      run(() => {
        note(`remove ${id.slice(-4)}`)
        return base.remove(id, when)
      }),
    keep: (copy, from, how) =>
      run(() => {
        note(
          `keep ${copy.localId.slice(-4)} "${copy.title}" (${wordsOf(copy.doc)})`
        )
        return base.keep(copy, from, how).then((kept) => {
          if (!kept && (how?.wanted?.() ?? true)) noPlace()
          return kept
        })
      }),
  }
}

/** A page's timers: nothing fires while it is frozen (it fires on thaw). */
export function pageTimers(page: Page): Timers {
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
export function pageAccount(account: FakeAccount, page: Page): AccountPort {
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

/** The slot as a page of an earlier version knows it: its first place. */
export class FirstPlaceOnly implements Storage {
  constructor(private readonly all: Storage) {}
  private keys() {
    return Array.from(
      { length: this.all.length },
      (_, i) => this.all.key(i)!
    ).filter((key) => !key.startsWith(OWN_EMERGENCY_KEY))
  }
  get length() {
    return this.keys().length
  }
  clear() {
    for (const key of this.keys()) this.all.removeItem(key)
  }
  key(index: number) {
    return this.keys()[index] ?? null
  }
  getItem(key: string) {
    return key.startsWith(OWN_EMERGENCY_KEY) ? null : this.all.getItem(key)
  }
  setItem(key: string, value: string) {
    if (key.startsWith(OWN_EMERGENCY_KEY)) throw new Error('Not known here')
    this.all.setItem(key, value)
  }
  removeItem(key: string) {
    if (!key.startsWith(OWN_EMERGENCY_KEY)) this.all.removeItem(key)
  }
}
