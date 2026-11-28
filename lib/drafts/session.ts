/**
 * One open draft and the three places its words live: memory (the editor),
 * this device (the device store) and the account. A writer's words are
 * never lost:
 *
 * - a change reaches the device within `deviceDelayMs`, and at once on
 *   hide, Close, Publish and sign-out;
 * - the account is asked only for what the device has stored (or, when the
 *   device refuses every write, for what memory holds);
 * - a save that times out stays pending, and the next save waits for it,
 *   so a retry never creates a second article or lands out of order;
 * - a change made somewhere else is never overwritten: this editor's text
 *   becomes a draft of its own ("Keep both");
 * - a stored document that the editor would cut short is opened read-only
 *   until the writer chooses, and its original stays on the device.
 *
 * No React here; `hooks/write/useDraft` binds it to the editor.
 */
import type { JSONContent } from '@tiptap/core'
import {
  DocumentTooLarge,
  READING_DERIVED_ATTRS,
  deploymentSources,
  sanitizeReadingDoc,
  type ReadingSources,
} from '@/lib/tiptap/sanitizeReadingDoc'
import { clearEmergency, writeEmergency, type DeviceStore } from './deviceStore'
import { documentSignature } from './documentText'
import { LEGACY_BASE, backupHoldsUnsavedWords } from './legacyBackup'
import { checkLimits, type LimitName } from './limits'
import {
  EMPTY_DOC,
  accountTitle,
  editorTitle,
  fingerprint,
  hasUnsyncedWords,
  localIdForServer,
  newLocalId,
  type DraftRecord,
  type KeptFields,
} from './record'

// ---------------------------------------------------------------------------
// The account, as the session needs it

export type SaveRequest = {
  localId: string
  /** null: create a draft. */
  id: string | null
  /** The account's `updatedAt` this text started from, when known. */
  baseUpdatedAt: number | null
  title: string
  content: JSONContent
  /** Sent back exactly as the account had them. */
  kept: KeptFields | undefined
}

export type SaveResult = { id: string; updatedAt: number | null }

export type AccountPort = {
  save(request: SaveRequest): Promise<SaveResult>
  /** The id of a draft whose title and body have this fingerprint, if the
   * account has one: a create whose answer never arrived. */
  findCreated?(fingerprint: string): Promise<string | null>
  /** The account's copy now (null: not this writer's draft). Read before
   * each update, so a change made elsewhere since this editor last heard
   * is never written over. Throws when it cannot be read. */
  readRow?(serverId: string): Promise<AccountRow | null>
}

/** The account refused: the draft changed since this text's base. */
export class DraftChangedError extends Error {
  constructor() {
    super('The draft changed somewhere else')
  }
}
/** The account has no such draft for this writer. */
export class DraftGoneError extends Error {
  constructor() {
    super('The draft is not in this account')
  }
}
/** The article is published and cannot be saved as a draft. */
export class DraftLockedError extends Error {
  constructor() {
    super('The article is published')
  }
}

/** The account's copy of a draft, as a subscription delivers it. */
export type AccountRow = {
  id: string
  authorId: string
  title: string
  content: JSONContent | null
  updatedAt: number
  published: boolean
  kept: KeptFields
}

// ---------------------------------------------------------------------------
// Status

export type DraftStatus =
  | { kind: 'loading' }
  | { kind: 'new' }
  | { kind: 'saving' }
  | { kind: 'saved' }
  /** On this device only, by design: signed out, or not yet added. */
  | { kind: 'device' }
  /** On this device; the account does not have it yet. */
  | {
      kind: 'device-only'
      reason: 'offline' | 'failed' | 'too-large' | 'held'
      limit?: LimitName
    }
  /** Neither this device nor the account holds the latest words. */
  | { kind: 'not-saved' }
  /** Published: not edited here. */
  | { kind: 'locked' }
  /** Not on this device and not in this account. */
  | { kind: 'gone' }

export const STATUS_WORDS = {
  loading: '',
  new: 'New draft',
  saving: 'Saving…',
  saved: 'Saved',
  device: 'Saved on this device',
  'device-only': 'Saved on this device. Not yet saved to your account.',
  'not-saved': 'Not saved. Keep this page open and try again.',
  locked: 'Published',
  gone: '',
} as const satisfies Record<DraftStatus['kind'], string>

export function statusWords(status: DraftStatus): string {
  return STATUS_WORDS[status.kind]
}

/** The kinds a screen reader hears when they change (never each save). */
export function announcedKind(
  status: DraftStatus
): 'saved' | 'device' | 'device-only' | 'not-saved' | null {
  switch (status.kind) {
    case 'saved':
    case 'device':
    case 'device-only':
    case 'not-saved':
      return status.kind
    default:
      return null
  }
}

export type DraftNotice =
  | { kind: 'kept-both'; title: string }
  | { kind: 'held' }
  | { kind: 'account-gone' }

// ---------------------------------------------------------------------------

export type Timers = {
  setTimeout: (run: () => void, ms: number) => unknown
  clearTimeout: (handle: unknown) => void
}

const realTimers: Timers = {
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) =>
    clearTimeout(handle as ReturnType<typeof setTimeout>),
}

export type SessionOptions = {
  store: DeviceStore
  /** The signed-in writer, or null. */
  userId: string | null
  /** The account, while signed in. */
  account: AccountPort | null
  storage?: Storage | null
  /** Where article images may come from (this deployment's storage). */
  sources?: ReadingSources
  timers?: Timers
  now?: () => number
  deviceDelayMs?: number
  accountDelayMs?: number
  /** How long a save may take before the status says it is not there yet;
   * the save itself is kept and awaited. */
  timeoutMs?: number
  /** Something visible changed (status, ids, notice). */
  onChange?: () => void
  /** The editor must show another version (the account's newer text). */
  onReplace?: (doc: JSONContent, title: string) => void
}

export type OpenTarget =
  | { kind: 'local'; localId: string }
  | { kind: 'account'; serverId: string }

const RETRY_MS = [2_000, 4_000, 8_000, 16_000, 30_000]
const FORK_SUFFIX = ' (this device)'

function forkTitle(title: string): string {
  const base = title.trim() || 'Untitled'
  return base.endsWith(FORK_SUFFIX) ? base : `${base}${FORK_SUFFIX}`
}

/** The document as the editor holds it, or null when it cannot be opened
 * at all (past the reading limits). */
export function editorVersion(
  doc: JSONContent,
  sources: ReadingSources = deploymentSources()
): JSONContent | null {
  try {
    return withoutDerivedAttrs(sanitizeReadingDoc(doc, sources))
  } catch (error) {
    if (error instanceof DocumentTooLarge) return null
    throw error
  }
}

/** Removes what the reading renderer sets itself (lazy image loading),
 * which is never part of what the writer made. */
export function withoutDerivedAttrs(doc: JSONContent): JSONContent {
  const strip = (node: JSONContent): JSONContent => {
    const derived =
      READING_DERIVED_ATTRS[node.type as keyof typeof READING_DERIVED_ATTRS]
    let out = node
    if (derived && node.attrs && derived.some((a) => a in node.attrs!)) {
      const attrs = { ...node.attrs }
      for (const name of derived) delete attrs[name]
      out = { ...node }
      if (Object.keys(attrs).length) out.attrs = attrs
      else delete out.attrs
    }
    if (Array.isArray(node.content))
      out = { ...out, content: node.content.map(strip) }
    return out
  }
  return strip(doc)
}

/** Whether opening `stored` in the editor would lose words or media. */
export function wouldLoseContent(
  stored: JSONContent,
  sources: ReadingSources = deploymentSources()
): boolean {
  const version = editorVersion(stored, sources)
  return (
    version === null || documentSignature(version) !== documentSignature(stored)
  )
}

function hasWords(record: DraftRecord): boolean {
  return (
    record.title.trim() !== '' ||
    documentSignature(record.doc) !== '' ||
    record.original !== undefined
  )
}

type Pending = {
  promise: Promise<SaveResult>
  rev: number
  fingerprint: string
  forLocalId: string
}

export class DraftSession {
  private readonly store: DeviceStore
  private readonly storage: Storage | null
  private readonly sources: ReadingSources
  private readonly timers: Timers
  private readonly now: () => number
  private readonly deviceDelayMs: number
  private readonly accountDelayMs: number
  private readonly timeoutMs: number
  private readonly onChange: () => void
  private onReplace: (doc: JSONContent, title: string) => void

  private userId: string | null
  private account: AccountPort | null

  /** The draft as memory holds it. `rev` rises with every change. */
  record: DraftRecord
  /** What the editor shows: the record's document, or the editor's
   * version of it while `held`. */
  editorDoc: JSONContent
  /** The revision the device store holds for this draft, as this session
   * last wrote or read it (the compare value for the next write). */
  private storedRev: number | null
  /** The highest revision safe on this device (store or emergency copy). */
  private safeRev: number
  /** The snapshot last made safe on this device: what the account is sent. */
  private safeSnapshot: { rev: number; title: string; doc: JSONContent }
  private deviceFailedAt: number | null = null
  private deviceChain: Promise<void> = Promise.resolve()
  private deviceTimer: unknown = null
  private accountTimer: unknown = null
  private retryTimer: unknown = null
  private retryIndex = 0
  private pending: Pending | null = null
  private pushing: Promise<void> | null = null
  private pushAgain = false
  private accountTrouble: 'offline' | 'failed' | null = null
  private known = new Set<string>()
  private reconciled = false
  private closed = false
  /** Published and removed from this device: nothing is written again. */
  private forgotten = false

  /** Rises whenever something visible changes (see `subscribe`). */
  version = 0
  private listeners = new Set<() => void>()
  loading: boolean
  held = false
  locked = false
  gone = false
  limitOver: LimitName | null = null
  notice: DraftNotice | null = null

  private constructor(
    options: SessionOptions,
    record: DraftRecord,
    stored: boolean,
    loading: boolean
  ) {
    this.store = options.store
    this.storage = options.storage ?? null
    this.sources = options.sources ?? deploymentSources()
    this.timers = options.timers ?? realTimers
    this.now = options.now ?? Date.now
    this.deviceDelayMs = options.deviceDelayMs ?? 300
    this.accountDelayMs = options.accountDelayMs ?? 2_000
    this.timeoutMs = options.timeoutMs ?? 30_000
    const outer = options.onChange ?? (() => {})
    this.onChange = () => {
      this.version++
      outer()
      for (const listener of this.listeners) listener()
    }
    this.onReplace = options.onReplace ?? (() => {})
    this.userId = options.userId
    this.account = options.account
    this.record = record
    this.editorDoc = record.doc
    this.storedRev = stored ? record.rev : null
    this.safeRev = stored ? record.rev : 0
    this.safeSnapshot = {
      rev: this.safeRev,
      title: record.title,
      doc: record.doc,
    }
    this.loading = loading
    if (record.baseFingerprint && record.baseFingerprint !== LEGACY_BASE)
      this.known.add(record.baseFingerprint)
  }

  /**
   * Opens a draft from this device. For an article id, the device copy
   * shows at once if there is one; `applyAccountRow` then reconciles it
   * with the account's copy (and is required when there is none).
   */
  static async open(
    options: SessionOptions,
    target: OpenTarget
  ): Promise<DraftSession> {
    const found =
      target.kind === 'local'
        ? await options.store.get(target.localId)
        : await options.store.findByServerId(target.serverId)
    if (found) {
      const session = new DraftSession(options, found, true, false)
      session.checkOpening(found.doc)
      return session
    }
    const fresh: DraftRecord = {
      localId:
        target.kind === 'local'
          ? target.localId
          : localIdForServer(target.serverId),
      serverId: target.kind === 'account' ? target.serverId : null,
      ownerId: options.userId,
      title: '',
      doc: EMPTY_DOC,
      rev: 0,
      baseUpdatedAt: null,
      baseFingerprint: null,
      shareLine: null,
      savedAt: (options.now ?? Date.now)(),
      syncedRev: null,
    }
    return new DraftSession(options, fresh, false, target.kind === 'account')
  }

  // -------------------------------------------------------------------------
  // What the screen reads

  /** The writer may sync this draft with the signed-in account. */
  get syncs(): boolean {
    return (
      this.account !== null &&
      this.userId !== null &&
      this.record.ownerId === this.userId
    )
  }

  /** Whether the draft belongs to someone other than who is signed in
   * (or to an account while no one is): it is not shown. */
  get foreign(): boolean {
    return this.record.ownerId !== null && this.record.ownerId !== this.userId
  }

  get status(): DraftStatus {
    if (this.loading) return { kind: 'loading' }
    if (this.gone) return { kind: 'gone' }
    if (this.locked) return { kind: 'locked' }
    if (this.held) return { kind: 'device-only', reason: 'held' }
    const latest = this.record.rev
    const accountHas = (this.record.syncedRev ?? -1) >= latest
    if (this.safeRev < latest && this.deviceFailedAt !== null && !accountHas)
      return { kind: 'not-saved' }
    if (latest === 0 && !this.record.serverId) return { kind: 'new' }
    if (!this.syncs) return { kind: 'device' }
    if (this.limitOver)
      return { kind: 'device-only', reason: 'too-large', limit: this.limitOver }
    if (accountHas) return { kind: 'saved' }
    if (this.accountTrouble)
      return { kind: 'device-only', reason: this.accountTrouble }
    return { kind: 'saving' }
  }

  /** True while leaving could lose words: a device write is waiting or has
   * failed and the account does not hold the latest words. */
  get needsLeaveGuard(): boolean {
    if (this.held || this.locked || this.gone) return false
    const latest = this.record.rev
    if ((this.record.syncedRev ?? -1) >= latest) return false
    return this.safeRev < latest
  }

  get localId(): string {
    return this.record.localId
  }

  get serverId(): string | null {
    return this.record.serverId
  }

  /** Calls `listener` whenever something visible changes. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  setReplaceHandler(handler: (doc: JSONContent, title: string) => void) {
    this.onReplace = handler
  }

  // -------------------------------------------------------------------------
  // Changes

  /** The writer changed the title or the body. */
  change(next: { title?: string; doc?: JSONContent }) {
    if (this.closed || this.held || this.locked || this.gone || this.loading)
      return
    if (next.title !== undefined) this.record.title = next.title
    if (next.doc !== undefined) {
      this.record.doc = next.doc
      this.editorDoc = next.doc
    }
    this.record.rev += 1
    this.record.savedAt = this.now()
    this.limitOver = null
    this.scheduleDevice()
    this.scheduleAccount(this.accountDelayMs)
    this.onChange()
  }

  /** The sentence chosen in Read it (kept on this device). */
  setShareLine(shareLine: { text: string } | null) {
    if (this.closed || this.locked || this.gone) return
    this.record.shareLine = shareLine
    this.record.rev += 1
    this.scheduleDevice()
    // The text did not change: the account is asked for nothing new, and
    // the status comes back to Saved at once.
    this.scheduleAccount(0)
    this.onChange()
  }

  /** The writer chose to save this device's draft to their account. */
  async addToAccount(): Promise<void> {
    if (!this.userId || !this.account) return
    if (this.record.ownerId !== null && this.record.ownerId !== this.userId)
      return
    this.record.ownerId = this.userId
    this.record.rev += 1
    await this.flushDevice()
    this.onChange()
    await this.push()
  }

  /** The writer chose to edit the part of the draft the editor can hold;
   * the original stays on this device. */
  async keepEditing(): Promise<void> {
    if (!this.held) return
    this.held = false
    this.notice = null
    if (!this.record.original) this.record.original = this.record.doc
    this.record.doc = this.editorDoc
    this.record.rev += 1
    this.onChange()
    await this.flushDevice()
    this.scheduleAccount(0)
  }

  /** Sign-in or sign-out while the draft is open. */
  setAccount(userId: string | null, account: AccountPort | null) {
    this.userId = userId
    this.account = account
    if (!account) this.cancelAccountTimers()
    this.onChange()
    if (this.syncs) this.scheduleAccount(0)
  }

  // -------------------------------------------------------------------------
  // The device

  private scheduleDevice() {
    if (this.deviceTimer !== null) this.timers.clearTimeout(this.deviceTimer)
    this.deviceTimer = this.timers.setTimeout(() => {
      this.deviceTimer = null
      void this.flushDevice()
    }, this.deviceDelayMs)
  }

  /**
   * Writes memory to the device now. Resolves once that revision is safe
   * on this device, or the device refused it (then the status says so).
   */
  flushDevice(): Promise<void> {
    if (this.deviceTimer !== null) {
      this.timers.clearTimeout(this.deviceTimer)
      this.deviceTimer = null
    }
    const run = this.deviceChain.then(() => this.writeDevice())
    this.deviceChain = run.catch(() => {})
    return run
  }

  private async writeDevice(): Promise<void> {
    if (this.forgotten) return
    if (this.held && this.storedRev !== null) return
    const snapshot: DraftRecord = {
      ...this.record,
      doc: this.record.doc,
      savedAt: this.now(),
    }
    if (snapshot.rev === 0 && !snapshot.serverId) return
    if (this.storedRev === snapshot.rev && this.safeRev >= snapshot.rev) return
    const result = await this.store.write(snapshot, this.storedRev)
    if (result.ok) {
      this.storedRev = result.record.rev
      this.markSafe(snapshot)
      if (!this.record.serverId && result.record.serverId)
        this.record.serverId = result.record.serverId
      clearEmergencyUpTo(this.storage, snapshot)
    } else if (result.reason === 'conflict') {
      await this.fork('device-changed')
      return
    } else if (writeEmergency(snapshot, this.storage)) {
      this.markSafe(snapshot)
    } else {
      this.deviceFailedAt = snapshot.rev
    }
    this.onChange()
  }

  private markSafe(snapshot: DraftRecord) {
    if (snapshot.rev >= this.safeRev) {
      this.safeRev = snapshot.rev
      this.safeSnapshot = {
        rev: snapshot.rev,
        title: snapshot.title,
        doc: snapshot.doc,
      }
    }
    if (this.deviceFailedAt !== null && snapshot.rev >= this.deviceFailedAt)
      this.deviceFailedAt = null
  }

  /**
   * The page is being hidden or closed: write the open draft to the
   * emergency slot synchronously (IndexedDB may not finish), and start the
   * device write. Returns whether the latest words are safe on this device.
   */
  pageHidden(): boolean {
    if (this.held || this.locked || this.gone || this.loading || this.forgotten)
      return true
    const latest = this.record.rev
    if (latest === 0 && !this.record.serverId) return true
    let safe = this.safeRev >= latest
    if (!safe) {
      const snapshot = { ...this.record, savedAt: this.now() }
      if (writeEmergency(snapshot, this.storage)) {
        this.markSafe(snapshot)
        safe = true
      }
    }
    void this.flushDevice()
    if (this.syncs) void this.push()
    return safe
  }

  // -------------------------------------------------------------------------
  // The account

  private scheduleAccount(ms: number) {
    if (!this.syncs || this.closed) return
    if (this.accountTimer !== null) this.timers.clearTimeout(this.accountTimer)
    this.accountTimer = this.timers.setTimeout(() => {
      this.accountTimer = null
      void this.push()
    }, ms)
  }

  private cancelAccountTimers() {
    if (this.accountTimer !== null) this.timers.clearTimeout(this.accountTimer)
    if (this.retryTimer !== null) this.timers.clearTimeout(this.retryTimer)
    this.accountTimer = null
    this.retryTimer = null
  }

  private scheduleRetry() {
    if (this.retryTimer !== null) return
    const ms =
      RETRY_MS[Math.min(this.retryIndex, RETRY_MS.length - 1)] ?? 30_000
    this.retryIndex++
    this.retryTimer = this.timers.setTimeout(() => {
      this.retryTimer = null
      void this.push()
    }, ms)
  }

  /** Back online, or the writer asked: try the account now. */
  retryNow() {
    if (this.retryTimer !== null) this.timers.clearTimeout(this.retryTimer)
    this.retryTimer = null
    this.retryIndex = 0
    void this.push()
  }

  /** Close, Read it and Publish: store on the device, then ask the
   * account, without waiting for its answer unless awaited. */
  saveNow(): Promise<void> {
    if (this.accountTimer !== null) this.timers.clearTimeout(this.accountTimer)
    this.accountTimer = null
    return this.flushDevice().then(() => this.push())
  }

  /**
   * Sends the device's latest revision to the account, one save at a time.
   * A save that timed out stays pending and is awaited again before any
   * other is sent.
   */
  push(): Promise<void> {
    if (this.pushing) {
      this.pushAgain = true
      return this.pushing
    }
    const run = this.pushLoop().finally(() => {
      this.pushing = null
      if (this.pushAgain) {
        this.pushAgain = false
        void this.push()
      }
    })
    this.pushing = run
    return run
  }

  private async pushLoop(): Promise<void> {
    for (let round = 0; round < 50; round++) {
      // A closed session still records the answer to a save it sent.
      if (this.closed && !this.pending) return
      if (!this.syncs || this.held || this.locked || this.gone) return
      if (this.loading) return
      await this.flushDevice()
      // What the account may be sent: what the device holds, or memory
      // when the device refuses every write.
      const deviceDown =
        this.deviceFailedAt !== null && this.safeRev < this.record.rev
      const snap = deviceDown
        ? {
            rev: this.record.rev,
            title: this.record.title,
            doc: this.record.doc,
          }
        : this.safeSnapshot
      const synced = this.record.syncedRev ?? -1
      if (!this.pending && synced >= snap.rev) return
      if (!this.pending && snap.rev === 0 && !this.record.serverId) return

      if (!this.pending) {
        const fp = fingerprint(snap.title, snap.doc)
        // Nothing the account lacks: the change was not to the text.
        if (this.record.serverId && fp === this.record.baseFingerprint) {
          await this.confirmed(snap.rev, fp, null, this.record.serverId)
          continue
        }
        const limits = checkLimits(
          accountTitle(snap.title),
          snap.doc,
          this.sources
        )
        if (limits.over) {
          this.limitOver = limits.over
          this.onChange()
          return
        }
        this.limitOver = null
        if (!this.record.serverId && this.record.createFingerprint) {
          const found = await this.findEarlierCreate()
          if (found) continue
        }
        if (this.record.serverId && !(await this.accountStillOurs())) return
        this.known.add(fp)
        if (!this.record.serverId) {
          this.record.createFingerprint = fp
          await this.store.update(this.record.localId, (r) => ({
            ...r,
            createFingerprint: fp,
          }))
        }
        const account = this.account!
        const promise = account.save({
          localId: this.record.localId,
          id: this.record.serverId,
          baseUpdatedAt: this.record.baseUpdatedAt,
          title: accountTitle(snap.title),
          content: snap.doc,
          kept: this.record.kept,
        })
        const pending: Pending = {
          promise,
          rev: snap.rev,
          fingerprint: fp,
          forLocalId: this.record.localId,
        }
        this.pending = pending
        // An answer that arrives after a timeout is applied straight away.
        promise.then(
          () => {
            if (this.pending === pending && !this.pushing) void this.push()
          },
          () => {
            if (this.pending === pending && !this.pushing) void this.push()
          }
        )
        if (this.accountTrouble === null) this.onChange()
      }

      const pending = this.pending
      const outcome = await this.within(pending.promise)
      if (this.pending !== pending) continue
      if (outcome.kind === 'timeout') {
        this.accountTrouble = 'offline'
        this.onChange()
        this.scheduleRetry()
        return
      }
      this.pending = null
      if (pending.forLocalId !== this.record.localId) continue
      if (outcome.kind === 'error') {
        await this.refused(outcome.error)
        return
      }
      this.retryIndex = 0
      this.accountTrouble = null
      await this.confirmed(
        pending.rev,
        pending.fingerprint,
        outcome.value.updatedAt,
        outcome.value.id
      )
    }
  }

  /**
   * Reads the account's copy before an update. False when the update must
   * not go: the copy changed elsewhere (both are kept), is gone, is
   * published, or could not be read (tried again later).
   */
  private async accountStillOurs(): Promise<boolean> {
    const read = this.account?.readRow
    const id = this.record.serverId
    if (!read || !id) return true
    let row: AccountRow | null
    try {
      row = await read(id)
    } catch {
      this.accountTrouble = 'failed'
      this.onChange()
      this.scheduleRetry()
      return false
    }
    if (this.record.serverId !== id) return false
    if (!row) {
      await this.fork('account-gone')
      return false
    }
    if (row.published) {
      this.locked = true
      this.onChange()
      return false
    }
    const fp = fingerprint(row.title, row.content)
    if (!this.known.has(fp)) {
      await this.fork('account-changed')
      return false
    }
    if (fp === this.record.baseFingerprint)
      this.record.baseUpdatedAt = row.updatedAt
    return true
  }

  private within(
    promise: Promise<SaveResult>
  ): Promise<
    | { kind: 'ok'; value: SaveResult }
    | { kind: 'error'; error: unknown }
    | { kind: 'timeout' }
  > {
    return new Promise((resolve) => {
      const timer = this.timers.setTimeout(
        () => resolve({ kind: 'timeout' }),
        this.timeoutMs
      )
      promise.then(
        (value) => {
          this.timers.clearTimeout(timer)
          resolve({ kind: 'ok', value })
        },
        (error) => {
          this.timers.clearTimeout(timer)
          resolve({ kind: 'error', error })
        }
      )
    })
  }

  private async findEarlierCreate(): Promise<boolean> {
    const lookup = this.account?.findCreated
    const fp = this.record.createFingerprint
    if (!lookup || !fp) return false
    let id: string | null = null
    try {
      id = await lookup(fp)
    } catch {
      return false
    }
    if (!id) return false
    this.record.serverId = id
    this.record.createFingerprint = null
    this.record.baseFingerprint = fp
    this.known.add(fp)
    await this.store.update(this.record.localId, (r) => ({
      ...r,
      serverId: id,
      createFingerprint: null,
      baseFingerprint: fp,
    }))
    this.onChange()
    return true
  }

  private async confirmed(
    rev: number,
    fp: string,
    updatedAt: number | null,
    id: string
  ) {
    this.record.serverId = id
    this.record.syncedRev = Math.max(this.record.syncedRev ?? 0, rev)
    this.record.baseFingerprint = fp
    if (updatedAt !== null) this.record.baseUpdatedAt = updatedAt
    this.record.createFingerprint = null
    const synced = this.record.syncedRev
    await this.store.update(this.record.localId, (r) => ({
      ...r,
      serverId: id,
      syncedRev: Math.min(Math.max(r.syncedRev ?? 0, synced), r.rev),
      baseFingerprint: fp,
      baseUpdatedAt: updatedAt ?? r.baseUpdatedAt,
      createFingerprint: null,
    }))
    this.onChange()
  }

  private async refused(error: unknown) {
    if (error instanceof DraftChangedError) {
      await this.fork('account-changed')
      return
    }
    if (error instanceof DraftGoneError) {
      await this.fork('account-gone')
      return
    }
    if (error instanceof DraftLockedError) {
      this.locked = true
      this.onChange()
      return
    }
    this.accountTrouble = 'failed'
    this.onChange()
    this.scheduleRetry()
  }

  // -------------------------------------------------------------------------
  // The account's copy

  /**
   * The account's copy of this draft, each time the subscription delivers
   * it (null: the account has no such draft for this writer). The first
   * call reconciles it with the device copy; later calls notice a change
   * made somewhere else.
   */
  async applyAccountRow(row: AccountRow | null): Promise<void> {
    if (this.closed) return
    if (!this.reconciled) {
      this.reconciled = true
      await this.reconcile(row)
      this.loading = false
      this.onChange()
      return
    }
    if (!row) {
      if (this.record.serverId && hasWords(this.record))
        await this.fork('account-gone')
      return
    }
    if (row.id !== this.record.serverId) return
    if (row.published) {
      this.locked = true
      this.onChange()
      return
    }
    const fp = fingerprint(row.title, row.content)
    if (this.known.has(fp)) {
      if (fp === this.record.baseFingerprint)
        this.record.baseUpdatedAt = row.updatedAt
      return
    }
    // A change made somewhere else.
    if (this.dirty) await this.fork('account-changed')
    else await this.adopt(row)
  }

  /** Words this editor has that the account has not confirmed. */
  private get dirty(): boolean {
    return (
      this.pending !== null || (this.record.syncedRev ?? -1) < this.record.rev
    )
  }

  private async reconcile(row: AccountRow | null) {
    const stored = this.storedRev !== null
    if (!row) {
      if (stored && this.record.serverId && hasWords(this.record)) {
        this.loading = false
        await this.fork('account-gone')
      } else if (!stored) {
        this.gone = true
      }
      return
    }
    this.record.kept = row.kept
    if (row.published) {
      this.locked = true
      this.record.title = editorTitle(row.title)
      this.editorDoc =
        editorVersion(row.content ?? EMPTY_DOC, this.sources) ?? EMPTY_DOC
      return
    }
    const fpRow = fingerprint(row.title, row.content)
    // This editor sent these words (the answer may not have arrived yet).
    const ours = this.known.has(fpRow) || this.record.baseFingerprint === fpRow
    this.known.add(fpRow)
    if (!stored) {
      this.record = {
        ...this.record,
        serverId: row.id,
        ownerId: row.authorId,
        title: editorTitle(row.title),
        doc: row.content ?? EMPTY_DOC,
        rev: 1,
        syncedRev: 1,
        baseFingerprint: fpRow,
        baseUpdatedAt: row.updatedAt,
      }
      this.editorDoc = this.record.doc
      this.checkOpening(this.record.doc)
      await this.flushDevice()
      return
    }
    const fpRecord = fingerprint(this.record.title, this.record.doc)
    if (fpRecord === fpRow) {
      this.record.syncedRev = this.record.rev
      this.record.baseFingerprint = fpRow
      this.record.baseUpdatedAt = row.updatedAt
      await this.store.update(this.record.localId, (r) => ({
        ...r,
        syncedRev: r.rev,
        baseFingerprint: fpRow,
        baseUpdatedAt: row.updatedAt,
      }))
      return
    }
    if (ours) {
      // The account is where this device's changes started: they are newer.
      this.record.baseFingerprint = fpRow
      this.record.baseUpdatedAt = row.updatedAt
      this.scheduleAccount(0)
      return
    }
    if (!hasUnsyncedWords(this.record)) {
      await this.adopt(row)
      return
    }
    if (this.record.baseFingerprint === LEGACY_BASE) {
      const unsaved = backupHoldsUnsavedWords(
        {
          title: this.record.title,
          content: this.record.doc,
          ...this.record.kept,
          savedAt: this.record.savedAt,
        },
        { ...row, ...row.kept }
      )
      if (!unsaved) await this.adopt(row)
      else await this.fork('account-changed')
      return
    }
    await this.fork('account-changed')
  }

  /** Shows the account's newer text; nothing here was unsaved. */
  private async adopt(row: AccountRow) {
    const fp = fingerprint(row.title, row.content)
    this.known.add(fp)
    this.record.title = editorTitle(row.title)
    this.record.doc = row.content ?? EMPTY_DOC
    this.record.kept = row.kept
    this.record.rev += 1
    this.record.syncedRev = this.record.rev
    this.record.baseFingerprint = fp
    this.record.baseUpdatedAt = row.updatedAt
    this.editorDoc = this.record.doc
    this.checkOpening(this.record.doc)
    await this.flushDevice()
    this.onReplace(this.editorDoc, this.record.title)
    this.onChange()
  }

  /**
   * Rule for opening: hold a document the editor would cut short. The
   * reader's sanitiser shows what the editor keeps; past the reading limits
   * it cannot say, and the editor's own parse decides (`editorParsed`).
   */
  private checkOpening(stored: JSONContent) {
    const version = editorVersion(stored, this.sources)
    if (version === null) {
      this.editorDoc = stored
      return
    }
    if (documentSignature(version) !== documentSignature(stored)) {
      this.hold(stored, version)
    } else {
      this.editorDoc = version
    }
  }

  private hold(stored: JSONContent, version: JSONContent) {
    this.held = true
    this.notice = { kind: 'held' }
    this.editorDoc = version
    if (!this.record.original) this.record.original = stored
  }

  /**
   * The editor's parse of the document it was given. When words or media
   * would go (possible only for a document past the reading limits, which
   * the sanitiser cannot measure), the draft is held as on opening.
   */
  editorParsed(parsed: JSONContent) {
    if (this.held || this.locked || this.loading) return
    if (documentSignature(parsed) === documentSignature(this.editorDoc)) return
    this.hold(this.record.doc, parsed)
    this.onChange()
  }

  /**
   * Keep both: this editor's words become a draft of their own, and the
   * other copy is left as it is. `account-changed`: the account has other
   * words, and this device's copy of them goes (it is this text). Other
   * reasons keep whatever is stored.
   */
  private async fork(
    reason: 'account-changed' | 'device-changed' | 'account-gone'
  ) {
    const old = this.record
    const copy: DraftRecord = {
      localId: newLocalId(),
      serverId: null,
      ownerId: old.ownerId,
      title: forkTitle(old.title),
      doc: old.doc,
      rev: 1,
      baseUpdatedAt: null,
      baseFingerprint: null,
      shareLine: old.shareLine,
      savedAt: this.now(),
      syncedRev: null,
    }
    if (old.kept) copy.kept = old.kept
    if (old.original) copy.original = old.original
    const drop =
      reason !== 'device-changed' && this.storedRev !== null
        ? [{ localId: old.localId, ifRev: this.storedRev }]
        : []
    let stored = await this.store.commit({ put: [copy], remove: drop })
    if (!stored && drop.length)
      stored = await this.store.commit({ put: [copy] })
    this.pending = null
    this.known.clear()
    this.accountTrouble = null
    this.retryIndex = 0
    this.record = copy
    this.editorDoc = copy.doc
    this.storedRev = stored ? copy.rev : null
    this.safeRev = 0
    if (stored) this.markSafe(copy)
    else if (writeEmergency(copy, this.storage)) this.markSafe(copy)
    else this.deviceFailedAt = copy.rev
    this.notice =
      reason === 'account-gone'
        ? { kind: 'account-gone' }
        : { kind: 'kept-both', title: copy.title }
    this.onChange()
    this.scheduleAccount(0)
  }

  /** Resolves once no save is being sent or awaited (a save cut off
   * offline may keep this waiting until it lands). Until then another tab
   * must not send this draft. */
  async settled(): Promise<void> {
    for (
      let round = 0;
      round < 100 && (this.pushing || this.pending);
      round++
    ) {
      if (this.pushing) await this.pushing
      else if (this.pending) await this.pending.promise.catch(() => {})
      await Promise.resolve()
    }
  }

  /**
   * The draft is published: the account holds it, so this device's copy is
   * removed and the session stops. Only after the account confirmed the
   * latest revision; otherwise the copy stays.
   */
  async forget(): Promise<void> {
    this.closed = true
    this.forgotten = true
    this.locked = true
    this.cancelAccountTimers()
    if (this.deviceTimer !== null) this.timers.clearTimeout(this.deviceTimer)
    if ((this.record.syncedRev ?? -1) < this.record.rev) return
    await this.store.remove(this.record.localId, this.record.rev)
    clearEmergency(this.record.localId, this.storage)
    this.storedRev = null
    this.onChange()
  }

  /** The writer left the editor: store everything, ask the account, and
   * stop. Resolves once the device holds the words (not the account). */
  async close(): Promise<void> {
    await this.flushDevice()
    if (this.syncs && !this.held) void this.push()
    this.closed = true
    if (this.deviceTimer !== null) this.timers.clearTimeout(this.deviceTimer)
    if (this.accountTimer !== null) this.timers.clearTimeout(this.accountTimer)
  }
}

/**
 * Sends the signed-in writer's drafts whose words reached this device but
 * not the account (a tab closed before its save went out), each after
 * checking the account's copy so nothing made elsewhere is overwritten.
 * Skips drafts open in a tab, and does nothing when that cannot be known.
 */
export async function sendWaitingDrafts(options: {
  store: DeviceStore
  userId: string
  account: AccountPort
  readRow: (serverId: string) => Promise<AccountRow | null>
  open: Set<string> | null
  storage?: Storage | null
  timers?: Timers
  now?: () => number
}): Promise<number> {
  if (!options.open) return 0
  let sent = 0
  const waiting = (await options.store.list()).filter(
    (r) =>
      r.ownerId === options.userId &&
      hasUnsyncedWords(r) &&
      !options.open!.has(r.localId)
  )
  for (const record of waiting) {
    const session = await DraftSession.open(
      {
        store: options.store,
        userId: options.userId,
        account: options.account,
        storage: options.storage,
        timers: options.timers,
        now: options.now,
      },
      { kind: 'local', localId: record.localId }
    )
    if (session.held) continue
    if (session.serverId) {
      let row: AccountRow | null
      try {
        row = await options.readRow(session.serverId)
      } catch {
        continue
      }
      await session.applyAccountRow(row)
    }
    await session.push()
    if ((session.record.syncedRev ?? -1) >= session.record.rev) sent++
    await session.close()
  }
  return sent
}

function clearEmergencyUpTo(storage: Storage | null, snapshot: DraftRecord) {
  if (!storage) return
  try {
    const raw = storage.getItem('quilltip:draft-emergency:v1')
    if (!raw) return
    const held = JSON.parse(raw) as { localId?: string; rev?: number }
    if (held.localId === snapshot.localId && (held.rev ?? 0) <= snapshot.rev)
      clearEmergency(snapshot.localId, storage)
  } catch {
    // A damaged slot is left for recovery to read.
  }
}
