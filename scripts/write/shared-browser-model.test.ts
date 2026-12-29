/**
 * One browser that several people use, checked against a model of whose each
 * word is, over seeded random orders of what can happen: drafts are written
 * signed out, two writers sign in and out and change those drafts, two editor
 * pages stand on one store and one emergency slot, and a page can be frozen,
 * held up, answered late, hear of a sign-in late or be gone at any step.
 *
 * The model is the writer of every word, and every distinct draft that
 * somebody typed and has not typed over or deleted. After every step:
 *  (1) a draft written signed out holds no word of a signed-in writer;
 *  (2) nobody can open a word of another writer: not in a record, in a place
 *      of the emergency slot, or in a page that shows its draft;
 *  (3) an account has been sent no word before its writer pressed Add or
 *      Publish on the draft with it, but for the drafts begun signed in;
 *  (4) each set of words is kept for whoever wrote it, unless an open page
 *      has it and keeps the writer there, and no page says that its words
 *      are safe when they are not;
 *  (5) each writer is told at the sign-out of every draft of theirs that
 *      their account lacks, and of no one else's.
 * At the end, with every page settled, left and loaded again, and both
 * writers signed in once more without a press: all of these hold for every
 * set, and each desk lists each draft once.
 *
 * A failure prints its seed and steps. MODEL_SEED=<n> replays one seed (with
 * MODEL_SERIES), MODEL_TRACE=1 prints what each step left, MODEL_RUNS=<n>
 * sets how many run per series.
 */
import { afterEach, beforeEach, describe, it, vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { addChosen } from '../../lib/drafts/addChosen'
import { deskDrafts } from '../../lib/drafts/desk'
import {
  MAX_OWN_PLACES,
  emergencyCopies,
  openDeviceStore,
  recoverEmergency,
  type DeviceStore,
} from '../../lib/drafts/deviceStore'
import {
  clearSyncedRecords,
  deviceRecords,
  removeDeleted,
  unsyncedRecordsOf,
} from '../../lib/drafts/maintenance'
import {
  draftIdOf,
  newLocalId,
  type DraftRecord,
} from '../../lib/drafts/record'
import {
  DEVICE_SLOW_MS,
  DraftSession,
  sendWaitingDrafts,
} from '../../lib/drafts/session'
import { FakeAccount, MemoryStorage, doc } from './helpers'
import {
  FirstPlaceOnly,
  claimsSafe,
  generator,
  newPage,
  pageAccount,
  pageStore,
  pageTimers,
  settle,
  tick,
  wake,
  wordsOf,
  type Page,
} from './modelPages'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
})
afterEach(() => {
  vi.useRealTimers()
})

type Person = 'uA' | 'uB'
/** null: nobody is signed in. */
type Who = Person | null
const PEOPLE = ['uA', 'uB'] as const
const EVERYBODY = [null, ...PEOPLE] as const
const ownerOf = (record: DraftRecord) => record.ownerId as Who
const called = (who: Who) =>
  who === null ? 'nobody signed in' : who === 'uA' ? 'Ada' : 'Ben'

const SERIES = ['with IndexedDB', 'without IndexedDB'] as const
type Series = (typeof SERIES)[number]

type Written = Pick<DraftRecord, 'title' | 'doc'>
const COPY_SUFFIX = ' (this device)'
/** A draft's title and words, as one line. A kept copy says the same. */
const says = ({ title, doc: words }: Written) =>
  `${title.replaceAll(COPY_SUFFIX, '').trim()}: ${wordsOf(words)}`
// The model's own rules, never the ones it checks.
/** The draft goes to no account before a press. */
const waits = (record: DraftRecord) =>
  record.ownerId === null ||
  record.askedToAdd === true ||
  isPrivate(record.localId)
const isPrivate = (localId: string) => localId.startsWith('p-')
const mayOpen = (record: DraftRecord, reader: Who) =>
  record.ownerId === null || record.ownerId === reader
const wordsIn = (text: string) => text.match(/\bw\d+\b/g) ?? []

class ModelFailure extends Error {}

class Browser {
  readonly rng: () => number
  readonly idb: IDBFactory | null
  readonly storage = new MemoryStorage()
  readonly accounts = {
    uA: new FakeAccount('uA'),
    uB: new FakeAccount('uB', 501),
  }
  readonly a = newPage('A')
  readonly b = newPage('B')
  /** A page that only loads (the desk in a third tab): it recovers. */
  readonly c = newPage('C')
  store!: DeviceStore
  who: Who = null
  /** Pages that have not heard of the last sign-in or sign-out. */
  readonly late = new Set<Page>()

  /** The model: who wrote each word, and in whose draft each set of them is
   * to be (a draft written signed out that a writer adds is either's, until
   * the press is stored). */
  readonly writer = new Map<string, Who>()
  readonly kept = new Map<string, readonly Who[]>()
  /** The words each writer gave to their account, and the drafts they are
   * in (every later word of those goes there too). */
  readonly given = { uA: new Set<string>(), uB: new Set<string>() }
  readonly asked = { uA: new Set<string>(), uB: new Set<string>() }
  private readonly read = { uA: 0, uB: 0 }
  /** Every address an editor ever had. */
  readonly addresses = new Set<string>()

  readonly steps: string[] = []
  private token = 0
  private drafts = 0
  private readonly names = new Map<string, string>()

  constructor(
    readonly seed: number,
    readonly series: Series
  ) {
    this.rng = generator(seed * 2 + 7)
    this.idb = series === 'with IndexedDB' ? new IDBFactory() : null
  }

  async start() {
    this.store = await this.openStore()
  }
  openStore() {
    return openDeviceStore({ indexedDB: this.idb, storage: this.storage })
  }

  get editors() {
    return [this.a, this.b]
  }
  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.rng() * items.length)]!
  }
  chance(of: number) {
    return this.rng() < of
  }
  name(localId: string): string {
    const id = draftIdOf(localId)
    if (!this.names.has(id)) this.names.set(id, `d${this.names.size + 1}`)
    return `${isPrivate(localId) ? 'private ' : ''}${this.names.get(id)!}`
  }

  fail(problem: string): never {
    throw new ModelFailure(
      [
        problem,
        `MODEL_SERIES='${this.series}' MODEL_SEED=${this.seed}`,
        ...this.steps.map((step, i) => `  ${i + 1}. ${step}`),
      ].join('\n')
    )
  }

  async everyCopy(): Promise<DraftRecord[]> {
    return [...(await this.store.list()), ...emergencyCopies(this.storage)]
  }
  listed(): Promise<DraftRecord[]> {
    return deviceRecords(this.store, this.storage)
  }

  openIds(): Set<string> {
    const ids = new Set<string>()
    for (const page of [this.a, this.b, this.c])
      if (!page.dead) for (const id of page.holds.keys()) ids.add(id)
    return ids
  }

  async open(page: Page, localId: string, fresh = false) {
    Object.assign(
      page,
      newPage(page.name, page.dead ? page.load + 1 : page.load)
    )
    this.late.delete(page)
    page.store = pageStore(await this.openStore(), page, () => {})
    page.session = await DraftSession.open(
      {
        store: page.store,
        storage: this.storage,
        userId: this.who,
        account: this.who ? pageAccount(this.accounts[this.who], page) : null,
        timers: pageTimers(page),
        deviceDelayMs: 500,
        hold: (id) => {
          page.holds.set(id, (page.holds.get(id) ?? 0) + 1)
          let released = false
          return () => {
            if (released) return
            released = true
            const left = (page.holds.get(id) ?? 1) - 1
            if (left > 0) page.holds.set(id, left)
            else page.holds.delete(id)
          }
        },
      },
      { kind: 'local', localId, fresh }
    )
    // A draft begun signed in goes to its writer's account on its own.
    const { record } = page.session
    if (this.who && record.rev === 0 && record.ownerId === this.who)
      this.asked[this.who].add(record.localId)
    this.addresses.add(localId)
    await tick(0)
  }

  /** The person at the page changes its draft. The page's own account says
   * whose the word is: it may not have heard of a sign-out yet. */
  type(page: Page): string {
    const session = page.session!
    const { record } = session
    const by = ownerOf(record) ?? this.knows(page)
    const word = `w${++this.token}`
    this.writer.set(word, by)
    const before = says(record)
    const title = record.title || `Draft ${++this.drafts}`
    const words = wordsOf(record.doc)
    const how = this.rng()
    session.change(
      how < 0.15
        ? { title: `${title} ${word}` }
        : how < 0.3
          ? { title, doc: doc(word) }
          : { title, doc: doc(...(words ? [words, word] : [word])) }
    )
    if (session.record.ownerId !== by)
      this.fail(`${word} is of ${called(by)}, and its draft is not`)
    if (this.kept.get(before)?.includes(by)) this.kept.delete(before)
    this.kept.set(says(session.record), [by])
    this.textsOf(page).add(says(session.record))
    // Their account has the draft, or was asked to take it: this goes too.
    if (by && (this.asked[by].has(session.localId) || !waits(session.record)))
      for (const each of wordsIn(says(session.record))) this.given[by].add(each)
    this.addresses.add(session.localId)
    page.leftSafe = null
    return `${called(by)} types ${word}`
  }

  /** What each page load was last told of who is signed in, and every set
   * of words it was given. */
  private readonly told = new Map<string, Who>()
  private readonly shown = new Map<string, Set<string>>()
  knows(page: Page): Who {
    return this.told.get(`${page.name}${page.load}`) ?? null
  }
  textsOf(page: Page): Set<string> {
    const at = `${page.name}${page.load}`
    if (!this.shown.has(at)) this.shown.set(at, new Set())
    return this.shown.get(at)!
  }
  tell(page: Page) {
    this.told.set(`${page.name}${page.load}`, this.who)
    this.late.delete(page)
  }

  hear(page: Page) {
    const { session } = page
    const knew = this.knows(page)
    this.tell(page)
    if (!session || knew === this.who) return
    if (!this.who) void session.flushDevice()
    session.setAccount(
      this.who,
      this.who ? pageAccount(this.accounts[this.who], page) : null
    )
  }

  /** A sign-in or sign-out reaches some pages at once, some later. */
  async becomes(who: Who) {
    this.who = who
    for (const page of this.editors) {
      if (!page.session || page.dead) continue
      if (page.frozen || this.chance(0.3)) this.late.add(page)
      else this.hear(page)
    }
    await tick(0)
  }

  /** Their account may have these words from now on, and what they type in
   * this draft later. What was written signed out is theirs with them. */
  gives(person: Person, localId: string, written: Written) {
    this.asked[person].add(draftIdOf(localId))
    const text = says(written)
    for (const word of wordsIn(text)) this.given[person].add(word)
    const whose = this.kept.get(text)
    if (whose?.includes(null)) this.kept.set(text, [person, ...whose])
  }

  /** What the desk does on its own as a writer comes to it. */
  async desk() {
    if (!this.who) return
    const { who } = this
    void sendWaitingDrafts({
      store: this.store,
      userId: who,
      account: this.accounts[who],
      readRow: (id) => this.accounts[who].readRow(id),
      open: this.openIds(),
      storage: this.storage,
    }).catch(() => {})
    await tick(2_500)
  }

  thaw(page: Page) {
    page.frozen = false
    page.stalled = false
    page.slow = false
    const { later } = page
    page.later = []
    for (const run of later) run()
    wake(page)
    if (this.late.has(page) && this.chance(0.7)) this.hear(page)
  }

  evict(page: Page) {
    page.dead = true
    page.frozen = false
    page.later = []
    page.waiters = []
    page.session = null
    page.closing = false
    page.holds.clear()
    this.late.delete(page)
  }

  /** The account's copy reaches the open editors of its writer. */
  async deliverRows() {
    for (const page of this.editors) {
      const { session } = page
      const who = this.knows(page)
      if (!session?.serverId || !who || page.dead || page.frozen) continue
      if (session.record.ownerId !== who) continue
      const row = this.accounts[who].row(session.serverId)
      const key = `${session.serverId}:${row?.updatedAt ?? '-'}`
      if (key === page.rowKey) continue
      page.rowKey = key
      void session.applyAccountRow(row).catch(() => {})
      await settle()
    }
  }

  /** Whether the slot can take no more: the page says so then. */
  noPlace(page: Page): boolean {
    if (this.storage.refuse) return true
    const held = emergencyCopies(this.storage)
    const { localId } = page.session!
    return (
      held.length >= MAX_OWN_PLACES && !held.some((r) => r.localId === localId)
    )
  }

  async trace(label: string) {
    if (!process.env.MODEL_TRACE) return
    const line = (r: DraftRecord) =>
      `${this.name(r.localId)} of ${called(ownerOf(r))} rev ${r.rev} (${says(r)})${r.askedToAdd ? ' asked' : ''} server ${r.serverId} synced ${r.syncedRev}`
    const lines = [`-- ${label} [${called(this.who)}]`]
    for (const r of await this.store.list()) lines.push(`   record ${line(r)}`)
    for (const r of emergencyCopies(this.storage))
      lines.push(`   slot ${line(r)}`)
    for (const who of PEOPLE)
      for (const row of this.accounts[who].rows.values())
        lines.push(
          `   row ${row.id} of ${called(who)} (${says({ title: row.title, doc: row.content })})`
        )
    for (const page of this.editors)
      if (page.session)
        lines.push(
          `   page ${page.name} knows ${called(this.knows(page))} ${line(page.session.record)} ${JSON.stringify(page.session.status)} guard ${page.session.needsLeaveGuard}`
        )
    lines.push(
      `   model: ${[...this.kept].map(([text, whose]) => `${text} [${whose.map(called).join(' or ')}]`).join(' | ')}`
    )
    console.log(lines.join('\n'))
  }

  /** The words of `text` that `reader` must not see. */
  private notFor(reader: Who, text: string) {
    return wordsIn(text).filter((word) => {
      const by = this.writer.get(word) ?? null
      return by !== null && by !== reader
    })
  }

  async check(atRest: boolean) {
    const copies = await this.everyCopy()
    // (1), (2)
    for (const record of copies) {
      const text = `${says(record)} ${wordsOf(record.original)} ${record.shareLine?.text ?? ''}`
      for (const reader of EVERYBODY) {
        if (!mayOpen(record, reader)) continue
        const others = this.notFor(reader, text)
        if (others.length)
          this.fail(
            `${called(reader)} can open ${this.name(record.localId)} with ${others} of ${called(this.writer.get(others[0]!)!)}`
          )
      }
    }
    // A page of an earlier version reads the first place, whatever its id.
    for (const held of emergencyCopies(new FirstPlaceOnly(this.storage)))
      if (isPrivate(held.localId))
        this.fail(`${this.name(held.localId)} is in the first place`)
    for (const page of this.editors) {
      const { session } = page
      if (!session || page.dead || session.foreign) continue
      const shown = `${says(session.record)} ${wordsOf(session.editorDoc)}`
      const others = this.notFor(this.knows(page), shown)
      if (others.length)
        this.fail(
          `page ${page.name} shows ${others} to ${called(this.knows(page))}`
        )
    }
    // (3)
    for (const who of PEOPLE) {
      const { calls } = this.accounts[who]
      for (; this.read[who] < calls.length; this.read[who]++) {
        const sent = calls[this.read[who]]!
        const text = says({ title: sent.title, doc: sent.content })
        const early = wordsIn(text).filter((w) => !this.given[who].has(w))
        if (early.length)
          this.fail(
            `the account of ${called(who)} is sent ${early} before a press (${text})`
          )
      }
    }
    // (3), before it is sent: what goes without a press.
    for (const record of copies) {
      const who = ownerOf(record)
      if (who === null || waits(record)) continue
      const early = wordsIn(says(record)).filter((w) => !this.given[who].has(w))
      if (early.length)
        this.fail(
          `${this.name(record.localId)} would go to ${called(who)}'s account with ${early} before a press`
        )
    }
    // (4)
    const has = (text: string, whose: readonly Who[]) =>
      whose.some(
        (who) =>
          copies.some((r) => r.ownerId === who && says(r) === text) ||
          (who !== null &&
            [...this.accounts[who].rows.values()].some(
              (row) => says({ title: row.title, doc: row.content }) === text
            ))
      )
    for (const page of this.editors) {
      const { session } = page
      if (!session || page.dead || page.frozen) continue
      const text = says(session.record)
      const whose = this.kept.get(text)
      if (!whose || has(text, whose)) continue
      if (claimsSafe(session.status) && !session.needsLeaveGuard)
        this.fail(
          `page ${page.name} says ${session.status.kind}, and its words are nowhere: ${text}`
        )
    }
    for (const [text, whose] of this.kept) {
      if (has(text, whose)) continue
      const keepsThem = this.editors.some(
        (page) =>
          page.session &&
          !page.dead &&
          this.textsOf(page).has(text) &&
          (page.session.needsLeaveGuard || !claimsSafe(page.session.status))
      )
      if (!atRest && keepsThem) continue
      this.fail(`the words of ${called(whose[0]!)} are lost: ${text}`)
    }
    if (!atRest) return
    if (this.idb && emergencyCopies(this.storage).length)
      this.fail('the emergency slot is not empty at rest')
    // Words another tab typed on a draft that was added meanwhile are a
    // draft beside it: the same words twice are not.
    const records = await this.listed()
    for (const reader of EVERYBODY) {
      const rows = deskDrafts([], records, reader).map((row) => {
        const record = records.find((r) => r.localId === row.localId)!
        return `${draftIdOf(record.localId)} ${says(record)}`
      })
      if (new Set(rows).size !== rows.length)
        this.fail(`the desk of ${called(reader)} lists a draft twice`)
    }
  }

  /** (5): what the page that signs out says of `who`'s drafts. */
  async signOut() {
    const who = this.who!
    const named = await unsyncedRecordsOf(this.store, who, this.storage)
    for (const record of await this.everyCopy()) {
      const text = says(record)
      if (record.ownerId !== who || !this.kept.get(text)?.includes(who))
        continue
      const inAccount = [...this.accounts[who].rows.values()].some(
        (row) => says({ title: row.title, doc: row.content }) === text
      )
      if (inAccount) continue
      if (
        !named.some((r) => draftIdOf(r.localId) === draftIdOf(record.localId))
      )
        this.fail(`${called(who)} signs out and is not told of ${text}`)
    }
    if (named.some((r) => r.ownerId !== who))
      this.fail(`${called(who)} signs out and is told of another's draft`)
    await clearSyncedRecords(this.store, this.storage)
    await this.becomes(null)
  }

  /** Every page settles: frozen ones come back or are dropped, stores and
   * accounts answer, the editors are left and closed, a last page loads, and
   * each writer signs in once more and only looks. */
  async rest() {
    this.storage.refuse = false
    for (const who of PEOPLE) {
      this.accounts[who].mode = 'ok'
      this.accounts[who].release()
    }
    for (const page of [this.a, this.b, this.c]) {
      if (page.dead) continue
      if (page.frozen && page !== this.c && this.chance(0.5)) {
        this.steps.push(`(rest) ${page.name} is dropped from the cache`)
        this.evict(page)
      } else if (page.frozen || page.stalled || page.slow) {
        this.steps.push(`(rest) ${page.name} comes back`)
        this.thaw(page)
      }
      if (this.late.has(page)) this.hear(page)
    }
    for (let i = 0; i < 4; i++) {
      await this.deliverRows()
      await tick(31_000)
    }
    for (const page of this.editors) {
      const { session } = page
      if (!session || page.dead) continue
      // With no place for them the page says so, and the writer who leaves
      // all the same leaves those words.
      if (!session.pageHidden() && this.noPlace(page))
        this.kept.delete(says(session.record))
      void session.close().then(() => {
        if (page.session === session) page.session = null
      })
    }
    await tick(31_000)
    this.store = await this.openStore()
    await settle()
    await this.trace('left')
    for (const who of PEOPLE) {
      await this.becomes(who)
      await this.desk()
      await tick(31_000)
      await this.check(false)
      await this.signOut()
    }
    await this.trace('at rest')
    await this.check(true)
  }
}

type Step = {
  name: string
  weight: number
  /** Runs the step and says what happened, or null when it cannot run. */
  run: (w: Browser) => Promise<string | null>
}

const live = (page: Page) => !page.dead && !page.frozen
const inUse = (page: Page) =>
  page.session !== null && live(page) && !page.closing
const editable = (page: Page) =>
  inUse(page) &&
  !page.session!.foreign &&
  !['loading', 'locked', 'gone'].includes(page.session!.status.kind)

/** A step that one page of those that can take it takes. */
const onPage = (
  name: string,
  weight: number,
  can: (page: Page, w: Browser) => boolean,
  run: (page: Page, w: Browser) => Promise<string>
): Step => ({
  name,
  weight,
  run: async (w) => {
    const pages = w.editors.filter((page) => can(page, w))
    return pages.length ? run(w.pick(pages), w) : null
  },
})

const STEPS: Step[] = [
  onPage(
    'open',
    8,
    (page) => !page.session && !page.closing && !page.frozen,
    async (page, w) => {
      const records = await w.listed()
      const listed = deskDrafts([], records, w.who).map((d) => d.localId!)
      let localId: string
      let what: string
      if (listed.length && w.chance(0.7)) {
        localId = w.pick(listed)
        what = `${w.name(localId)} from the desk`
      } else if (w.addresses.size && w.chance(0.4)) {
        // An address of this browser's history, whoever wrote there.
        localId = w.pick([...w.addresses])
        what = `the address of ${w.name(localId)}`
      } else {
        localId = newLocalId()
        what = `a new draft ${w.name(localId)}`
      }
      await w.open(page, localId, what.startsWith('a new'))
      w.tell(page)
      return `${page.name} opens ${what} [${called(w.who)}]`
    }
  ),
  onPage('type', 14, editable, async (page, w) => {
    const said = w.type(page)
    await tick(0)
    return `${page.name}: ${said} (${w.name(page.session!.localId)})`
  }),
  {
    name: 'time',
    weight: 5,
    run: async (w) => {
      const ms = w.pick([50, 600, 600, 3_000])
      await tick(ms)
      return `${ms} ms pass`
    },
  },
  {
    name: 'sign in or out',
    weight: 9,
    run: async (w) => {
      if (w.who) {
        const who = w.who
        await w.signOut()
        return `${called(who)} signs out${[...w.late].map((p) => `, ${p.name} has not heard`)}`
      }
      const who = w.chance(0.7) ? 'uA' : 'uB'
      await w.becomes(who)
      return `${called(who)} signs in${[...w.late].map((p) => `, ${p.name} has not heard`)}`
    },
  },
  onPage(
    'hears of it',
    4,
    (page, w) => w.late.has(page) && live(page),
    async (page, w) => {
      w.hear(page)
      await tick(0)
      return `${page.name} hears that ${called(w.who)}`
    }
  ),
  {
    name: 'the desk',
    weight: 3,
    run: async (w) => {
      if (!w.who) return null
      await w.desk()
      return `${called(w.who)} comes to the desk`
    },
  },
  onPage(
    'add in the editor',
    4,
    (page, w) =>
      editable(page) &&
      w.who !== null &&
      w.knows(page) === w.who &&
      page.session!.record.rev > 0 &&
      waits(page.session!.record),
    async (page, w) => {
      const session = page.session!
      const who = w.who!
      w.gives(who, session.localId, session.record)
      void session.addToAccount({ forAccount: who })
      await tick(0)
      return `${page.name}: ${called(who)} adds ${w.name(session.localId)}`
    }
  ),
  {
    name: 'add from the desk',
    weight: 3,
    run: async (w) => {
      const { who } = w
      if (!who) return null
      const waiting = (await w.listed()).filter(
        (r) => mayOpen(r, who) && waits(r) && r.rev > 0
      )
      if (!waiting.length) return null
      const record = w.pick(waiting)
      const options = {
        store: w.store,
        userId: who,
        account: w.accounts[who],
        storage: w.storage,
      }
      w.gives(who, record.localId, record)
      if (record.ownerId === null)
        void addChosen(options, [record]).catch(() => {})
      else
        void (async () => {
          const session = await DraftSession.open(options, {
            kind: 'local',
            localId: record.localId,
          })
          await session.addToAccount({ forAccount: who })
          await session.settled()
          await session.close()
        })()
      await tick(1_000)
      return `${called(who)} adds ${w.name(record.localId)} from the desk`
    },
  },
  {
    name: 'delete',
    weight: 1,
    run: async (w) => {
      const { who } = w
      const open = [...w.openIds()].map(draftIdOf)
      const shown = w.editors.flatMap((p) =>
        p.session ? [says(p.session.record)] : []
      )
      const rows = deskDrafts([], await w.listed(), who).filter(
        (row) => !open.includes(draftIdOf(row.localId!)) && !row.serverId
      )
      if (!rows.length || w.storage.refuse) return null
      const row = w.pick(rows)
      const before = await w.everyCopy()
      if (
        before.some((r) => r.localId === row.localId && shown.includes(says(r)))
      )
        return null
      await removeDeleted(w.store, w.storage, row)
      const after = await w.everyCopy()
      for (const r of before) {
        if (after.some((o) => o.ownerId === r.ownerId && says(o) === says(r)))
          continue
        if (!mayOpen(r, who))
          w.fail(`${called(who)} deletes ${w.name(r.localId)} of another`)
        w.kept.delete(says(r))
      }
      return `${called(who)} deletes ${w.name(row.localId!)}`
    },
  },
  onPage(
    'store stops',
    3,
    (page) => live(page) && !page.stalled,
    async (page) => {
      page.stalled = true
      await tick(DEVICE_SLOW_MS + 100)
      return `${page.name}'s store stops answering (2.1 s pass)`
    }
  ),
  onPage(
    'store answers late',
    2,
    (page) => inUse(page) && !page.stalled && !page.slow,
    async (page) => {
      page.slow = true
      await tick(0)
      return `${page.name}'s store saves but answers late`
    }
  ),
  onPage('leave', 2, inUse, async (page) => {
    page.leftSafe = page.session!.pageHidden()
    await tick(0)
    return `${page.name} is left (${page.leftSafe ? 'safe' : 'not safe'})`
  }),
  onPage(
    'freeze',
    2,
    (page) => inUse(page) && page.leftSafe === true,
    async (page) => {
      page.frozen = true
      return `${page.name} is frozen`
    }
  ),
  {
    name: 'thaw',
    weight: 4,
    run: async (w) => {
      const pages = [w.a, w.b, w.c].filter(
        (p) => !p.dead && (p.frozen || p.stalled || p.slow)
      )
      if (!pages.length) return null
      const page = w.pick(pages)
      w.thaw(page)
      await tick(0)
      return `${page.name} comes back`
    },
  },
  onPage('go away', 2, inUse, async (page, w) => {
    // Not safe to leave: the leave guard keeps the writer here.
    if (!page.session!.pageHidden()) {
      page.leftSafe = false
      await tick(0)
      return `${page.name} is left (not safe), the writer stays`
    }
    w.evict(page)
    await tick(0)
    return `${page.name} is gone`
  }),
  onPage(
    'close',
    2,
    (page, w) => inUse(page) && !w.noPlace(page),
    async (page) => {
      const session = page.session!
      page.closing = true
      void session.close().then(() => {
        if (page.session !== session) return
        page.session = null
        page.closing = false
      })
      await tick(0)
      return `${page.name} closes the editor`
    }
  ),
  {
    name: 'a third page loads',
    weight: 2,
    run: async (w) => {
      if (w.c.pending) return null
      Object.assign(w.c, newPage('C', w.c.load + 1))
      w.c.stalled = w.idb !== null && w.chance(0.5)
      if (!w.idb) {
        await w.openStore()
        return 'C loads'
      }
      let done = false
      w.c.pending = recoverEmergency(
        pageStore(w.store, w.c, () => {}),
        w.storage
      )
        .catch(() => {})
        .finally(() => {
          done = true
        })
      await tick(0)
      if (done) w.c.pending = null
      return `C loads${w.c.stalled ? '; its store does not answer' : ''}`
    },
  },
  {
    name: 'the slot refuses',
    weight: 1,
    run: async (w) => {
      if (!w.idb) return null
      w.storage.refuse = !w.storage.refuse
      return `the emergency slot ${w.storage.refuse ? 'refuses' : 'takes'} writes`
    },
  },
  {
    name: 'an account answers or not',
    weight: 2,
    run: async (w) => {
      const who = w.pick(PEOPLE)
      const account = w.accounts[who]
      const was = account.mode
      account.mode =
        was === 'ok' ? w.pick(['offline', 'refuse', 'drop'] as const) : 'ok'
      if (was === 'offline') account.release()
      await tick(0)
      return `the account of ${called(who)}: ${account.mode}`
    },
  },
]

/** Each run starts from the same clock, after the previous run's work has
 * drained, so a seed replays the same alone and in a batch. */
const START = new Date('2026-01-01T00:00:00Z')

async function runOne(seed: number, series: Series) {
  vi.clearAllTimers()
  for (let i = 0; i < 10; i++) await settle()
  vi.setSystemTime(START)
  const w = new Browser(seed, series)
  await w.start()
  const total = STEPS.reduce((sum, s) => sum + s.weight, 0)
  // Most orders begin with a draft written signed out and a writer who signs
  // in: drawn alone, that is too rare.
  const first = w.chance(0.8)
    ? ['open', 'type', 'time', ...(w.chance(0.5) ? ['close'] : [])].concat(
        w.chance(0.8) ? ['sign in or out', 'open', 'type'] : []
      )
    : []
  const drawn = 4 + Math.floor(w.rng() * 14)
  try {
    for (let n = 0; n < first.length + drawn; n++) {
      let said: string | null = null
      if (n < first.length) {
        said = await STEPS.find((s) => s.name === first[n])!.run(w)
        if (said === null) continue
      }
      for (let tries = 0; tries < 20 && said === null; tries++) {
        let roll = w.rng() * total
        said = await STEPS.find((s) => (roll -= s.weight) < 0)!.run(w)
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

const RUNS = Number(process.env.MODEL_RUNS ?? 1_000)
const BATCH = 250

describe('one browser, several writers, against a model of whose each word is', () => {
  if (process.env.MODEL_SEED) {
    const seed = Number(process.env.MODEL_SEED)
    const series = (process.env.MODEL_SERIES ?? SERIES[0]) as Series
    it(`${series}, seed ${seed}`, () => runOne(seed, series), 60_000)
    return
  }
  for (const series of SERIES)
    for (let from = 0; from < RUNS; from += BATCH) {
      const to = Math.min(RUNS, from + BATCH)
      it(`${series}: seeds ${from} to ${to - 1}`, async () => {
        for (let seed = from; seed < to; seed++) await runOne(seed, series)
      }, 600_000)
    }
})
