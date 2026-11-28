import type { JSONContent } from '@tiptap/core'
import { firstLine, wordCount } from './documentText'
import { editorTitle, hasUnsyncedWords, type DraftRecord } from './record'

/** A draft as the account lists it today (with its body). */
export type AccountDraft = {
  _id: string
  title: string
  content?: unknown
  updatedAt: number
}

/** One draft on the desk. */
export type DeskDraft = {
  key: string
  href: string
  /** As the editor shows it: empty for an untitled draft. */
  title: string
  firstLine: string
  words: number
  editedAt: number
  serverId: string | null
  localId: string | null
  /** Only this device has it: the account has no copy. */
  onDevice: boolean
  /** Written signed out: on no account yet. */
  ownerless: boolean
  /** This device has words the account lacks. */
  unsynced: boolean
}

function fromRecord(record: DraftRecord): DeskDraft {
  return {
    key: record.serverId ?? record.localId,
    href: `/write/${record.serverId ?? record.localId}`,
    title: record.title,
    firstLine: firstLine(record.doc),
    words: wordCount(record.doc),
    editedAt: record.savedAt,
    serverId: record.serverId,
    localId: record.localId,
    onDevice: !record.serverId,
    ownerless: record.ownerId === null,
    unsynced: hasUnsyncedWords(record),
  }
}

/**
 * The desk's drafts: the account's, with this device's newer words where
 * it has them, and the drafts only this device holds. Only the signed-in
 * writer's records and this browser's own (written signed out) are shown.
 * The most recently edited comes first, then drafts only on this device,
 * then the rest, newest first.
 */
export function deskDrafts(
  account: readonly AccountDraft[] | undefined,
  records: readonly DraftRecord[],
  userId: string | null
): DeskDraft[] {
  const visible = records.filter(
    (r) => r.ownerId === null || r.ownerId === userId
  )
  const byServer = new Map(
    visible.filter((r) => r.serverId).map((r) => [r.serverId!, r])
  )
  const listed = new Set<string>()
  const rows: DeskDraft[] = []
  for (const draft of account ?? []) {
    listed.add(draft._id)
    const record = byServer.get(draft._id)
    if (record && hasUnsyncedWords(record)) {
      rows.push(fromRecord(record))
      continue
    }
    const doc = (draft.content as JSONContent | undefined) ?? null
    rows.push({
      key: draft._id,
      href: `/write/${draft._id}`,
      title: editorTitle(draft.title),
      firstLine: firstLine(doc),
      words: wordCount(doc),
      editedAt: draft.updatedAt,
      serverId: draft._id,
      localId: record?.localId ?? null,
      onDevice: false,
      ownerless: false,
      unsynced: false,
    })
  }
  for (const record of visible) {
    if (record.serverId && listed.has(record.serverId)) continue
    // A record of an article the account no longer lists as a draft: shown
    // only while it holds words the account lacks.
    if (record.serverId && account && !hasUnsyncedWords(record)) continue
    if (record.serverId && !account) {
      // The account's list has not arrived: show this device's copy.
      rows.push(fromRecord(record))
      continue
    }
    if (record.rev === 0) continue
    rows.push({ ...fromRecord(record), onDevice: true })
  }
  const newest = (a: DeskDraft, b: DeskDraft) => b.editedAt - a.editedAt
  rows.sort(newest)
  const [first, ...rest] = rows
  if (!first) return []
  return [
    first,
    ...rest.filter((r) => r.onDevice),
    ...rest.filter((r) => !r.onDevice),
  ]
}
