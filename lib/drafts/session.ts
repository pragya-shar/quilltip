/**
 * One open draft and the three places its words live: memory (the editor),
 * this device (the device store) and the account. A writer's words are
 * never lost:
 *
 * - a change reaches the device on the next task (`deviceDelayMs`, 0 by
 *   default: writes queue one at a time and a queued one skips a revision
 *   already stored), and synchronously in the emergency slot on hide,
 *   Close, Publish and sign-out, so "On this device" is true when shown;
 * - the account is asked only for what the device has stored (or, when the
 *   device refuses every write, for what memory holds);
 * - every update names the account's `updatedAt` its text started from, and
 *   the account refuses a stale one, so a change made somewhere else is
 *   never overwritten: this editor's text becomes a draft of its own
 *   ("Keep both");
 * - every create carries this device's id for the draft, so a create sent
 *   again after a lost answer returns the draft it made;
 * - a save that times out stays pending, and the next save waits for it,
 *   so a retry never lands out of order;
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
import {
  basedIn,
  createdIn,
  savedIn,
  sentIn,
  type Version,
} from './accountSaid'
import {
  clearEmergency,
  clearEmergencyIf,
  clearPrivatePlaces,
  emergencyCopies,
  emergencyWrite,
  hasWords,
  keptBase,
  readEmergency,
  storeLeft,
  tookThePlaceOf,
  type DeviceStore,
  type SlotWrite,
} from './deviceStore'
import { documentSignature } from './documentText'
import {
  LEGACY_BASE,
  backupHoldsUnsavedWords,
  keptOnlyHere,
} from './legacyBackup'
import { checkLimits, type LimitName } from './limits'
import { publishedAs, rememberPublished } from './publishedDrafts'
import {
  EMPTY_DOC,
  accountTitle,
  builtOn,
  builtSinceBase,
  draftIdOf,
  editorTitle,
  extendLineage,
  fingerprint,
  forkTitle,
  holdsVersion,
  keptCopyId,
  hasUnsyncedWords,
  MAX_LINEAGE,
  revEntry,
  isLocalId,
  isPrivateId,
  localIdForServer,
  needsAdding,
  newLocalId,
  privateIdOf,
  sameDraft,
  slotIsLater,
  takesFromOwner,
  twoDrafts,
  unownedAccountCopy,
  writersOwn,
  type DraftCaret,
  type DraftRecord,
} from './record'

// ---------------------------------------------------------------------------
// The account, as the session needs it (lib/drafts/accountErrors.ts)

import {
  DraftChangedError,
  DraftGoneError,
  DraftLockedError,
  DraftRefusedError,
  SaveFaultError,
  SignedOutError,
  WrongAccountError,
  type AccountPort,
  type AccountRow,
  type SaveRequest,
  type SaveResult,
} from './accountErrors'
export {
  DraftChangedError,
  DraftGoneError,
  DraftLockedError,
  DraftRefusedError,
  SaveFaultError,
  SignedOutError,
  WrongAccountError,
  type AccountPort,
  type AccountRow,
  type SaveRequest,
  type SaveResult,
}

// ---------------------------------------------------------------------------
// Status (lib/drafts/status.ts)

import type { DraftNotice, DraftStatus } from './status'
export {
  STATUS_WORDS,
  announcedKind,
  statusSentence,
  statusWords,
  type DraftNotice,
  type DraftStatus,
} from './status'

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
  /** The editor must show another version (the account's newer text, or a
   * later copy another tab stored). */
  onReplace?: (doc: JSONContent, title: string) => void
  /** Marks a draft open in this tab until the returned function is called
   * (`holdOpen`), so the desk in another tab neither removes nor sends
   * it. The session holds it until its last save has settled. */
  hold?: (localId: string) => () => void
}

export type OpenTarget =
  /** `fresh`: an id this page just made, so nothing is stored under it
   * and the draft opens without reading the store. */
  | { kind: 'local'; localId: string; fresh?: boolean }
  | { kind: 'account'; serverId: string }

const RETRY_MS = [2_000, 4_000, 8_000, 16_000, 30_000]
/** Server refusals of one text tried before the session stops trying on
 * its own (the next change, or coming back online, tries again). */
const MAX_FAILURES = 6
/** Sent texts kept to tell this device's own saves (see `pushLoop`). */
const MAX_SENT = 50
/** How long the caret rests before its place is written on its own. */
const CARET_DELAY_MS = 1_000
/** A save answered within this says nothing: the bar keeps "On this
 * device" until the account confirms. A slower one says "Saving…". */
export const SLOW_SAVE_MS = 1_000
/** A device write still unanswered after this: the words also go to the
 * emergency slot, and the status says when they could not. The write is
 * still awaited (the next one waits behind it). */
export const DEVICE_SLOW_MS = 2_000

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

type Pending = {
  /** The answer, or the account's copy showing this text, whichever is
   * first. */
  promise: Promise<SaveResult>
  rev: number
  fingerprint: string
  forLocalId: string
  /** Sent as a create (no article id yet). */
  create: boolean
  /** The account asked to add the draft with this create (`askedToAdd`). */
  claiming: string | null
  /** This text was sent before (an answer lost, the page reloaded): an
   * earlier create of it may be what made the draft. */
  again: boolean
  /** Settles `promise` from the account's copy. */
  byRow: (result: SaveResult) => void
  /** When it was sent. */
  since: number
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
  private readonly markOpen: ((localId: string) => () => void) | null
  private readonly releases = new Map<string, () => void>()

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
  /** The device write a hidden page starts on the next task. */
  private leaveTimer: unknown = null
  /** A device write went unanswered past DEVICE_SLOW_MS: each newer
   * revision goes to the emergency slot as well, until the store confirms
   * the newest revision. */
  private stalled = false
  /** A device write is unanswered past DEVICE_SLOW_MS now. Only then does
   * a slot that cannot take the words mean they are not saved. */
  private unanswered = false
  /** A fork storing its copy now (`fork`). */
  private forking: Promise<void> | null = null
  /** The versions (`revEntry`) this page put in the emergency slot since
   * its last device write: the next write names them as earlier versions,
   * so the store knows the slot's words are in it. */
  private slotted: string[] = []
  private accountTimer: unknown = null
  private caretTimer: unknown = null
  private retryTimer: unknown = null
  private retryIndex = 0
  private pending: Pending | null = null
  private pushing: Promise<void> | null = null
  private pushAgain = false
  private accountTrouble: 'offline' | 'failed' | null = null
  /** Server refusals of the latest text in a row; at `MAX_FAILURES` the
   * session stops trying on its own. */
  private failures = 0
  private stopped = false
  /** Fingerprints of the texts this device sent since the account last
   * confirmed one (the record's `sentFingerprints`): any of them may have
   * landed. */
  private sent = new Set<string>()
  private reconciled = false
  /** This session heard from the account (its copy, or a save's answer):
   * until then the base this device kept may be stale. */
  private heard = false
  private closed = false
  private closing: Promise<void> | null = null
  /** Closed with words not yet sent: one more save goes. */
  private finalPush = false
  /** Published and removed from this device: nothing is written again. */
  /** The earlier editor's backup, not this writer's (or not known to be):
   * nothing of it is shown, written or sent. */
  /** The account said no one is signed in; nothing is sent until a
   * sign-in. */
  private accountSignedOut = false
  /** The account being asked now to add the draft
   * (`addToAccount({ forAccount })`): saves go to it while it is asked. */
  private claiming: string | null = null
  /** The account whose writer pressed on this page: what they write here is
   * theirs, also once another tab's words left the draft without an owner. */
  private pressedBy: string | null = null
  /** The version the last device write is about, answered or not. */
  private writing: string | null = null
  /** The account refused a save because another account is signed in now. */
  wrongAccount = false
  /** The account refused a save as malformed (its code); nothing is sent
   * again from this page. */
  private fault: string | null = null
  private backupHidden = false
  private forgotten = false
  /** The writer's latest change here that the device has not stored yet
   * (0: none). */
  private ownRev = 0
  /** The writer changed something in this editor (not only versions it
   * was shown). */
  private typedHere = false
  /** Revisions up to here were stored by another tab, which sends them. */
  private foreignRev = -1
  /** The emergency slot refused this draft's words for another tab's
   * version of it. */
  private slotTaken = false

  /** The draft without an owner that this private one was started on, as it
   * was then: a writer who takes back every change is on it again. */
  private startedOn: DraftRecord | null = null
  /** Whether the private draft that the press adds was deleted before it:
   * the store says when it is asked to write the draft. */
  private deleted: 'perhaps' | 'yes' | null = null
  /** The draft without an owner that this page left, while its last words
   * are nowhere on this device but in this page. */
  private onlyHere: DraftRecord | null = null

  /** Names the text that the editor holds: a new name means another draft's
   * text (a copy, `fork`). A draft that only takes another id keeps it, and
   * the editor keeps its caret and its undo. */
  surface: string
  /** Rises whenever something visible changes (see `subscribe`). */
  version = 0
  private listeners = new Set<() => void>()
  loading: boolean
  held = false
  locked = false
  gone = false
  limitOver: LimitName | null = null
  notice: DraftNotice | null = null
  /** The account's copy could not be read (not the same as absent). */
  rowTrouble = false

  private constructor(
    options: SessionOptions,
    record: DraftRecord,
    storedRev: number | null,
    safe: boolean,
    loading: boolean
  ) {
    this.store = options.store
    this.storage = options.storage ?? null
    this.sources = options.sources ?? deploymentSources()
    this.timers = options.timers ?? realTimers
    this.now = options.now ?? Date.now
    this.deviceDelayMs = options.deviceDelayMs ?? 0
    this.accountDelayMs = options.accountDelayMs ?? 2_000
    this.timeoutMs = options.timeoutMs ?? 30_000
    const outer = options.onChange ?? (() => {})
    this.onChange = () => {
      this.version++
      outer()
      for (const listener of this.listeners) listener()
    }
    this.onReplace = options.onReplace ?? (() => {})
    this.markOpen = options.hold ?? null
    this.userId = options.userId
    this.account = options.account
    this.record = record
    this.surface = record.localId
    this.based()
    this.editorDoc = record.doc
    this.storedRev = storedRev
    this.safeRev = safe ? record.rev : 0
    this.safeSnapshot = {
      rev: this.safeRev,
      title: record.title,
      doc: record.doc,
    }
    this.loading = loading
    this.learn()
    this.holdOpen(record.localId)
  }

  /**
   * Opens a draft from this device (or from the emergency slot, when it
   * holds a later copy the store refused). For an article id, the device
   * copy shows at once if there is one; `applyAccountRow` then reconciles
   * it with the account's copy (and is required when there is none).
   */
  static async open(
    options: SessionOptions,
    target: OpenTarget
  ): Promise<DraftSession> {
    if (target.kind === 'local' && target.fresh)
      return DraftSession.fresh(options, target)
    const found =
      target.kind === 'local'
        ? await options.store.get(target.localId)
        : await options.store.findByServerId(target.serverId)
    // A later revision in the slot is opened only when it was built on the
    // stored one; another tab's version stays there for recovery to keep.
    const opensFirst = (slot: DraftRecord) =>
      !unownedAccountCopy(slot) &&
      (found
        ? slot.localId === found.localId && slotIsLater(slot, found)
        : target.kind === 'local'
          ? slot.localId === target.localId
          : slot.serverId === target.serverId)
    const slot =
      options.store.kind === 'indexeddb'
        ? emergencyCopies(options.storage ?? null)
            .sort((a, b) => b.rev - a.rev)
            .find(opensFirst)
        : undefined
    if (slot) {
      const session = new DraftSession(
        options,
        slot,
        found?.rev ?? null,
        true,
        false
      )
      session.checkOpening(slot.doc)
      return session
    }
    if (found?.awaitsOwner !== undefined) {
      // The earlier editor's backup: nothing of it shows until the account
      // says the article is the signed-in writer's. Without an article to
      // ask about, only the desk can tell.
      const session = new DraftSession(
        options,
        found,
        found.rev,
        true,
        found.serverId !== null
      )
      session.editorDoc = EMPTY_DOC
      if (found.serverId === null) session.backupHidden = true
      return session
    }
    if (found) {
      const session = new DraftSession(options, found, found.rev, true, false)
      session.checkOpening(found.doc)
      return session
    }
    if (target.kind === 'local' && isPrivateId(target.localId)) {
      // Its writer added it since: the draft it is now. Else it is not here
      // (deleted, or another browser's): never a new empty draft.
      const localId = draftIdOf(target.localId)
      if (
        (await options.store.get(localId)) ||
        readEmergency(options.storage ?? null, localId) ||
        publishedAs(localId, options.storage ?? null)
      )
        return DraftSession.open(options, { kind: 'local', localId })
      const none = DraftSession.fresh(options, target)
      none.gone = true
      return none
    }
    // A draft this browser published: its article, from the account.
    const published =
      target.kind === 'local'
        ? publishedAs(target.localId, options.storage ?? null)
        : null
    if (published) target = { kind: 'account', serverId: published }
    return DraftSession.fresh(options, target)
  }

  /** A draft with nothing stored: an empty record, saved from the first
   * change on. */
  private static fresh(
    options: SessionOptions,
    target: OpenTarget
  ): DraftSession {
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
    return new DraftSession(
      options,
      fresh,
      null,
      false,
      target.kind === 'account'
    )
  }

  /** The record now in memory is a version the words here are built on:
   * every later version names it (`lineage`). */
  private based() {
    if (this.record.rev === 0) return
    this.record.lineage = extendLineage(this.record.lineage, [
      revEntry(this.record),
    ])
    this.slotted = []
  }

  /** What the device is sent now: memory, naming the versions this page
   * put in the emergency slot. At most half the names are slot versions,
   * so typing through a long stall never pushes out the newest versions
   * these words were built on: the record's own names end with the last
   * version known stored and at most the one write still unanswered (a
   * refused write's version is named only as a slot version). */
  private snapshot(): DraftRecord {
    return {
      ...this.record,
      savedAt: this.now(),
      lineage: extendLineage(
        this.record.lineage,
        this.slotted.slice(-MAX_LINEAGE / 2)
      ),
    }
  }

  /** Writes `snapshot` to the emergency slot, remembering the version. */
  private toSlot(snapshot: DraftRecord): SlotWrite {
    const slot = emergencyWrite(snapshot, this.storage)
    if (slot === 'written') {
      this.slotted = extendLineage(this.slotted, [revEntry(snapshot)])
      clearPrivatePlaces(snapshot, this.storage)
    }
    return slot
  }

  /** Remembers the texts the record says this device sent. A draft without
   * an owner does not say to which account, and one an account has not
   * answered for asks anew at the next press: its list goes. (An empty list:
   * the store keeps its own when none is given.) */
  private learn() {
    if (needsAdding(this.record)) this.record.sentFingerprints = []
    for (const fp of this.record.sentFingerprints ?? []) this.sent.add(fp)
  }

  /** Whether the account's copy is older than the one this editor's base
   * comes from (a late answer, not a change). */
  private olderThanBase(row: AccountRow): boolean {
    const base = this.record.baseUpdatedAt
    return base !== null && row.updatedAt < base
  }

  /**
   * Whether the account's copy holds nothing made elsewhere: the text on
   * the way, one this device sent since the last confirmed one, or the
   * last confirmed text itself, as long as that is the very save this
   * device started from. The base text saved again after one of this
   * device's texts may have landed (an undo on another device) is a change
   * made elsewhere, as is an earlier text put back.
   */
  private ownRow(
    row: AccountRow,
    fp: string = fingerprint(row.title, row.content)
  ): boolean {
    if (fp === this.pending?.fingerprint || this.sent.has(fp)) return true
    if (fp !== this.record.baseFingerprint || fp === LEGACY_BASE) return false
    return this.sent.size === 0 || row.updatedAt === this.record.baseUpdatedAt
  }

  /** Writes the sent texts to the record, before `sending` goes to the
   * account `forAccount`. False when the record here is another account's by
   * now (another tab added this draft to it): nothing is written on it. */
  private async keepSent(
    localId: string,
    sending: Version,
    forAccount: string | null
  ): Promise<boolean> {
    const list = [...this.sent]
    this.record.sentFingerprints = list
    const mine = { ...this.snapshot(), ownerId: forAccount }
    // One answer for each version held, as in `told`.
    const anothers: boolean[] = []
    await this.store.update(localId, (r) => {
      anothers.push(takesFromOwner(r, mine))
      return sentIn(r, mine, sending, list)
    })
    return !anothers.length || anothers.includes(false)
  }

  /** Whether the record stored here is another draft than this editor's: of
   * another account or article, or, while this one has no owner, of an
   * account that is not the one signed in. Its words are not taken into
   * this editor. */
  private anothers(stored: DraftRecord): boolean {
    return (
      twoDrafts(stored, this.record) ||
      (takesFromOwner(stored, this.record) && stored.ownerId !== this.userId)
    )
  }

  private holdOpen(localId: string) {
    if (this.markOpen && !this.releases.has(localId))
      this.releases.set(localId, this.markOpen(localId))
  }

  private release(localId?: string) {
    for (const [id, release] of [...this.releases])
      if (localId === undefined || id === localId) {
        release()
        this.releases.delete(id)
      }
  }

  // -------------------------------------------------------------------------
  // What the screen reads

  /** The writer may sync this draft with the signed-in account. (Never a
   * private one: the press that adds it gives it another id first.) */
  get syncs(): boolean {
    return (
      this.account !== null &&
      this.userId !== null &&
      !isPrivateId(this.record.localId) &&
      (needsAdding(this.record)
        ? this.claiming === this.userId
        : this.record.ownerId === this.userId)
    )
  }

  /** Its writer wrote this draft signed in, and no account has it yet. */
  get writersOwn(): boolean {
    return writersOwn(this.record)
  }

  /** Another account is signed in, and this draft waits on this device for
   * its writer, who wrote it signed in or pressed Publish on it: not shown,
   * and the page says so. */
  get keptForAnother(): boolean {
    return (
      this.record.ownerId !== null &&
      needsAdding(this.record) &&
      this.userId !== null &&
      this.record.ownerId !== this.userId
    )
  }

  /** The writer's press was refused, as another account is signed in by
   * now: the page still shows the draft, and says where it goes. */
  get refusedForAnother(): boolean {
    return (
      this.wrongAccount &&
      this.record.askedToAdd === true &&
      this.record.ownerId === this.userId
    )
  }

  /** The draft is a writer's, and no one is signed in now (the session
   * ended while it was open): its words stay on this device, not shown,
   * until that writer signs in again. */
  get ownerSignedOut(): boolean {
    return (
      !this.backupHidden && this.record.ownerId !== null && this.userId === null
    )
  }

  /** Whether this device's draft was written by another account than the
   * one signed in now (or by an account while no one is). */
  private get ownedByAnother(): boolean {
    return this.record.ownerId !== null && this.record.ownerId !== this.userId
  }

  /** Who the draft was last told is signed in (`setAccount`). */
  get signedInAs(): string | null {
    return this.userId
  }

  /** Whether the draft belongs to someone other than who is signed in
   * (or to an account while no one is): it is not shown. */
  get foreign(): boolean {
    return (
      this.backupHidden ||
      (this.record.ownerId !== null && this.record.ownerId !== this.userId)
    )
  }

  get status(): DraftStatus {
    if (this.loading) return { kind: 'loading' }
    if (this.gone) return { kind: 'gone' }
    if (this.locked) return { kind: 'locked' }
    if (this.held) return { kind: 'device-only', reason: 'held' }
    const latest = this.record.rev
    const accountHas = (this.record.syncedRev ?? -1) >= latest
    if (this.safeRev < latest && this.deviceFailedAt !== null && !accountHas)
      return !this.slotTaken
        ? { kind: 'not-saved' }
        : readEmergency(this.storage, this.record.localId)
          ? { kind: 'not-saved', oneSlot: true, sameDraft: true }
          : { kind: 'not-saved', oneSlot: true }
    if (latest === 0 && !this.record.serverId) return { kind: 'new' }
    if (!this.syncs) {
      if (this.record.ownerId === null) return { kind: 'device' }
      // Its writer's sign-in is being checked: the account has the draft, and
      // hears of these words when the check ends.
      if (!needsAdding(this.record) && this.userId === this.record.ownerId)
        return accountHas
          ? { kind: 'saved' }
          : { kind: 'device-only', reason: 'waiting' }
      // The account did not take it for its size: another press meets the
      // same, so say that until the text changes.
      return this.limitOver
        ? { kind: 'device-only', reason: 'too-large', limit: this.limitOver }
        : { kind: 'device', own: true }
    }
    if (this.limitOver)
      return { kind: 'device-only', reason: 'too-large', limit: this.limitOver }
    if (accountHas) return { kind: 'saved' }
    if (this.accountSignedOut)
      return { kind: 'device-only', reason: 'signed-out' }
    if (this.fault) return { kind: 'device-only', reason: 'fault' }
    if (this.accountTrouble)
      return { kind: 'device-only', reason: this.accountTrouble }
    // Nothing goes from here yet: another tab sends these words, or the
    // account's copy has not been heard of (offline, after a reload).
    if (latest <= this.foreignRev || (this.record.serverId && !this.heard))
      return { kind: 'device-only', reason: 'waiting' }
    // Never "Saved" before the account confirms these words; "Saving…"
    // only for a save that is slow, so typing does not keep saying it.
    const pending = this.pending
    if (pending && this.now() - pending.since >= SLOW_SAVE_MS)
      return { kind: 'saving' }
    return { kind: 'unsent' }
  }

  /** True while leaving could lose words: a device write is waiting or has
   * failed and the account does not hold the latest words, or the last words
   * of the draft this page left are not on this device yet. */
  get needsLeaveGuard(): boolean {
    if (this.onlyHere) return true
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
    if (this.record.awaitsOwner !== undefined) return
    this.intoOwnDraft()
    if (next.title !== undefined) this.record.title = next.title
    if (next.doc !== undefined) {
      this.record.doc = next.doc
      this.editorDoc = next.doc
    }
    this.record.rev += 1
    this.ownRev = this.record.rev
    this.typedHere = true
    this.record.savedAt = this.now()
    this.limitOver = null
    this.failures = 0
    this.stopped = false
    this.storeSoon()
    this.scheduleAccount(this.accountDelayMs)
    this.onChange()
  }

  /** The words here are stored in a moment, unless the writer took back all
   * that they changed: then the page goes back to the draft it was. */
  private storeSoon() {
    if (
      this.startedOn &&
      isPrivateId(this.record.localId) &&
      sameDraft(this.record, this.startedOn)
    )
      this.takeBack(this.startedOn)
    else this.scheduleDevice()
  }

  /** The draft has no owner, and a writer is signed in: they may read it, and
   * what they change goes into a draft of their own (`intoOwnDraft`). */
  private get onlyRead(): boolean {
    return (
      this.userId !== null &&
      this.record.ownerId === null &&
      this.record.serverId === null &&
      this.record.awaitsOwner === undefined
    )
  }

  /**
   * A signed-in writer's first change on a draft that has no owner: the words
   * are theirs from here on, in a private draft of their own. Whose they are
   * is the account this page was last sure of, never one that signs in later.
   * The draft they started on stays on this device as it was before the
   * change, and this page does not write it again. No account is told. The
   * editor goes on in the same text (`surface`).
   */
  private intoOwnDraft() {
    if (!this.onlyRead) return
    const left = this.snapshot()
    this.leaveAsItWas(left)
    const localId = privateIdOf(newLocalId())
    this.holdOpen(localId)
    this.record = {
      localId,
      serverId: null,
      ownerId: this.userId,
      title: left.title,
      doc: left.doc,
      rev: left.rev,
      baseUpdatedAt: null,
      baseFingerprint: null,
      shareLine: left.shareLine,
      savedAt: left.savedAt,
      syncedRev: null,
    }
    if (left.original) this.record.original = left.original
    if (left.kept) this.record.kept = left.kept
    this.startedOn = left.rev > 0 ? left : null
    this.sent.clear()
    this.storedRev = null
    this.safeRev = 0
    this.safeSnapshot = { rev: 0, title: left.title, doc: left.doc }
    this.ownRev = 0
    this.foreignRev = -1
    this.deviceFailedAt = null
    this.slotTaken = false
    this.slotted = []
  }

  /** The draft without an owner that this page leaves: its last words are
   * put on this device if they are not there yet, as its own. */
  private leaveAsItWas(left: DraftRecord) {
    const stored = this.storedRev === left.rev && this.safeRev >= left.rev
    if (left.rev === 0 || stored) {
      this.release(left.localId)
      return
    }
    this.onlyHere = left
    const inSlot = this.safeRev >= left.rev || this.keepLeft()
    if (inSlot) this.onlyHere = null
    void this.inTurn(async () => {
      const answered = this.watchStore()
      try {
        const kept = await storeLeft(left, this.store, this.storage, inSlot)
        if (kept && this.onlyHere === left) this.onlyHere = null
      } finally {
        answered()
        this.unanswered = false
        this.release(left.localId)
        this.onChange()
      }
    })
  }

  /** Puts the words of the draft that this page left in the emergency slot,
   * if this device has them nowhere. Returns whether it has them now. */
  private keepLeft(): boolean {
    if (!this.onlyHere) return true
    if (emergencyWrite(this.onlyHere, this.storage) !== 'written') return false
    this.onlyHere = null
    return true
  }

  /**
   * The writer took back every change: the page is on the draft without an
   * owner again, and their private one goes. Only once the store is seen to
   * hold that draft with these very words: else the private one is the only
   * copy of them (another tab changed or deleted the other), and it is
   * stored. The editor shows the same text, so nothing is put into it.
   */
  private takeBack(start: DraftRecord) {
    const own = this.record
    void this.inTurn(async () => {
      const stored = await this.store.get(start.localId).catch(() => null)
      if (this.record !== own) return
      if (!sameDraft(own, start)) return this.writeDevice()
      if (!stored || stored.ownerId !== null || !sameDraft(stored, start))
        return this.writeDevice()
      this.holdOpen(stored.localId)
      this.standOn(stored)
      this.learn()
      this.startedOn = null
      this.onChange()
      // Another tab's words in it stay, as a private draft.
      const mine = (held: DraftRecord) =>
        !takesFromOwner(held, own) && holdsVersion(own, held)
      clearEmergency(own.localId, this.storage, mine)
      await this.store.remove(own.localId, mine)
      this.release(own.localId)
    })
  }

  /** Where the caret is (kept on this device, never sent, no new
   * revision): written with the next device write, or on its own within a
   * second, and when the page hides or the draft closes. Not on a draft that
   * the signed-in writer only reads: opening it changes nothing. */
  setCaret(caret: DraftCaret) {
    if (this.closed || this.loading || this.gone || this.forgotten) return
    if (this.onlyRead) return
    const now = this.record.caret
    if (
      now &&
      now.pos === caret.pos &&
      now.rev === caret.rev &&
      now.block === caret.block &&
      now.size === caret.size
    )
      return
    this.record.caret = caret
    if (this.caretTimer !== null) this.timers.clearTimeout(this.caretTimer)
    this.caretTimer = this.timers.setTimeout(() => {
      this.caretTimer = null
      void this.writeCaret()
    }, CARET_DELAY_MS)
  }

  /** Writes the caret place alone, on the revision shown, leaving every
   * other field as stored. (Opening checks the place against the words.) */
  private async writeCaret(): Promise<void> {
    const caret = this.record.caret
    if (!caret || this.forgotten || this.onlyRead) return
    if (this.record.awaitsOwner !== undefined) return
    const shown = this.record.rev
    await this.store.update(this.record.localId, (stored) =>
      stored.rev === shown && !takesFromOwner(stored, this.record)
        ? { ...stored, caret }
        : null
    )
  }

  /** The sentence chosen in Read it (kept on this device). `LOST_SHARE_LINE`
   * is no choice of the writer's: the page found the sentence gone, and says
   * so in the draft only where this writer may change it. */
  setShareLine(shareLine: DraftRecord['shareLine']) {
    if (this.closed || this.locked || this.gone) return
    if (this.onlyRead && shareLine?.text === '') return
    this.intoOwnDraft()
    this.record.shareLine = shareLine
    this.record.rev += 1
    this.ownRev = this.record.rev
    this.typedHere = true
    this.storeSoon()
    // The text did not change: the account is asked for nothing new, and
    // the status comes back to Saved at once.
    this.scheduleAccount(0)
    this.onChange()
  }

  /** The writer pressed on a draft without an owner: from now on it is
   * theirs, and waits for its account's answer (`askedToAdd`). */
  private ownWords() {
    if (this.record.ownerId !== null || this.pressedBy === null) return
    if (this.pressedBy !== this.userId) return
    this.record.ownerId = this.pressedBy
    this.record.askedToAdd = true
  }

  /** The writer chose to save this device's draft to their account.
   * When `forAccount` is given (a kept press back from sign-in), the draft is
   * that writer's on this device from now on, marked until the account
   * confirms the create for that exact account (`askedToAdd`); resolves
   * `true` once confirmed, `false` otherwise. */
  addToAccount(): Promise<void>
  addToAccount(options: { forAccount: string }): Promise<boolean>
  async addToAccount(options?: {
    forAccount: string
  }): Promise<void | boolean> {
    if (!options) {
      if (!this.userId || !this.account) return
      if (this.record.ownerId !== null && this.record.ownerId !== this.userId)
        return
      if (this.writersOwn) {
        await this.addToAccount({ forAccount: this.userId })
        return
      }
      // Gone from this device since the desk listed it.
      if (this.record.rev === 0) return
      this.record.ownerId = this.userId
      delete this.record.askedToAdd
      this.record.rev += 1
      this.ownRev = this.record.rev
      this.typedHere = true
      this.askAnew()
      await this.flushDevice()
      this.onChange()
      await this.push()
      return
    }
    const { forAccount } = options
    // A copy of a private draft that is being stored takes another id: the
    // press is for the draft that the page shows then.
    if (this.forking && this.writersOwn) await this.forking.catch(() => {})
    if (!this.userId || !this.account || forAccount !== this.userId)
      return false
    if (this.left) return false
    if (!needsAdding(this.record)) return this.record.ownerId === forAccount
    if (this.record.ownerId !== null && this.record.ownerId !== forAccount)
      return false
    this.pressedBy = forAccount
    if (this.closed || this.held || this.locked || this.gone || this.loading)
      return false
    if (this.record.rev === 0 && !this.record.serverId) return false
    this.ownWords()
    this.noLongerPrivate()
    this.claiming = forAccount
    // What this editor shows, words another tab typed among them: no tab
    // sends a draft that no account has.
    this.foreignRev = -1
    this.askAnew()
    // The slot says whose it is until the store does: the page may end, or
    // the store refuse, before that.
    const given = this.snapshot()
    if (this.store.kind === 'indexeddb') this.toSlot(given)
    await this.flushDevice()
    await this.storeOwner(given)
    this.onChange()
    await this.push()
    if (this.userId !== forAccount || needsAdding(this.record)) {
      // Another account may have added the draft meanwhile: its press and
      // its next save are not this one's to stop.
      if (this.claiming === forAccount) this.claiming = null
      if (!this.syncs) this.cancelAccountTimers()
      this.onChange()
      return false
    }
    // The writer left the page meanwhile: the draft is in the account, and
    // the press does not follow them to another page. Nor does it go on when
    // the draft is an article by now.
    return !this.left && !this.locked
  }

  /** The press on a private draft: from now on it is a draft of this device
   * like any other whose writer asked (`askedToAdd`), under the id that its
   * private one names. The store writes it and takes the private record away
   * in one step; until then that record holds the words. */
  private noLongerPrivate() {
    const was = this.record.localId
    if (!isPrivateId(was)) return
    const localId = draftIdOf(was)
    this.holdOpen(localId)
    this.record = {
      ...this.record,
      localId,
      askedToAdd: true,
      wasPrivate: true,
    }
    // Another tab may have added it before, and written on: what this page
    // shows and that draft lacks is this editor's own to keep.
    this.ownRev = this.record.rev
    this.deleted = this.storedRev === null ? null : 'perhaps'
    this.storedRev = null
    this.release(was)
  }

  /**
   * A press gives the draft to its writer (`given`) with no new words, so
   * with no new version: the stored one says whose it is too. One that
   * another tab typed on meanwhile stays as it is, with these words in it.
   * The slot's copy goes once the store holds what it says.
   */
  private async storeOwner(given: DraftRecord): Promise<void> {
    const mine = this.snapshot()
    const at: { stored: DraftRecord | null } = { stored: null }
    const put = await this.store.update(mine.localId, (stored) => {
      const gives =
        mine.askedToAdd === true &&
        stored.ownerId === null &&
        slotIsLater(mine, stored)
      at.stored = gives ? null : stored
      return gives
        ? { ...stored, ownerId: mine.ownerId, askedToAdd: true }
        : null
    })
    if (this.store.kind !== 'indexeddb') return
    const stored = put ?? at.stored
    if (!stored) return
    clearEmergencyUpTo(this.storage, stored)
    if (
      stored.localId !== given.localId ||
      (stored.ownerId === null && holdsVersion(stored, given))
    )
      clearEmergencyIf(given, this.storage)
  }

  /** The writer left the editor, or the draft is published. True from the
   * moment `close` is called: it stores the last words before the session
   * counts as closed, and an answer may land in between. */
  get left(): boolean {
    return this.closed || this.closing !== null
  }

  /** A press asks the account again, whatever it answered an earlier one. */
  private askAnew() {
    this.accountSignedOut = false
    this.wrongAccount = false
    this.accountTrouble = null
    this.failures = 0
    this.stopped = false
    this.retryIndex = 0
  }

  /** The writer chose to edit the part of the draft the editor can hold;
   * the original stays on this device. */
  async keepEditing(): Promise<void> {
    if (!this.held) return
    this.held = false
    this.notice = null
    this.intoOwnDraft()
    if (!this.record.original) this.record.original = this.record.doc
    this.record.doc = this.editorDoc
    this.record.rev += 1
    this.ownRev = this.record.rev
    this.typedHere = true
    this.onChange()
    await this.flushDevice()
    this.scheduleAccount(0)
  }

  /** Sign-in or sign-out while the draft is open. */
  setAccount(userId: string | null, account: AccountPort | null) {
    if (this.claiming !== null && (userId !== this.claiming || !account))
      this.claiming = null
    // The account that was being asked to add the draft has left: what it
    // still answers changes nothing here. It keeps what it was sent, and the
    // draft stays with its words for whoever may add it next. What it was
    // sent is not what the next account was sent.
    if (userId !== this.userId && needsAdding(this.record)) {
      this.pending = null
      this.sent.clear()
      this.record.sentFingerprints = []
    }
    this.userId = userId
    this.account = account
    // An account's draft opened signed out, with nothing of it here, was
    // not here for no one: signed in now, the account is asked for it.
    if (
      userId &&
      this.gone &&
      unownedAccountCopy(this.record) &&
      this.storedRev === null &&
      this.safeRev === 0
    ) {
      this.gone = false
      this.reconciled = false
      this.loading = true
    }
    // A new sign-in: the account is asked again.
    this.accountSignedOut = false
    this.wrongAccount = false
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
      // The store does not answer: the newest words go to the slot now,
      // not only once the page hides.
      if (this.stalled && this.record.awaitsOwner === undefined)
        this.deviceSlow(this.snapshot())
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
    return this.inTurn(() => this.writeDevice())
  }

  /** Runs `job` once the store has answered what this page asked before. */
  private inTurn(job: () => Promise<void>): Promise<void> {
    const run = this.deviceChain.then(job)
    this.deviceChain = run.catch(() => {})
    return run
  }

  /** While the store owes an answer: past DEVICE_SLOW_MS the words go to the
   * emergency slot. Returns what to call once it has answered. */
  private watchStore(): () => void {
    if (this.store.kind !== 'indexeddb') return () => {}
    const slow = this.timers.setTimeout(() => {
      this.unanswered = true
      this.stalled = true
      // The newest words, not only this write's: the writer may have
      // typed on since and stopped, and nothing else would put those
      // in the slot before the page hides.
      this.deviceSlow(this.snapshot())
    }, DEVICE_SLOW_MS)
    return () => this.timers.clearTimeout(slow)
  }

  private async writeDevice(tries = 0): Promise<void> {
    // A fork storing its copy decides which draft these words go to.
    if (this.forking) await this.forking.catch(() => {})
    if (this.forgotten) return
    // A backup waiting for its writer is never written over.
    if (this.record.awaitsOwner !== undefined) return
    if (this.held && this.storedRev !== null) return
    const snapshot = this.snapshot()
    // Nothing was written, and no draft came from the account: a record of
    // it would open as an empty draft in place of the account's answer.
    if (snapshot.rev === 0) return
    // An account's draft opened signed out: nothing of it is kept here.
    if (unownedAccountCopy(snapshot)) return
    if (this.storedRev === snapshot.rev && this.safeRev >= snapshot.rev) return
    // Later words are built on this version whether or not the write lands:
    // a slot written before it answers (the page hides) names it, so the
    // store's copy of it is an earlier version of the slot's words. A name
    // says what words were built on, never that the version was stored.
    this.record.lineage = extendLineage(this.record.lineage, [
      revEntry(snapshot),
    ])
    const answered = this.watchStore()
    this.writing = revEntry(snapshot)
    let result = await this.store.write(snapshot, this.storedRev)
    // The store holds this very revision with these very words: this
    // editor's own copy, moved in from the emergency slot by another page
    // while this one was away (the back-forward cache). Not a change. (An
    // account's record is not this unowned draft's, whatever its words.)
    const ownCopy = (stored: DraftRecord) =>
      !takesFromOwner(stored, snapshot) &&
      stored.rev === snapshot.rev &&
      fingerprint(stored.title, stored.doc) ===
        fingerprint(snapshot.title, snapshot.doc)
    // Stored before a press gave the draft to its writer: it says so now.
    if (
      !result.ok &&
      result.reason === 'conflict' &&
      ownCopy(result.stored) &&
      result.stored.ownerId !== snapshot.ownerId
    )
      result = await this.store.write(snapshot, result.stored.rev)
    answered()
    // The draft took another id while the store was asked: this answer is
    // about the record it had. Its next write says what is stored of it.
    if (this.record.localId !== snapshot.localId) {
      this.unanswered = false
      this.onChange()
      return
    }
    // Newer words reach the slot until the store confirms the newest
    // revision itself, not only until this write answers.
    this.unanswered = false
    if (!result.ok || this.record.rev <= snapshot.rev) this.stalled = false
    if (
      !result.ok &&
      result.reason === 'conflict' &&
      ownCopy(result.stored) &&
      result.stored.ownerId === snapshot.ownerId
    ) {
      result = { ok: true, record: result.stored }
      // Another tab added this very version: what the account said of it
      // there is true here.
      if (!this.record.serverId && result.record.serverId) {
        this.record.serverId = result.record.serverId
        this.record.syncedRev = result.record.syncedRev
        this.record.baseUpdatedAt = result.record.baseUpdatedAt
        this.record.baseFingerprint = result.record.baseFingerprint
      }
    }
    if (result.ok) {
      if (this.deleted === 'perhaps') this.deleted = result.alone ? 'yes' : null
      this.storedRev = result.record.rev
      if (this.ownRev <= snapshot.rev) this.ownRev = 0
      this.markSafe(snapshot)
      if (
        !this.record.serverId &&
        result.record.serverId &&
        !takesFromOwner(result.record, this.record)
      )
        this.record.serverId = result.record.serverId
      // The account has answered, as another tab of this writer heard. (A
      // copy that was on its way before the press says nothing of it.)
      if (
        result.record.ownerId === this.record.ownerId &&
        !result.record.askedToAdd
      )
        delete this.record.askedToAdd
      // Later words are built on the stored version, which names the
      // versions this page put in the slot before it.
      this.record.lineage = extendLineage(result.record.lineage, [
        revEntry(snapshot),
      ])
      this.slotted = this.slotted.filter(
        (entry) => Number(entry.slice(0, entry.indexOf(':'))) > snapshot.rev
      )
      // The slot is a second copy only while IndexedDB holds the draft; as
      // the only store it is the copy itself.
      if (this.store.kind === 'indexeddb')
        clearEmergencyUpTo(this.storage, result.record)
    } else if (result.reason === 'conflict') {
      // The store holds a version these words were built on (this editor's
      // own, moved in from the slot by another page, say): they go on top
      // of it, in this draft.
      const now = this.snapshot()
      if (
        tries < 3 &&
        result.stored.rev < now.rev &&
        holdsVersion(now, result.stored) &&
        !takesFromOwner(result.stored, now)
      ) {
        this.storedRev = result.stored.rev
        return this.writeDevice(tries + 1)
      }
      // Another tab stored this draft. With nothing of this editor's own
      // missing from that copy (none typed here, or that copy holds these
      // words or was built on them), it is this draft's latest: it is
      // shown. So it is when the editor has closed and another page kept
      // these words as a copy that the writer has deleted since (words an
      // open editor still shows are kept again).
      const nothingOwn = async () =>
        this.ownRev === 0 ||
        (this.closing !== null && (await this.keptAndDeleted()))
      if (!this.pending) {
        if (this.anothers(result.stored)) {
          // Another account's by now: its words are not shown here. Words
          // of this editor's own, or being added to an account, are kept
          // beside it.
          if (this.claiming === null && (await nothingOwn())) return
        } else if (holdsVersion(result.stored, now) || (await nothingOwn())) {
          this.takeStored(result.stored)
          return
        }
      }
      await this.fork('device-changed')
      return
    } else {
      // Refused, so not stored: the version is named from here on as a
      // slot version (or not at all), so a run of refused writes never
      // pushes the stored version out of the names.
      const sent = revEntry(snapshot)
      this.record.lineage = (this.record.lineage ?? []).filter(
        (entry) => entry !== sent
      )
      const slot = this.toSlot(snapshot)
      if (slot === 'written') this.markSafe(snapshot)
      else {
        this.deviceFailedAt = snapshot.rev
        this.slotTaken = slot === 'taken'
      }
    }
    this.onChange()
  }

  /**
   * A device write is not answered: another page of this browser holds the
   * store (one frozen in the back-forward cache, say). The words go to the
   * emergency slot; if it cannot take them the status says they are not
   * saved. The write itself is still awaited.
   */
  private deviceSlow(snapshot: DraftRecord) {
    if (this.safeRev >= snapshot.rev || this.forgotten) return
    const slot = this.toSlot(snapshot)
    if (slot === 'written') {
      this.markSafe(snapshot)
      return
    }
    // The store answers (only slower than the typing): its next write
    // saves these words. Not a failure.
    if (!this.unanswered) return
    this.deviceFailedAt = snapshot.rev
    this.slotTaken = slot === 'taken'
    this.onChange()
  }

  /** Shows the copy another tab stored, which holds everything of this
   * editor's. Its words that the account lacks are that tab's to send. */
  private takeStored(stored: DraftRecord) {
    this.standOn(stored)
    this.foreignRev = stored.rev
    this.learn()
    this.checkOpening(stored.doc)
    this.onReplace(this.editorDoc, this.record.title)
    this.onChange()
  }

  /** The draft in memory is `stored`, as the device has it: nothing of this
   * editor's own is in it. */
  private standOn(stored: DraftRecord) {
    this.record = { ...stored }
    this.based()
    this.storedRev = stored.rev
    this.safeRev = stored.rev
    this.safeSnapshot = {
      rev: stored.rev,
      title: stored.title,
      doc: stored.doc,
    }
    this.deviceFailedAt = null
    this.slotTaken = false
    this.ownRev = 0
  }

  /** Before acting on a change made elsewhere: another tab may have
   * stored a later copy of this draft. */
  private async refreshFromDevice() {
    if (this.pending || this.ownRev !== 0) return
    const stored = await this.store.get(this.record.localId)
    // The writer may have typed while the store was read (a store another
    // page holds answers late): those words are not in that copy.
    if (this.pending || this.ownRev !== 0) return
    if (stored && stored.rev !== this.storedRev && !this.anothers(stored))
      this.takeStored(stored)
  }

  private markSafe(snapshot: DraftRecord) {
    this.slotTaken = false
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

  /** Whether this editor may hold words of its own to keep. */
  private get hasOwnWords(): boolean {
    if (this.held || this.locked || this.gone || this.loading || this.forgotten)
      return false
    if (this.record.awaitsOwner !== undefined) return false
    return this.record.rev !== 0
  }

  /** Puts words the device has not confirmed in the emergency slot, now.
   * Returns whether the latest words are safe on this device. */
  private keepNow(): boolean {
    if (this.safeRev >= this.record.rev) return true
    const snapshot = this.snapshot()
    const slot = this.toSlot(snapshot)
    if (slot === 'taken') this.slotTaken = true
    if (slot !== 'written') return false
    this.markSafe(snapshot)
    return true
  }

  /**
   * The page is being hidden or closed: write the open draft to the
   * emergency slot synchronously, and start the device write on the next
   * task. Returns whether the latest words are safe: on this device, or in
   * the account.
   *
   * The device write never starts here. A page that leaves may be frozen
   * right after this handler (the back-forward cache), and a write it had
   * begun waits for the page to run again: until then it holds the store,
   * and every other page of this browser waits to read a draft. The slot
   * holds the words meanwhile, and the next page to open the store moves
   * them in.
   */
  pageHidden(): boolean {
    const left = this.keepLeft()
    if (!this.hasOwnWords) return left
    const latest = this.record.rev
    const safe = this.keepNow()
    // The account save too: it notes what it sends in the store first.
    if (this.leaveTimer === null)
      this.leaveTimer = this.timers.setTimeout(() => {
        this.leaveTimer = null
        void this.flushDevice().then(() => this.writeCaret())
        if (this.syncs) void this.push()
      }, 0)
    return left && (safe || (this.record.syncedRev ?? -1) >= latest)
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
    // After a sign-in, a session the account said had ended is asked again.
    this.accountSignedOut = false
    this.wrongAccount = false
    if (this.retryTimer !== null) this.timers.clearTimeout(this.retryTimer)
    this.retryTimer = null
    this.retryIndex = 0
    this.failures = 0
    this.stopped = false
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
      // A closed session still records the answer to a save it sent, and
      // sends once more what was typed while that save was on its way.
      if (this.closed && !this.pending && !this.finalPush) return
      if (!this.syncs || this.held || this.locked || this.gone) return
      if (this.loading) return
      if (this.accountSignedOut || this.fault) return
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

      if (!this.pending) {
        if (synced >= snap.rev) return
        if (snap.rev === 0) return
        // Another tab's words: that tab sends them.
        if (snap.rev <= this.foreignRev) return
        if (this.stopped) return
        // A draft this device kept, whose account copy this session has not
        // heard of: its base may be stale (a save that landed before a
        // reload). The account's copy decides first.
        if (this.record.serverId && !this.heard) return
        const fp = fingerprint(snap.title, snap.doc)
        // Nothing the account lacks: the change was not to the text.
        if (
          this.record.serverId &&
          this.record.baseUpdatedAt !== null &&
          fp === this.record.baseFingerprint
        ) {
          await this.confirmed(
            snap.rev,
            fp,
            this.record.baseUpdatedAt,
            this.record.serverId
          )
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
        // An update names its base; without one, the account's copy is
        // read first.
        if (this.record.serverId && this.record.baseUpdatedAt === null) {
          if (await this.findBase()) continue
          return
        }
        const localId = this.record.localId
        const serverId = this.record.serverId
        const base = this.record.baseUpdatedAt
        // Kept before the save goes: after a reload, the account's copy
        // with any text sent since the last confirmed one is known as this
        // device's own save.
        const again = this.sent.has(fp)
        this.sent.add(fp)
        // The newest fifty are kept: a text sent fifty unanswered saves
        // ago (each one a reload while the account could not be reached)
        // is too old to be what lands, and the record stays small.
        while (this.sent.size > MAX_SENT)
          this.sent.delete(this.sent.values().next().value!)
        if (this.closed) this.finalPush = false
        const kept = await this.keepSent(
          localId,
          { rev: snap.rev, words: fp },
          this.record.ownerId ?? this.claiming
        )
        if (this.record.localId !== localId || this.pending) continue
        // Another tab added this draft to another account: these words go to
        // this one as a draft of their own, with a record of their own.
        if (!kept && serverId === null) {
          await this.fork('device-changed')
          continue
        }
        const account = this.account
        if (!account || !this.syncs || this.locked || this.gone) return
        const claiming = needsAdding(this.record) ? this.claiming : null
        const forAccount = this.record.ownerId ?? claiming ?? undefined
        let byRow!: (result: SaveResult) => void
        const viaRow = new Promise<SaveResult>((resolve) => (byRow = resolve))
        const sent = account.save({
          localId,
          id: serverId,
          baseUpdatedAt: serverId ? base : null,
          clientId: serverId || !isLocalId(localId) ? null : localId,
          title: accountTitle(snap.title),
          content: snap.doc,
          ...(forAccount !== undefined ? { forAccount } : {}),
        })
        const pending: Pending = {
          promise: Promise.race([sent, viaRow]),
          rev: snap.rev,
          fingerprint: fp,
          forLocalId: localId,
          create: serverId === null,
          claiming,
          again,
          byRow,
          since: this.now(),
        }
        this.pending = pending
        // Still unanswered when it counts as slow: the bar says Saving….
        this.timers.setTimeout(() => {
          if (this.pending === pending && !this.closed) this.onChange()
        }, SLOW_SAVE_MS)
        // An answer that arrives after a timeout is applied straight away.
        const wake = () => {
          if (this.pending === pending && !this.pushing) void this.push()
        }
        pending.promise.then(wake, wake)
        if (this.accountTrouble === null) this.onChange()
      }

      const pending = this.pending
      const outcome = await this.within(pending.promise)
      if (this.pending !== pending) continue
      if (outcome.kind === 'timeout') {
        if (pending.claiming !== null && needsAdding(this.record)) {
          this.claiming = null
          this.pending = null
          this.onChange()
          return
        }
        this.accountTrouble = 'offline'
        this.onChange()
        this.scheduleRetry()
        return
      }
      this.pending = null
      if (pending.forLocalId !== this.record.localId) continue
      if (outcome.kind === 'error') {
        await this.refused(outcome.error, pending)
        return
      }
      this.retryIndex = 0
      this.failures = 0
      this.accountTrouble = null
      if (pending.create && !outcome.value.created) {
        // An earlier create made the draft this device's id names: it may
        // hold that create's words, or a change made since. These are not
        // in it. Its copy says what is. Sent for the first time, these
        // words never reached it (another tab of this draft made it), so
        // they are not taken as sent: words of this device's it lacks are
        // kept.
        const id = outcome.value.id
        if (!pending.again) this.sent.delete(pending.fingerprint)
        const sent = [...this.sent]
        let claimedBy: string | null = null
        if (needsAdding(this.record) && pending.claiming !== null) {
          claimedBy = pending.claiming
          this.record.ownerId = pending.claiming
          delete this.record.askedToAdd
          if (this.claiming === pending.claiming) this.claiming = null
        }
        this.record.serverId = id
        this.record.baseUpdatedAt = null
        this.record.sentFingerprints = sent
        this.heard = true
        const sending = { rev: pending.rev, words: pending.fingerprint }
        await this.told(claimedBy, (r, mine) =>
          createdIn(r, mine, sending, id, sent, claimedBy)
        )
        this.onChange()
        continue
      }
      if (pending.create && this.deleted === 'yes')
        this.notice = { kind: 'deleted' }
      this.deleted = null
      await this.confirmed(
        pending.rev,
        pending.fingerprint,
        outcome.value.updatedAt,
        outcome.value.id,
        pending.claiming
      )
    }
  }

  /**
   * Reads the account's copy to learn the base for the next update. False
   * when nothing may be sent now: the copy changed elsewhere (both are
   * kept), is gone, is published, or could not be read (tried later).
   */
  private async findBase(): Promise<boolean> {
    const read = this.account?.readRow
    const id = this.record.serverId
    if (!read || !id) {
      this.accountTrouble = 'failed'
      this.onChange()
      return false
    }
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
      await this.publishedElsewhere()
      return false
    }
    // An answer older than the base this editor holds: read again later.
    if (this.olderThanBase(row)) {
      this.scheduleRetry()
      return false
    }
    const fp = fingerprint(row.title, row.content)
    // The account's copy holds these very words, or a version they were
    // built on (another tab made the draft from it, say): nothing made
    // elsewhere is in it, and these words go on top of it.
    const builtHere =
      fp === fingerprint(this.record.title, this.record.doc) ||
      builtOn(this.record, fp)
    if (!builtHere && !this.ownRow(row, fp)) {
      // Changed somewhere else, or an older article made from this draft's
      // id. Nothing shows that it was built on these words: that they were
      // sent does not prove that they arrived, and words that are in one
      // version only may be new there or taken out here. Both are kept.
      await this.fork('account-changed')
      return false
    }
    const updatedAt = row.updatedAt
    this.heard = true
    this.record.baseFingerprint = fp
    this.record.baseUpdatedAt = updatedAt
    this.sent.clear()
    this.record.sentFingerprints = []
    const mine = this.snapshot()
    await this.store.update(this.record.localId, (r) =>
      basedIn(r, mine, fp, updatedAt, true)
    )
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

  private async confirmed(
    rev: number,
    fp: string,
    updatedAt: number,
    id: string,
    claimedBy: string | null = null
  ) {
    this.heard = true
    this.sent.clear()
    let claimOwner: string | null = null
    if (needsAdding(this.record) && claimedBy !== null) {
      claimOwner = claimedBy
      this.record.ownerId = claimedBy
      delete this.record.askedToAdd
      if (this.claiming === claimedBy) this.claiming = null
    }
    this.record.serverId = id
    this.record.syncedRev = Math.max(this.record.syncedRev ?? 0, rev)
    this.record.baseFingerprint = fp
    this.record.baseUpdatedAt = updatedAt
    this.record.sentFingerprints = []
    await this.saved({ rev, words: fp }, { id, updatedAt }, claimOwner)
    this.onChange()
  }

  /** The account holds `version` of this draft: told to the record here. */
  private async saved(
    version: Version,
    row: { id: string; updatedAt: number },
    claimOwner: string | null = null
  ): Promise<void> {
    await this.told(claimOwner, (r, mine) =>
      savedIn(r, mine, version, row, claimOwner)
    )
  }

  /**
   * Writes what the account said on the record here. An answer that gives a
   * draft without an owner to `claimOwner` gives it this editor's words
   * only. When another tab has typed on the record since, nobody has said
   * whose those words are: the draft stays without an owner, with every
   * word, and this editor shows it. The next press adds what it shows, to
   * the article the account has made. Words that the writer typed here
   * meanwhile are theirs: they are kept beside that draft (`writeDevice`).
   */
  private async told(
    claimOwner: string | null,
    write: (stored: DraftRecord, mine: DraftRecord) => DraftRecord | null
  ): Promise<void> {
    const mine = this.snapshot()
    // One answer for each version held: with no database the slot can hold
    // another tab's beside this editor's. A second account's version says
    // nothing about this draft.
    const othersWords: boolean[] = []
    await this.store.update(this.record.localId, (stored) => {
      const others =
        claimOwner !== null &&
        stored.ownerId === null &&
        !holdsVersion(mine, stored) &&
        revEntry(stored) !== this.writing
      if (stored.ownerId === null || stored.ownerId === mine.ownerId)
        othersWords.push(others)
      return others ? null : write(stored, mine)
    })
    if (!othersWords.length || othersWords.includes(false)) return
    if (this.ownRev !== 0) this.record.askedToAdd = true
    else this.record.ownerId = null
    this.record.serverId = null
    this.record.syncedRev = null
    this.record.baseFingerprint = null
    this.record.baseUpdatedAt = null
    await this.refreshFromDevice()
  }

  /**
   * An update refused as stale: the account's copy decides. When it holds
   * the very text sent (another desk or tab sent the same waiting words
   * first), that text is saved. A failed read is tried again later; any
   * other text means a change made elsewhere: both are kept.
   */
  private async changedElsewhere(pending: Pending): Promise<void> {
    const read = this.account?.readRow
    const id = this.record.serverId
    let row: AccountRow | null = null
    if (read && id) {
      try {
        row = await read(id)
      } catch {
        this.accountTrouble = 'failed'
        this.onChange()
        this.scheduleRetry()
        return
      }
    }
    if (this.record.serverId !== id) return
    if (row && !row.published) {
      const fp = fingerprint(row.title, row.content)
      if (fp === pending.fingerprint) {
        await this.confirmed(pending.rev, fp, row.updatedAt, row.id)
        this.scheduleAccount(0)
        return
      }
      if (this.sent.has(fp) || builtSinceBase(this.record, fp)) {
        // Another of this device's texts landed first (the desk, another
        // tab), or a version these words were built on: it is the base,
        // and these words go again on top of it.
        this.record.baseFingerprint = fp
        this.record.baseUpdatedAt = row.updatedAt
        const mine = this.snapshot()
        await this.store.update(this.record.localId, (r) =>
          basedIn(r, mine, fp, row.updatedAt, false)
        )
        this.scheduleAccount(0)
        return
      }
    }
    if (row?.published) {
      await this.publishedElsewhere()
      return
    }
    await this.fork(row ? 'account-changed' : 'account-gone')
  }

  private async refused(error: unknown, pending: Pending) {
    if (pending.claiming !== null && needsAdding(this.record))
      this.claiming = null
    if (error instanceof WrongAccountError) {
      // Another account is signed in now: stop, keep the words on this
      // device, no retry loop.
      this.wrongAccount = true
      if (!needsAdding(this.record)) this.accountSignedOut = true
      this.cancelAccountTimers()
      this.onChange()
      return
    }
    if (error instanceof DraftChangedError) {
      await this.changedElsewhere(pending)
      return
    }
    if (error instanceof DraftGoneError) {
      await this.fork('account-gone')
      return
    }
    if (error instanceof DraftLockedError) {
      // A save, or a create whose device id made a draft that is
      // published now.
      await this.publishedElsewhere()
      return
    }
    if (error instanceof DraftRefusedError) {
      // Kept on this device; the editor says why. The next change tries.
      this.limitOver = error.limit
      this.onChange()
      return
    }
    if (error instanceof SignedOutError) {
      // Nothing is sent until the writer signs in again; the editor says so.
      this.accountSignedOut = true
      this.cancelAccountTimers()
      this.onChange()
      return
    }
    if (error instanceof SaveFaultError) {
      // A fault in this code: never sent again from this page. The words
      // stay on this device; one line for whoever looks, with no words.
      if (!this.fault)
        console.error(
          `Write: the account refused a save as malformed (${error.code}). The draft is kept on this device.`
        )
      this.fault = error.code
      this.cancelAccountTimers()
      this.onChange()
      return
    }
    this.accountTrouble = 'failed'
    this.failures++
    if (this.failures >= MAX_FAILURES || needsAdding(this.record))
      this.stopped = true
    else this.scheduleRetry()
    this.onChange()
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
    // A draft on this device belongs to the account that wrote it (or to
    // nobody, written signed out). Another account's answer, even "no such
    // draft for me", never reads, forks or removes it: it stays as it is
    // for its writer.
    // It is not reconciled either: when its writer signs in in this tab,
    // their account's first copy is heard as a first copy.
    if (this.ownedByAnother) {
      if (this.loading) {
        this.loading = false
        this.onChange()
      }
      return
    }
    this.rowTrouble = false
    // An account's draft opened with nothing of it here, and found not
    // there: that answer can be one given before a sign-in on this page.
    // Nothing is stored or typed, so the account's row, when it comes, is
    // still its first copy.
    if (
      this.gone &&
      row &&
      unownedAccountCopy(this.record) &&
      this.storedRev === null
    ) {
      this.gone = false
      this.reconciled = false
    }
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
      await this.publishedElsewhere()
      return
    }
    // A copy older than one this editor has already heard or been answered
    // with arrived late: the account's time for a draft only moves forward,
    // so it is never a change made somewhere else, and never shown over the
    // writer's words.
    if (this.olderThanBase(row)) return
    const fp = fingerprint(row.title, row.content)
    const pending = this.pending
    if (pending && fp === pending.fingerprint && !pending.create) {
      // This editor's save landed; its answer may still be on the way.
      pending.byRow({ id: row.id, updatedAt: row.updatedAt, created: false })
      return
    }
    if (this.ownRow(row, fp)) {
      await this.knownRow(row, fp)
      return
    }
    // A version these words were built on (another tab sent it): nothing
    // made elsewhere is in it, and these words go on top of it.
    if (builtSinceBase(this.record, fp)) {
      await this.knownRow(row, fp)
      if (this.dirty) this.scheduleAccount(0)
      return
    }
    // A change made somewhere else.
    if (this.dirty) {
      await this.fork('account-changed')
      return
    }
    // Another tab may hold a later copy (it may have made this change).
    await this.refreshFromDevice()
    // The writer typed while the device was read: both are kept.
    if (this.dirty) {
      await this.fork('account-changed')
      return
    }
    // The copy read has heard a later answer than this one, which says
    // nothing new.
    if (this.olderThanBase(row)) return
    if (this.ownRow(row, fp)) {
      await this.knownRow(row, fp)
      return
    }
    // Another tab's words the account lacks: that tab decides.
    if (hasUnsyncedWords(this.record)) return
    await this.adopt(row)
  }

  /**
   * The account holds text this device sent or started from: nothing made
   * elsewhere is in it, so it is the base for the next update (only a later
   * copy moves the base). When it is exactly the words here (another tab
   * sent them), they are saved.
   */
  private async knownRow(row: AccountRow, fp: string) {
    if (row.updatedAt <= (this.record.baseUpdatedAt ?? -Infinity)) return
    this.record.baseFingerprint = fp
    this.record.baseUpdatedAt = row.updatedAt
    if (fp !== fingerprint(this.record.title, this.record.doc)) return
    this.record.syncedRev = this.record.rev
    this.sent.clear()
    this.record.sentFingerprints = []
    await this.saved({ rev: this.record.rev, words: fp }, row)
    this.onChange()
  }

  /**
   * The account says the article is published (in another tab, on another
   * device, or here before a reload). Words this device holds that it
   * lacks become a draft of their own, and the writer is told; otherwise
   * the editor shows it published. Either way nothing is sent again.
   */
  private async publishedElsewhere() {
    // A record opened from the account alone (rev 0) holds no words of
    // its own, whatever its synced mark says.
    const unsynced = this.record.rev > 0 && hasUnsyncedWords(this.record)
    if (
      (this.pending === null && !unsynced) ||
      (await this.nothingUnsent()) ||
      (await this.publishedHere())
    ) {
      this.locked = true
      this.onChange()
      return
    }
    await this.fork('published')
  }

  /**
   * This browser published the draft that this page was adding, and the
   * article has exactly the words here: nothing of them is missing there. The
   * page is on that article, and the draft made at the press goes.
   */
  private async publishedHere(): Promise<boolean> {
    const id = this.record.serverId
      ? null
      : publishedAs(this.record.localId, this.storage)
    const row = id && (await this.account?.readRow?.(id).catch(() => null))
    if (!row || !row.published) return false
    const words = fingerprint(this.record.title, this.record.doc)
    if (fingerprint(row.title, row.content) !== words) return false
    this.locked = true
    this.record.serverId = row.id
    this.record.syncedRev = this.record.rev
    delete this.record.askedToAdd
    const mine = this.snapshot()
    await this.store.remove(
      mine.localId,
      (stored) => holdsVersion(mine, stored) && !takesFromOwner(stored, mine)
    )
    await this.store.remove(privateIdOf(mine.localId), (held) =>
      tookThePlaceOf(mine, held)
    )
    clearEmergencyUpTo(this.storage, mine)
    this.storedRev = null
    return true
  }

  /**
   * A page that changed nothing shows a stored version of the draft. Its
   * words may still lack the account's confirmation that this device's
   * record has: the page has nothing of its own the article may lack when
   * that record is gone (its words were confirmed or kept), or holds these
   * words and none the account has not confirmed. Words stored here and
   * never sent are not in the article, whoever typed them: they are kept.
   */
  private async nothingUnsent(): Promise<boolean> {
    if (this.typedHere || this.storedRev !== this.record.rev) return false
    let stored: DraftRecord | null
    try {
      stored = await this.store.get(this.record.localId)
    } catch {
      return false
    }
    if (this.typedHere || this.storedRev !== this.record.rev) return false
    return (
      stored === null ||
      (!takesFromOwner(stored, this.record) &&
        !hasUnsyncedWords(stored) &&
        holdsVersion(stored, this.record))
    )
  }

  /**
   * The account's copy could not be read (an account error). Not the same
   * as "the account has no such draft": nothing is forked or hidden, and
   * the screen says the copy could not be read.
   */
  accountUnreadable() {
    this.rowTrouble = true
    this.onChange()
  }

  /**
   * No account copy can be read (signed out): the device copy shows as it
   * is; a draft with no device copy is not here.
   */
  accountUnknown() {
    if (this.reconciled) return
    this.reconciled = true
    // Signed out, whose backup it is cannot be known.
    if (this.record.awaitsOwner !== undefined) this.backupHidden = true
    if (this.storedRev === null && this.safeRev === 0 && this.record.serverId)
      this.gone = true
    this.loading = false
    this.onChange()
  }

  /** Words this editor has that the account has not confirmed (another
   * tab's are that tab's). */
  private get dirty(): boolean {
    return (
      this.pending !== null ||
      ((this.record.syncedRev ?? -1) < this.record.rev &&
        this.record.rev > this.foreignRev)
    )
  }

  private async reconcile(row: AccountRow | null) {
    if (this.record.awaitsOwner !== undefined) {
      // The earlier editor's backup is shown only to the article's writer.
      if (!row || !this.userId || row.authorId !== this.userId) {
        this.backupHidden = true
        return
      }
      await this.claimBackup(this.userId)
    }
    const stored = this.storedRev !== null || this.safeRev > 0
    if (!row) {
      if (stored && this.record.serverId && hasWords(this.record)) {
        this.loading = false
        await this.fork('account-gone')
      } else if (!stored) {
        this.gone = true
      }
      return
    }
    if (row.published) {
      if (stored && hasUnsyncedWords(this.record)) {
        this.loading = false
        await this.publishedElsewhere()
        return
      }
      this.locked = true
      this.record.title = editorTitle(row.title)
      this.editorDoc =
        editorVersion(row.content ?? EMPTY_DOC, this.sources) ?? EMPTY_DOC
      return
    }
    // The first copy heard can be a late answer too: older than the base
    // this device already has from a newer answer. It says nothing new.
    if (stored && this.olderThanBase(row)) {
      this.heard = true
      return
    }
    this.heard = true
    const fpRow = fingerprint(row.title, row.content)
    // The account's last confirmed text, or one this device sent since
    // (its answer may never have arrived).
    const ours = this.ownRow(row, fpRow)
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
    if (this.record.baseFingerprint === LEGACY_BASE) {
      await this.reconcileBackup(row, fpRow)
      return
    }
    const fpRecord = fingerprint(this.record.title, this.record.doc)
    if (fpRecord === fpRow || ours || builtSinceBase(this.record, fpRow)) {
      // The account holds this device's words, or the text its changes
      // started from, or a later version they were built on (another tab
      // sent it): then the device's are newer and are sent.
      if (fpRecord === fpRow) this.record.syncedRev = this.record.rev
      this.record.baseFingerprint = fpRow
      this.record.baseUpdatedAt = row.updatedAt
      const synced = fpRecord === fpRow
      // A copy with one of the texts sent confirms it; the base text alone
      // confirms none of them (they may still land: a desk sending them).
      const confirms = synced || this.sent.has(fpRow)
      if (confirms) {
        this.sent.clear()
        this.record.sentFingerprints = []
      }
      if (synced) {
        await this.saved({ rev: this.record.rev, words: fpRow }, row)
        return
      }
      const mine = this.snapshot()
      await this.store.update(this.record.localId, (r) =>
        basedIn(r, mine, fpRow, row.updatedAt, confirms)
      )
      this.scheduleAccount(0)
      return
    }
    if (!hasUnsyncedWords(this.record)) {
      await this.adopt(row)
      return
    }
    await this.fork('account-changed')
  }

  /**
   * The earlier editor's backup against the account's copy: compared by
   * every field. Words the account lacks become a draft of their own on
   * this device; fields this editor does not show (notes, tags, excerpt,
   * cover) stay on this device with the record. The record joins the
   * signed-in writer's account only when the account's copy is theirs and
   * the backup's words are all in it.
   */
  private async reconcileBackup(row: AccountRow, fpRow: string) {
    const record = this.record
    const unsaved = backupHoldsUnsavedWords(
      {
        title: record.title,
        content: record.doc,
        ...record.kept,
        savedAt: record.savedAt,
      },
      { ...row, ...row.kept }
    )
    const sameWords = fingerprint(record.title, record.doc) === fpRow
    if (!sameWords && unsaved) {
      await this.fork('account-changed')
      return
    }
    const onlyHere = keptOnlyHere(record.kept, row.kept)
    if (onlyHere) record.kept = onlyHere
    else delete record.kept
    if (row.authorId === this.userId) record.ownerId = row.authorId
    if (!sameWords) {
      await this.adopt(row)
      return
    }
    record.syncedRev = record.rev
    record.baseFingerprint = fpRow
    record.baseUpdatedAt = row.updatedAt
    const { ownerId, kept } = record
    const shown = revEntry(record)
    await this.store.update(record.localId, (r) => {
      if (revEntry(r) !== shown || takesFromOwner(r, record)) return null
      const next: DraftRecord = {
        ...r,
        ownerId,
        syncedRev: r.rev,
        baseFingerprint: fpRow,
        baseUpdatedAt: row.updatedAt,
      }
      if (kept) next.kept = kept
      else delete next.kept
      return next
    })
    this.onChange()
  }

  /** Whether these very words went to the emergency slot from this page
   * and another page took them in from there, and no copy of them is
   * left: the writer deleted it, and they are not kept again. */
  private async keptAndDeleted(): Promise<boolean> {
    const entry = revEntry(this.record)
    if (!this.slotted.includes(entry)) return false
    const inSlot = emergencyCopies(this.storage).some(
      (held) => held.localId === this.record.localId && revEntry(held) === entry
    )
    if (inSlot) return false
    const records = await this.store.list().catch(() => null)
    if (!records) return false
    const words = fingerprint(forkTitle(this.record.title), this.record.doc)
    return !records.some(
      (r) =>
        r.localId !== this.record.localId &&
        r.ownerId === this.record.ownerId &&
        fingerprint(r.title, r.doc) === words
    )
  }

  /** Takes this device's record of the draft when this page has nothing
   * unstored and that record is a later version built on these words. */
  private async laterStoredTaken(): Promise<boolean> {
    const unstored = () =>
      this.ownRev !== 0 || this.pending !== null || this.storedRev === null
    if (unstored()) return false
    const stored = await this.store.get(this.record.localId).catch(() => null)
    if (unstored() || this.closed || !stored) return false
    if (stored.rev <= this.record.rev || !holdsVersion(stored, this.record))
      return false
    if (this.anothers(stored)) return false
    this.takeStored(stored)
    return true
  }

  /** Shows the account's newer text; nothing here was unsaved. The editor
   * shows it before anything else happens, so typing goes on top of it. */
  private async adopt(row: AccountRow) {
    const fp = fingerprint(row.title, row.content)
    this.sent.clear()
    this.record.title = editorTitle(row.title)
    this.record.doc = row.content ?? EMPTY_DOC
    this.record.rev += 1
    this.record.syncedRev = this.record.rev
    this.record.baseFingerprint = fp
    this.record.baseUpdatedAt = row.updatedAt
    this.record.sentFingerprints = []
    this.editorDoc = this.record.doc
    this.checkOpening(this.record.doc)
    this.onReplace(this.editorDoc, this.record.title)
    this.onChange()
    await this.flushDevice()
  }

  /**
   * Rule for opening: hold a document the editor would cut short. The
   * reader's sanitiser shows what the editor keeps; past the reading limits
   * it cannot say, and the editor's own parse decides (`editorParsed`).
   */
  /** The account says the backup's article is this writer's: theirs now. */
  private async claimBackup(userId: string) {
    const article = this.record.awaitsOwner
    this.record.ownerId = userId
    delete this.record.awaitsOwner
    await this.store.update(this.record.localId, (stored) => {
      // Only the backup shown here, still waiting for the same article.
      if (article === undefined || stored.awaitsOwner !== article) return null
      const mine: DraftRecord = { ...stored, ownerId: userId }
      delete mine.awaitsOwner
      return mine
    })
    this.editorDoc = this.record.doc
    this.checkOpening(this.record.doc)
  }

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
    reason: 'account-changed' | 'device-changed' | 'account-gone' | 'published'
  ) {
    // One fork at a time: a second reason found while the first stores its
    // copy (a late device write and an account change, say) is about the
    // draft this editor has left; its words are in that copy.
    if (this.forking) {
      await this.forking
      return
    }
    const run = (async () => {
      // A page whose words are all stored has nothing of its own to keep
      // when this device's record of the draft is a later version built
      // on them (another tab typed on): it shows that version, and that
      // tab's words meet the account's.
      if (reason === 'account-changed' && (await this.laterStoredTaken()))
        return
      await this.forkNow(reason)
    })()
    this.forking = run
    try {
      await run
    } finally {
      this.forking = null
    }
  }

  private async forkNow(
    reason: 'account-changed' | 'device-changed' | 'account-gone' | 'published'
  ) {
    const old = this.record
    // The versions the copy's words were built on, this page's slot
    // versions among them.
    const builtFrom = this.snapshot()
    const kept = reason === 'device-changed'
    // The words this copy takes, as they are now: the writer may type on
    // while it is stored (`change` writes to `old`, see below).
    const startRev = old.rev
    const startTitle = old.title
    const words = fingerprint(old.title, old.doc)
    let copy: DraftRecord = {
      // Kept beside another tab's version: the id recovery would give the
      // same words (the store keeps them once, and never over a record).
      localId: kept ? keptCopyId(old.localId, words) : newLocalId(),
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
    if (old.askedToAdd) copy.askedToAdd = true
    if (old.wasPrivate) copy.wasPrivate = true
    if (old.kept) copy.kept = old.kept
    if (old.original) copy.original = old.original
    this.holdOpen(copy.localId)
    // Kept once: these words kept already (another page moved them in from
    // the slot, or forked them too) are adopted; a copy the writer has
    // changed is never written over. A copy kept already of a version these
    // words were built on, and unchanged since (another tab forked those
    // words, or recovery kept them from the slot), takes them as its next
    // version, not a second copy beside it.
    const held = await this.store
      .keep(copy, old.localId, {
        onto: keptBase(old, builtFrom),
        instead: (record) => tookThePlaceOf(builtFrom, record),
      })
      .catch(() => null)
    const stored = held !== null
    // The writer's first change left this draft while its words were kept:
    // the page is on their own draft, and the copy is a draft beside it.
    if (this.record !== old) {
      this.release(copy.localId)
      return
    }
    if (held && held.localId !== copy.localId) {
      this.holdOpen(held.localId)
      this.release(copy.localId)
    }
    if (held) copy = held
    if (stored) {
      clearPrivatePlaces(builtFrom, this.storage)
      // The slot's copy of these words, under the old id, is kept now: left
      // there, the next page would keep it again, after a delete too. So is
      // an earlier version of them there (this page put it there): the copy
      // holds words built on it.
      // Another account's copy there is not this draft's.
      clearEmergency(
        old.localId,
        this.storage,
        (slot) =>
          !takesFromOwner(slot, builtFrom) &&
          (fingerprint(slot.title, slot.doc) === words ||
            holdsVersion(builtFrom, slot))
      )
      // Any other reason: this device's copy of the old draft goes once its
      // words are kept, if the copy was built on it (another tab's version
      // stays).
      if (!kept && this.storedRev !== null)
        await this.store
          .remove(
            old.localId,
            (stored) =>
              holdsVersion(builtFrom, stored) &&
              !takesFromOwner(stored, builtFrom)
          )
          .catch(() => false)
    }
    this.pending = null
    this.deleted = null
    this.sent.clear()
    this.accountTrouble = null
    this.retryIndex = 0
    this.failures = 0
    this.stopped = false
    this.foreignRev = -1
    // A press while the copy was stored was for these words: the copy is
    // that writer's too.
    if (copy.ownerId === null && old.ownerId !== null) {
      copy.ownerId = old.ownerId
      if (old.askedToAdd) copy.askedToAdd = true
    }
    this.record = copy
    this.surface = copy.localId
    this.based()
    // A copy the account has (the desk sent it): its copy there is read
    // before anything more is sent.
    if (copy.serverId) this.heard = false
    this.editorDoc = copy.doc
    this.storedRev = stored ? copy.rev : null
    this.safeRev = 0
    this.ownRev = stored ? 0 : copy.rev
    if (stored) this.markSafe(copy)
    else {
      const slot = this.toSlot(this.snapshot())
      if (slot === 'written') this.markSafe(copy)
      else {
        this.deviceFailedAt = copy.rev
        this.slotTaken = slot === 'taken'
      }
    }
    // Typed while the copy was stored: the editor shows those words, and
    // they are the copy's next revision.
    if (old.rev !== startRev) {
      this.record = {
        ...this.record,
        title:
          old.title === startTitle ? this.record.title : forkTitle(old.title),
        doc: old.doc,
        rev: this.record.rev + 1,
        savedAt: this.now(),
      }
      this.editorDoc = old.doc
      this.ownRev = this.record.rev
      this.scheduleDevice()
    }
    this.release(old.localId)
    this.notice =
      reason === 'account-gone'
        ? { kind: 'account-gone' }
        : reason === 'published'
          ? { kind: 'published-elsewhere', title: copy.title }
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
    // Its address may be opened again (Back, a reload): it shows the
    // published article, never a new empty draft.
    if (this.record.serverId)
      rememberPublished(this.record.localId, this.record.serverId, this.storage)
    this.cancelAccountTimers()
    if (this.deviceTimer !== null) this.timers.clearTimeout(this.deviceTimer)
    if ((this.record.syncedRev ?? -1) < this.record.rev) {
      this.release()
      return
    }
    const mine = this.snapshot()
    await this.store.remove(
      this.record.localId,
      (stored) => holdsVersion(mine, stored) && !takesFromOwner(stored, mine)
    )
    // Only this editor's own versions: another tab's words of this draft in
    // the slot stay there for recovery to keep.
    clearEmergencyUpTo(this.storage, this.snapshot())
    this.storedRev = null
    this.release()
    this.onChange()
  }

  /**
   * The writer left the editor: store everything, ask the account, and
   * stop. The words the device has not confirmed go to the emergency slot
   * first: no editor listens for the page's end any more, and a load or a
   * closed tab may cut the device write off. Resolves once the device
   * holds the words (not the account). The draft stays marked open in this
   * tab until the last save has settled, so the desk never sends it a
   * second time. Calling it again returns the same promise.
   */
  close(): Promise<void> {
    this.closing ??= (async () => {
      try {
        this.keepLeft()
        if (this.hasOwnWords) this.keepNow()
        await this.flushDevice()
        if (this.caretTimer !== null) {
          this.timers.clearTimeout(this.caretTimer)
          this.caretTimer = null
        }
        await this.writeCaret()
        // Once more after closing: the words typed while a save was on
        // its way go once it is answered. An unconfirmed claim does not start
        // anew after closing.
        this.claiming = null
        this.finalPush = true
        if (this.syncs && !this.held) void this.push()
      } finally {
        this.claiming = null
        this.closed = true
        if (this.deviceTimer !== null)
          this.timers.clearTimeout(this.deviceTimer)
        if (this.leaveTimer !== null) this.timers.clearTimeout(this.leaveTimer)
        if (this.accountTimer !== null)
          this.timers.clearTimeout(this.accountTimer)
        void this.settled().finally(() => this.release())
      }
    })()
    return this.closing
  }
}

/**
 * Sends the signed-in writer's drafts whose words reached this device but
 * not the account (a tab closed before its save went out), each after
 * reading the account's copy so nothing made elsewhere is overwritten.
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
      !needsAdding(r) &&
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

/** Clears the emergency slot once the stored record holds its words:
 * its own, or an earlier version it names. A later revision, another tab's
 * version of the draft, or another account's copy, stays. The places of the
 * private draft it was go the same way. */
function clearEmergencyUpTo(storage: Storage | null, stored: DraftRecord) {
  clearPrivatePlaces(stored, storage)
  clearEmergency(
    stored.localId,
    storage,
    (held) => holdsVersion(stored, held) && !takesFromOwner(held, stored)
  )
}
