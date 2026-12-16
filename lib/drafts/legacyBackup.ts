import type { JSONContent } from '@tiptap/core'
import type { DeviceStore } from './deviceStore'
import {
  LEGACY_BACKUP_KEY,
  editorTitle,
  isServerId,
  localIdForServer,
  newLocalId,
  type DraftRecord,
  type KeptFields,
} from './record'

/**
 * The single backup slot the earlier editor kept in localStorage
 * (`quilltip_draft_backup`). On first open it moves into the device store
 * as one draft, and the old key is removed only once that write is stored.
 */
export type LegacyBackup = {
  title: string
  content: JSONContent
  excerpt?: string
  tags?: string[]
  coverImage?: string
  writerNotes?: string
  articleId?: string
  savedAt: number
}

export function parseLegacyBackup(value: unknown): LegacyBackup | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const v = value as Record<string, unknown>
  if (typeof v.title !== 'string' || typeof v.savedAt !== 'number') return null
  const content = v.content as JSONContent | undefined
  if (
    !content ||
    typeof content !== 'object' ||
    typeof content.type !== 'string'
  )
    return null
  const optionalString = (key: string) =>
    v[key] === undefined || typeof v[key] === 'string'
  if (
    !['excerpt', 'coverImage', 'writerNotes', 'articleId'].every(optionalString)
  )
    return null
  if (
    v.tags !== undefined &&
    !(Array.isArray(v.tags) && v.tags.every((t) => typeof t === 'string'))
  )
    return null
  return {
    title: v.title,
    content,
    excerpt: v.excerpt as string | undefined,
    tags: v.tags as string[] | undefined,
    coverImage: v.coverImage as string | undefined,
    writerNotes: v.writerNotes as string | undefined,
    articleId: v.articleId as string | undefined,
    savedAt: v.savedAt,
  }
}

function isEmptyDoc(doc: JSONContent): boolean {
  const nodes = doc.content
  if (!nodes || nodes.length === 0) return true
  if (nodes.length === 1 && nodes[0]?.type === 'paragraph') {
    const inline = nodes[0].content
    if (!inline || inline.length === 0) return true
    return inline.every(
      (node) =>
        node.type === 'text' &&
        typeof node.text === 'string' &&
        node.text.trim() === ''
    )
  }
  return false
}

/** A backup worth keeping: a real title, any metadata, or body text. */
export function hasMeaningfulBackupContent(backup: LegacyBackup): boolean {
  const title = backup.title.trim()
  if (title !== '' && title !== 'Untitled') return true
  if (backup.coverImage?.trim() || backup.excerpt?.trim()) return true
  if ((backup.tags?.length ?? 0) > 0 || backup.writerNotes?.trim()) return true
  return !isEmptyDoc(backup.content)
}

type SnapshotFields = {
  title: string
  content: JSONContent
  excerpt?: string
  tags?: string[]
  coverImage?: string
  writerNotes?: string
}

function normalizeSnapshot(fields: SnapshotFields): string {
  return JSON.stringify({
    title: fields.title.trim() || 'Untitled',
    content: fields.content,
    excerpt: (fields.excerpt ?? '').trim(),
    tags: [...(fields.tags ?? [])].sort(),
    coverImage: (fields.coverImage ?? '').trim(),
    writerNotes: (fields.writerNotes ?? '').trim(),
  })
}

export type AccountDraftSnapshot = {
  title: string
  content?: JSONContent | null
  excerpt?: string
  tags?: string[]
  coverImage?: string
  writerNotes?: string
  updatedAt: number
}

/**
 * The earlier editor's recovery rule, kept: a backup holds words the
 * account lacks unless every field equals the account's and the account
 * saved after the backup was written.
 */
export function backupHoldsUnsavedWords(
  backup: SnapshotFields & { savedAt: number },
  account: AccountDraftSnapshot | null | undefined
): boolean {
  if (!account) return true
  const same =
    normalizeSnapshot(backup) ===
    normalizeSnapshot({
      ...account,
      content: account.content ?? { type: 'doc', content: [] },
    })
  return same ? backup.savedAt > account.updatedAt : true
}

const keptValue = (kept: KeptFields | undefined, key: keyof KeptFields) => {
  const value = kept?.[key]
  if (Array.isArray(value)) return JSON.stringify([...value].sort())
  return (value ?? '').trim()
}

/**
 * The backup's fields (excerpt, tags, cover image, notes) that the
 * account's copy lacks or holds otherwise, or undefined when it has them
 * all. This editor does not edit them, so they stay on this device.
 */
export function keptOnlyHere(
  backup: KeptFields | undefined,
  account: KeptFields | undefined
): KeptFields | undefined {
  if (!backup) return undefined
  const out: KeptFields = {}
  for (const key of ['excerpt', 'tags', 'coverImage', 'writerNotes'] as const) {
    const mine = keptValue(backup, key)
    if (!mine || mine === '[]' || mine === keptValue(account, key)) continue
    ;(out as Record<string, unknown>)[key] = backup[key]
  }
  return Object.keys(out).length ? out : undefined
}

function keptOf(backup: LegacyBackup): KeptFields | undefined {
  const kept: KeptFields = {}
  if (backup.excerpt !== undefined) kept.excerpt = backup.excerpt
  if (backup.tags !== undefined) kept.tags = backup.tags
  if (backup.coverImage !== undefined) kept.coverImage = backup.coverImage
  if (backup.writerNotes !== undefined) kept.writerNotes = backup.writerNotes
  return Object.keys(kept).length ? kept : undefined
}

/** Marks a record that came from the earlier editor's backup, whose base
 * on the account is unknown. */
export const LEGACY_BASE = 'legacy-backup'

/**
 * Moves the old backup into the device store, then removes the old key.
 * Which account wrote it is not known (the old key outlived sign-out), so
 * it waits for its writer (`awaitsOwner`): shown to nobody, and never sent,
 * until the signed-in writer's account shows its article as theirs (the
 * desk's list, or the account's copy when the editor opens it). A backup
 * with no article cannot be told whose it is: it is neither moved nor
 * removed, and nobody is shown it. Returns the new record, or null when
 * nothing was moved.
 */
export async function migrateLegacyBackup(
  store: DeviceStore,
  storage: Storage | null,
  now = Date.now()
): Promise<DraftRecord | null> {
  // With IndexedDB unusable the old key is itself the safer copy.
  if (!storage || store.kind !== 'indexeddb') return null
  let raw: string | null
  try {
    raw = storage.getItem(LEGACY_BACKUP_KEY)
  } catch {
    return null
  }
  if (raw === null) return null
  let backup: LegacyBackup | null = null
  try {
    backup = parseLegacyBackup(JSON.parse(raw))
  } catch {
    backup = null
  }
  const remove = () => {
    try {
      storage.removeItem(LEGACY_BACKUP_KEY)
    } catch {
      // Blocked storage: the key stays and is read again next time.
    }
  }
  if (!backup || !hasMeaningfulBackupContent(backup)) {
    remove()
    return null
  }
  const serverId =
    backup.articleId && isServerId(backup.articleId) ? backup.articleId : null
  // Whose words these are cannot be known: they stay where they are.
  if (!serverId) return null
  // One record per article: when this device already holds one for it,
  // the backup becomes a draft of its own rather than replacing it.
  const taken = await store.get(localIdForServer(serverId))
  const record: DraftRecord = {
    localId: taken ? newLocalId() : localIdForServer(serverId),
    serverId: taken ? null : serverId,
    ownerId: null,
    awaitsOwner: serverId,
    title: editorTitle(backup.title),
    doc: backup.content,
    rev: 1,
    baseUpdatedAt: null,
    baseFingerprint: taken ? null : LEGACY_BASE,
    shareLine: null,
    savedAt: Number.isFinite(backup.savedAt) ? backup.savedAt : now,
    syncedRev: null,
  }
  const kept = keptOf(backup)
  if (kept) record.kept = kept
  const result = await store.write(record, null)
  if (!result.ok) return null
  remove()
  return result.record
}
