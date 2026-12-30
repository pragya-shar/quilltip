import type { ChosenSentence } from './shareLine'
import type { JSONContent } from '@tiptap/core'

/**
 * A draft as this device keeps it. The device copy is the writer's safety
 * net: every change reaches it within a moment of typing, before the
 * account is asked to save it, and it is removed only once the account
 * holds the same revision.
 */
export type DraftRecord = {
  /** This device's id for the draft: `l-<uuid>`, or `s-<articleId>` for a
   * draft first opened from the account. Never changes. Or `p-<uuid>`, a
   * private draft: what a signed-in writer wrote on a draft of this browser
   * that has no account. It is that writer's alone, in no account, and sent
   * to none: the press that adds it gives it its `l-` id (`draftIdOf`). A
   * page of an earlier version does not read a `p-` record at all. */
  localId: string
  /** The article id once the account has the draft. */
  serverId: string | null
  /** The account the words belong to; null for a draft written signed out. */
  ownerId: string | null
  /** The writer in `ownerId` pressed Publish signed out and signed in, and
   * their account has not said yet that it took the draft. From that press
   * on the words are theirs on this device; the account is not sent them
   * again without a press (`needsAdding`). It goes with that account's
   * answer. A page of an earlier version does not know it, and takes the
   * draft as that writer's own. */
  askedToAdd?: true
  /** It was a private draft until its writer pressed: they wrote it signed
   * in. Its private record goes once this one holds its words. */
  wasPrivate?: true
  title: string
  doc: JSONContent
  /** Rises with every change written here. */
  rev: number
  /** The account's `updatedAt` this draft's changes started from. */
  baseUpdatedAt: number | null
  /** Fingerprint of the account's title and body this draft started from. */
  baseFingerprint: string | null
  /** The sentence chosen in Read it, kept with its place when repeated. */
  shareLine: ChosenSentence | null
  /** When this device last wrote the record (ms). */
  savedAt: number
  /** The `rev` the account last confirmed. */
  syncedRev: number | null
  /** The document as stored, when opening it here would have dropped part
   * of it; kept on this device and never sent. */
  original?: JSONContent
  /** Fields of the earlier editor's backup (excerpt, tags, cover image,
   * notes) that the account may lack. This editor neither shows nor sends
   * them, so they stay on this device, and the record with them. */
  kept?: KeptFields
  /** Fingerprints of every text sent to the account since the last one
   * it confirmed. After a reload they tell this device's own saves (any of
   * them may have landed) from a change made elsewhere. */
  sentFingerprints?: string[]
  /** The earlier editor's backup, whose writer is not known (its key
   * outlived sign-out): the article it was written for. Shown to nobody,
   * and never sent, until the signed-in writer's account shows that article
   * as theirs; it is then theirs (`ownerId`) and this mark goes. */
  awaitsOwner?: string
  /** Where the caret was when the writer last left, on this device only
   * (never sent): put back when the draft opens here again. */
  caret?: DraftCaret
  /** Earlier versions these words were built on (`revEntry`), oldest
   * first, at most `MAX_LINEAGE`: the store adds the version each write
   * replaces, and a writer adds each version it sends to the device or
   * puts in the emergency slot. A name says only that these words were
   * built on that version, never that the version was stored. */
  lineage?: string[]
}

/** A caret place: the position, the top-level block it was in, and the
 * record's revision and the document's size it was measured in. */
export type DraftCaret = {
  rev: number
  pos: number
  block: number
  size: number
}

export type KeptFields = {
  excerpt?: string
  tags?: string[]
  coverImage?: string
  writerNotes?: string
}

export const DRAFTS_DB = 'quilltip-drafts'
export const DRAFTS_STORE = 'drafts'
export const DRAFTS_DB_VERSION = 1
/** The open draft, written synchronously when the page hides: an
 * IndexedDB transaction started then may not finish on iOS. */
export const EMERGENCY_KEY = 'quilltip:draft-emergency:v1'
/** Before a draft's id: a place of that draft's own, for when the first one
 * holds another draft's unsaved words. */
export const OWN_EMERGENCY_KEY = `${EMERGENCY_KEY}:`
/** The single backup slot of the editor this one replaced. */
export const LEGACY_BACKUP_KEY = 'quilltip_draft_backup'

export const EMPTY_DOC: JSONContent = { type: 'doc', content: [] }

const LOCAL_ID =
  /^l-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const PRIVATE_ID =
  /^p-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const SERVER_LOCAL_ID = /^s-[a-z0-9]{1,64}$/
const SERVER_ID = /^[a-z0-9]{1,64}$/

/** A fresh id for a draft that exists only here. */
export function newLocalId(): string {
  return `l-${crypto.randomUUID()}`
}

export function isLocalId(value: string): boolean {
  return LOCAL_ID.test(value)
}

/** A private draft's id (`DraftRecord.localId`). */
export function isPrivateId(value: string): boolean {
  return PRIVATE_ID.test(value)
}

/** The id a private draft has from the press that adds it. One per private
 * draft, so that two tabs adding it add one draft; as new as the private id
 * itself, which no account was ever told. */
export function draftIdOf(privateId: string): string {
  return privateId.replace(/^p-/, 'l-')
}

/** The id of the private draft that `localId` was added from. */
export function privateIdOf(localId: string): string {
  return localId.replace(/^l-/, 'p-')
}

/** A fresh id for a copy of the draft `localId`: a private one's copy is
 * private too. */
export function newIdLike(localId: string): string {
  const fresh = newLocalId()
  return isPrivateId(localId) ? privateIdOf(fresh) : fresh
}

/** Whether a page may name this draft in its address (`/write/<id>`): one
 * that only this device has. */
export function isDeviceId(value: string): boolean {
  return isLocalId(value) || isPrivateId(value)
}

/** An article id as the account writes them (lower-case letters, digits). */
export function isServerId(value: string): boolean {
  return SERVER_ID.test(value)
}

/** The local id of a draft first seen from the account: one per article,
 * so two tabs opening it share one record. */
export function localIdForServer(serverId: string): string {
  return `s-${serverId}`
}

export function isRecordId(value: string): boolean {
  return (
    LOCAL_ID.test(value) ||
    PRIVATE_ID.test(value) ||
    SERVER_LOCAL_ID.test(value)
  )
}

/** Whether the signed-in writer (`userId`, null signed out) may see this
 * record: their own, or one written on this browser signed out. An earlier
 * editor's backup waits for its writer and is shown to nobody. */
export function visibleTo(record: DraftRecord, userId: string | null): boolean {
  if (record.awaitsOwner !== undefined) return false
  if (unownedAccountCopy(record)) return false
  return record.ownerId === null || record.ownerId === userId
}

/** Whether no account is known to have this draft or to be sending it: it
 * was written signed out, it is a private draft, or its writer's account has
 * not answered the press that adds it. It goes to an account only by a
 * press. */
export function needsAdding(record: DraftRecord): boolean {
  return (
    record.ownerId === null ||
    record.askedToAdd === true ||
    isPrivateId(record.localId)
  )
}

/** Whether its writer wrote this draft signed in, and no account is known to
 * have it: a private draft, or one whose press has no answer yet. */
export function writersOwn(record: DraftRecord): boolean {
  return (
    isPrivateId(record.localId) ||
    (record.wasPrivate === true && needsAdding(record))
  )
}

/**
 * A copy of an account's draft that no account made: its address opened
 * signed out. The account's words are only the account's, so such a copy
 * is never written, opened, shown or sent; the editor asks for sign-in
 * instead. One that earlier versions stored is moved as the store opens
 * (lib/drafts/deviceStore.ts `asDeviceDraft`). (An earlier editor's backup
 * names its article too, and waits for its writer: not this.)
 */
export function unownedAccountCopy(record: DraftRecord): boolean {
  return (
    record.serverId !== null &&
    record.ownerId === null &&
    record.awaitsOwner === undefined
  )
}

/**
 * Whether two records under one local id are two drafts: of two accounts, or
 * of two articles. Two tabs can add one draft to two accounts. Neither's
 * words, facts or copies then stand for the other's, even when the words are
 * the same.
 */
export function twoDrafts(a: DraftRecord, b: DraftRecord): boolean {
  return (
    (a.ownerId !== null && b.ownerId !== null && a.ownerId !== b.ownerId) ||
    (a.serverId !== null && b.serverId !== null && a.serverId !== b.serverId)
  )
}

/**
 * Whether writing `record` over `stored` (or dropping `stored` for it) would
 * take the draft from the account that has it. The account can confirm a
 * draft (its owner and its id there) without a new revision, so another tab
 * that opened it before does not see that by the revision. That tab's words
 * are a version beside it. An earlier editor's backup is its writer's too,
 * though nobody has said yet whose it is.
 */
export function takesFromOwner(
  stored: DraftRecord,
  record: DraftRecord
): boolean {
  return (
    (stored.ownerId !== null && stored.ownerId !== record.ownerId) ||
    (stored.awaitsOwner !== undefined &&
      stored.awaitsOwner !== record.awaitsOwner) ||
    twoDrafts(stored, record)
  )
}

/** Whether the account lacks a change this record holds. */
export function hasUnsyncedWords(record: DraftRecord): boolean {
  return record.syncedRev === null || record.syncedRev < record.rev
}

/**
 * Whether the record holds something that lives only on this device even
 * when the account has every word: an original the editor could not open,
 * a chosen share line, or fields of the earlier editor's backup. Such a
 * record is never removed by housekeeping or sign-out.
 */
export function holdsDeviceOnly(record: DraftRecord): boolean {
  return (
    record.original !== undefined ||
    record.shareLine !== null ||
    record.kept !== undefined
  )
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isNumberOrNull = (value: unknown) =>
  value === null || (typeof value === 'number' && Number.isFinite(value))
const isStringOrNull = (value: unknown) =>
  value === null || typeof value === 'string'

function parseKept(value: unknown): KeptFields | undefined | false {
  if (value === undefined) return undefined
  if (!isObject(value)) return false
  const kept: KeptFields = {}
  if (value.excerpt !== undefined) {
    if (typeof value.excerpt !== 'string') return false
    kept.excerpt = value.excerpt
  }
  if (value.coverImage !== undefined) {
    if (typeof value.coverImage !== 'string') return false
    kept.coverImage = value.coverImage
  }
  if (value.writerNotes !== undefined) {
    if (typeof value.writerNotes !== 'string') return false
    kept.writerNotes = value.writerNotes
  }
  if (value.tags !== undefined) {
    if (
      !Array.isArray(value.tags) ||
      !value.tags.every((t) => typeof t === 'string')
    )
      return false
    kept.tags = value.tags as string[]
  }
  return kept
}

/**
 * A stored value read back as a record, or null when it is not one (a
 * damaged or foreign value). Never throws.
 */
export function parseRecord(value: unknown): DraftRecord | null {
  if (!isObject(value)) return null
  const v = value
  if (typeof v.localId !== 'string' || !isRecordId(v.localId)) return null
  if (!isStringOrNull(v.serverId) || !isStringOrNull(v.ownerId)) return null
  if (typeof v.serverId === 'string' && !isServerId(v.serverId)) return null
  // A private draft is one writer's and in no account.
  if (
    isPrivateId(v.localId) &&
    (v.ownerId === null || v.serverId !== null || v.awaitsOwner !== undefined)
  )
    return null
  if (typeof v.title !== 'string') return null
  if (!isObject(v.doc) || v.doc.type !== 'doc') return null
  if (typeof v.rev !== 'number' || !Number.isInteger(v.rev) || v.rev < 0)
    return null
  if (!isNumberOrNull(v.baseUpdatedAt) || !isNumberOrNull(v.syncedRev))
    return null
  if (v.baseFingerprint !== undefined && !isStringOrNull(v.baseFingerprint))
    return null
  if (typeof v.savedAt !== 'number') return null
  let shareLine: DraftRecord['shareLine'] = null
  if (v.shareLine !== null && v.shareLine !== undefined) {
    if (!isObject(v.shareLine) || typeof v.shareLine.text !== 'string')
      return null
    const { text, startOffset, occurrences } = v.shareLine
    shareLine = { text }
    if (
      typeof startOffset === 'number' &&
      Number.isSafeInteger(startOffset) &&
      startOffset >= 0 &&
      typeof occurrences === 'number' &&
      Number.isSafeInteger(occurrences) &&
      occurrences > 0
    ) {
      shareLine = { text, startOffset, occurrences }
    }
  }
  if (v.original !== undefined && !isObject(v.original)) return null
  if (
    v.awaitsOwner !== undefined &&
    !(typeof v.awaitsOwner === 'string' && isServerId(v.awaitsOwner))
  )
    return null
  const kept = parseKept(v.kept)
  if (kept === false) return null
  // One fingerprint (`sentFingerprint`, first `createFingerprint`): the
  // same fact, as records first kept it.
  const single =
    v.sentFingerprint !== undefined ? v.sentFingerprint : v.createFingerprint
  if (single !== undefined && !isStringOrNull(single)) return null
  if (
    v.sentFingerprints !== undefined &&
    !(
      Array.isArray(v.sentFingerprints) &&
      v.sentFingerprints.every((f) => typeof f === 'string')
    )
  )
    return null
  const sent = [
    ...((v.sentFingerprints as string[] | undefined) ?? []),
    ...(typeof single === 'string' ? [single] : []),
  ]
  const record: DraftRecord = {
    localId: v.localId,
    serverId: v.serverId as string | null,
    ownerId: v.ownerId as string | null,
    title: v.title,
    doc: v.doc as JSONContent,
    rev: v.rev,
    baseUpdatedAt: v.baseUpdatedAt as number | null,
    baseFingerprint: (v.baseFingerprint as string | null | undefined) ?? null,
    shareLine,
    savedAt: v.savedAt,
    syncedRev: v.syncedRev as number | null,
  }
  if (v.original !== undefined) record.original = v.original as JSONContent
  if (kept) record.kept = kept
  if (sent.length) record.sentFingerprints = [...new Set(sent)]
  if (typeof v.awaitsOwner === 'string') record.awaitsOwner = v.awaitsOwner
  // Said only of a writer's draft that has no article yet.
  if (record.ownerId !== null && !record.serverId && !isPrivateId(v.localId)) {
    if (v.askedToAdd === true) record.askedToAdd = true
    if (v.wasPrivate === true) record.wasPrivate = true
  }
  // A caret place that does not read is dropped: it is a convenience.
  const caret = parseCaret(v.caret)
  if (caret) record.caret = caret
  // A lineage that does not read is dropped: without it nothing is taken
  // as an earlier version, so words are kept, never lost.
  if (
    Array.isArray(v.lineage) &&
    v.lineage.every((entry) => typeof entry === 'string')
  )
    record.lineage = (v.lineage as string[]).slice(-MAX_LINEAGE)
  return record
}

function parseCaret(value: unknown): DraftCaret | null {
  if (!isObject(value)) return null
  const whole = (n: unknown): n is number =>
    typeof n === 'number' && Number.isInteger(n) && n >= 0
  const { rev, pos, block, size } = value
  if (!whole(rev) || !whole(pos) || !whole(block) || !whole(size)) return null
  return { rev, pos, block, size }
}

/** JSON with object keys in a fixed order, so equal values print equally. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (isObject(value)) {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

/** Whether two values of a record are equal: the order of an object's keys
 * and a field that is not set do not count. It ends at the first
 * difference, so it is cheap where one letter was typed. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a))
    return (
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => sameValue(item, b[i]))
    )
  if (!isObject(a) || !isObject(b)) return false
  return Object.keys({ ...a, ...b }).every((key) => sameValue(a[key], b[key]))
}

/** Whether two records hold the same draft to the letter: title, document,
 * the sentence chosen, and all that is kept with them on this device. */
export function sameDraft(a: DraftRecord, b: DraftRecord): boolean {
  return (
    a.title === b.title &&
    sameValue(a.shareLine, b.shareLine) &&
    sameValue(a.original, b.original) &&
    sameValue(a.kept, b.kept) &&
    sameValue(a.doc, b.doc)
  )
}

/** The title the account stores for what the writer typed. */
export function accountTitle(title: string): string {
  return title.trim() ? title : 'Untitled'
}

/** The title the editor shows for what the account stores. */
export function editorTitle(stored: string): string {
  return stored.trim().toLowerCase() === 'untitled' ? '' : stored
}

/** 53-bit hash of a string (cyrb53), as 14 hex digits. */
function hash(text: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507)
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507)
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  const n = 4294967296 * (2097151 & h2) + (h1 >>> 0)
  return n.toString(16).padStart(14, '0')
}

/**
 * Identifies a title and body as the account stores them: two drafts with
 * the same fingerprint hold the same words. Used to tell this editor's own
 * saves from a change made somewhere else.
 */
export function fingerprint(title: string, doc: JSONContent | null): string {
  return hash(canonicalJson({ title: accountTitle(title), doc: doc ?? null }))
}

/**
 * The local id of the copy kept for a draft's words (`words`, their
 * fingerprint) beside another version of it. The same draft and words give
 * the same id, so two pages keeping them, or a page and the editor, make
 * one record, not two. A private draft's copy is private too.
 */
export function keptCopyId(localId: string, words: string): string {
  const key = `${localId}|${words}`
  const hex = `${hash(`a|${key}`)}${hash(`b|${key}`)}${hash(`c|${key}`)}`
  const kind = isPrivateId(localId) ? 'p' : 'l'
  return `${kind}-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/** How many earlier versions a record names (`lineage`). */
export const MAX_LINEAGE = 64

/** A version of a draft's words: its revision and their fingerprint. */
export function revEntry(record: {
  rev: number
  title: string
  doc: JSONContent
}): string {
  return `${record.rev}:${fingerprint(record.title, record.doc)}`
}

/** `lineage` with `entries` added at the end, each once, the newest
 * `MAX_LINEAGE` kept. */
export function extendLineage(
  lineage: readonly string[] | undefined,
  entries: readonly string[]
): string[] {
  const out = (lineage ?? []).filter((entry) => !entries.includes(entry))
  for (const entry of entries) if (!out.includes(entry)) out.push(entry)
  return out.slice(-MAX_LINEAGE)
}

/**
 * Whether `record` holds the words of `version` (the same draft): they are
 * its own (the same revision and words), or `record` was built on them (it
 * names `version`, revision and words both). Only then may a copy of
 * `version` (the emergency slot) be dropped for `record`, or written over
 * it when `version` holds `record`; anything else is another tab's words,
 * kept. Naming proves which version is older, never that one was stored.
 */
export function holdsVersion(
  record: DraftRecord,
  version: { rev: number; title: string; doc: JSONContent }
): boolean {
  const entry = revEntry(version)
  return revEntry(record) === entry || (record.lineage ?? []).includes(entry)
}

/**
 * Whether `slot`, a draft's emergency copy, stands before the stored one: it
 * was built on that and is later, or it is that very version and says whose
 * it is, while the store has not heard it (a press gave it to its writer,
 * and the page ended or the store refused).
 */
export function slotIsLater(slot: DraftRecord, stored: DraftRecord): boolean {
  const given = slot.ownerId !== null && stored.ownerId === null
  return (
    (slot.rev > stored.rev || (given && slot.rev === stored.rev)) &&
    holdsVersion(slot, stored) &&
    !takesFromOwner(stored, slot)
  )
}

/** Whether `record`'s words were built on words with fingerprint `fp`
 * (an earlier version it names). */
export function builtOn(record: DraftRecord, fp: string): boolean {
  return (record.lineage ?? []).some(
    (entry) => entry.slice(entry.indexOf(':') + 1) === fp
  )
}

/** The latest revision at which `record` names the words `fp` (-1: it
 * names none). */
function namedAt(record: DraftRecord, fp: string): number {
  let at = -1
  for (const entry of record.lineage ?? []) {
    const colon = entry.indexOf(':')
    if (entry.slice(colon + 1) === fp)
      at = Math.max(at, Number(entry.slice(0, colon)))
  }
  return at
}

/**
 * Whether the words `fp` are a version `record` was built on that is later
 * than the account's copy it last heard (its base), or it heard none: an
 * account copy with those words holds nothing made elsewhere, and the
 * record's words go on top of it. The base itself, or an earlier text put
 * back elsewhere, is not: that is a change made elsewhere.
 */
export function builtSinceBase(record: DraftRecord, fp: string): boolean {
  const at = namedAt(record, fp)
  if (at < 0) return false
  const base = record.baseFingerprint
  if (base === null || base === undefined) return true
  if (base === fp) return false
  const baseAt = namedAt(record, base)
  return baseAt >= 0 && at > baseAt
}

const FORK_SUFFIX = ' (this device)'

/** The title of a copy kept beside another version of the same draft: it
 * says the copy is this device's. */
export function forkTitle(title: string): string {
  const base = title.trim() || 'Untitled'
  return base.endsWith(FORK_SUFFIX) ? base : `${base}${FORK_SUFFIX}`
}
