/**
 * Read-only check: would the new editor open each stored draft without
 * losing words or media? With `--published`, also: what would the reading
 * view do to each published article (show it unchanged, drop formatting it
 * never shows, lose words or media, or refuse it)? It reads a local export
 * of the `articles` table and reports counts and ids only (no titles, no
 * text). It never connects to a deployment; getting the export is a
 * separate step.
 *
 *   bun scripts/write/check-old-drafts.ts <export> --storage-origin <origin> [--published]
 *
 * <export>: a JSON array, or JSON lines (one document per line), of
 * article documents, for example the output of
 * `npx convex data articles --format jsonLines --limit 100000`, or
 * `articles/documents.jsonl` from a snapshot export.
 * --storage-origin: the deployment's storage origin
 * (`https://<name>.convex.cloud`); pictures stored elsewhere are counted.
 */
import { readFileSync } from 'node:fs'
import type { JSONContent } from '@tiptap/core'
import {
  READING_NODES,
  READING_NODE_ALIASES,
  safeImageSrc,
  youtubeId,
  type ReadingSources,
} from '@/lib/tiptap/sanitizeReadingDoc'
import { documentSignature } from '@/lib/drafts/documentText'
import { editorVersion } from '@/lib/drafts/session'
import { canonicalJson } from '@/lib/drafts/record'

export type DraftVerdict =
  | { kind: 'unchanged' }
  /** Only formatting the reader never shows goes (alignment, a code
   * language, a heading level); every word and picture stays. */
  | { kind: 'formatting-only' }
  /** Words or media would go: the editor opens it read-only. */
  | { kind: 'held'; reasons: string[] }

/** Why opening would lose something, by walking the stored document. */
function reasonsFor(doc: unknown, sources: ReadingSources): string[] {
  const reasons = new Set<string>()
  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 400) return
    const n = node as JSONContent
    const type = typeof n.type === 'string' ? n.type : ''
    const known =
      Object.hasOwn(READING_NODES, type) ||
      Object.hasOwn(READING_NODE_ALIASES, type)
    if (type && type !== 'doc' && !known) reasons.add(`node "${type}"`)
    if (type === 'image' || type === 'resizableImage') {
      const src = n.attrs?.src
      if (typeof src === 'string' && src.trim().startsWith('data:'))
        reasons.add('picture stored as data')
      else if (!safeImageSrc(src, sources))
        reasons.add('picture from another host')
    }
    if (type === 'youtube' && !youtubeId(n.attrs?.src))
      reasons.add('video address not recognised')
    if (Array.isArray(n.content))
      for (const child of n.content) walk(child, depth + 1)
  }
  walk(doc, 0)
  return [...reasons]
}

export function verdictFor(
  content: unknown,
  sources: ReadingSources
): DraftVerdict {
  const stored = (content ?? { type: 'doc', content: [] }) as JSONContent
  const version = editorVersion(stored, sources)
  if (version === null)
    return {
      kind: 'held',
      reasons: ['past the reading limits', ...reasonsFor(stored, sources)],
    }
  if (documentSignature(version) !== documentSignature(stored)) {
    const reasons = reasonsFor(stored, sources)
    return {
      kind: 'held',
      reasons: reasons.length ? reasons : ['words in a place the editor drops'],
    }
  }
  return canonicalJson(version) === canonicalJson(stored)
    ? { kind: 'unchanged' }
    : { kind: 'formatting-only' }
}

export type ReadingVerdict =
  | { kind: 'unchanged' }
  /** Shown with every word and picture; only what the reader never
   * shows goes (alignment, a code language, a heading level, a video's
   * address rebuilt from its id). */
  | { kind: 'formatting-only'; notes: string[] }
  /** Shown, but words or media go. */
  | { kind: 'loses'; reasons: string[] }
  /** Not shown at all: the page says the article is not available. */
  | { kind: 'refused'; reasons: string[] }

/** What changes that keep every word, worth counting on their own. */
function formattingNotes(stored: JSONContent): string[] {
  const notes = new Set<string>()
  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 400) return
    const n = node as JSONContent
    if (n.type === 'youtube') notes.add('video address rebuilt from its id')
    if (n.type === 'image') notes.add('picture node renamed')
    if (n.type === 'heading') {
      const level = n.attrs?.level
      if (level !== 2 && level !== 3 && level !== 4)
        notes.add(`heading level ${String(level)} read as 2`)
    }
    if (Array.isArray(n.content))
      for (const child of n.content) walk(child, depth + 1)
  }
  walk(stored, 0)
  return [...notes]
}

/** What the reading view does to a published article. */
export function readingVerdictFor(
  content: unknown,
  sources: ReadingSources
): ReadingVerdict {
  const stored = (content ?? { type: 'doc', content: [] }) as JSONContent
  const version = editorVersion(stored, sources)
  if (version === null)
    return {
      kind: 'refused',
      reasons: ['past the reading limits', ...reasonsFor(stored, sources)],
    }
  if (!version.content?.length)
    return {
      kind: 'refused',
      reasons: ['nothing left to show', ...reasonsFor(stored, sources)],
    }
  if (documentSignature(version) !== documentSignature(stored)) {
    const reasons = reasonsFor(stored, sources)
    return {
      kind: 'loses',
      reasons: reasons.length ? reasons : ['words in a place the reader drops'],
    }
  }
  return canonicalJson(version) === canonicalJson(stored)
    ? { kind: 'unchanged' }
    : { kind: 'formatting-only', notes: formattingNotes(stored) }
}

export type PublishedReport = {
  published: number
  unchanged: number
  formattingOnly: number
  loses: number
  refused: number
  byReason: Record<string, number>
  byNote: Record<string, number>
  ids: { id: string; verdict: ReadingVerdict['kind']; reasons: string[] }[]
}

export function publishedReport(
  rows: Row[],
  sources: ReadingSources
): PublishedReport {
  const out: PublishedReport = {
    published: 0,
    unchanged: 0,
    formattingOnly: 0,
    loses: 0,
    refused: 0,
    byReason: {},
    byNote: {},
    ids: [],
  }
  for (const row of rows) {
    if (!row.published) continue
    out.published++
    const verdict = readingVerdictFor(row.content, sources)
    if (verdict.kind === 'unchanged') {
      out.unchanged++
      continue
    }
    if (verdict.kind === 'formatting-only') {
      out.formattingOnly++
      for (const note of verdict.notes)
        out.byNote[note] = (out.byNote[note] ?? 0) + 1
      continue
    }
    if (verdict.kind === 'loses') out.loses++
    else out.refused++
    out.ids.push({
      id: String(row._id ?? '?'),
      verdict: verdict.kind,
      reasons: verdict.reasons,
    })
    for (const reason of verdict.reasons)
      out.byReason[reason] = (out.byReason[reason] ?? 0) + 1
  }
  return out
}

type Row = { _id?: string; published?: boolean; content?: unknown }

export function readExport(text: string): Row[] {
  const trimmed = text.trim()
  if (!trimmed) return []
  if (trimmed.startsWith('[')) return JSON.parse(trimmed) as Row[]
  return trimmed
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as Row)
}

export type Report = {
  drafts: number
  publishedSkipped: number
  unchanged: number
  formattingOnly: number
  held: number
  byReason: Record<string, number>
  heldIds: { id: string; reasons: string[] }[]
}

export function report(rows: Row[], sources: ReadingSources): Report {
  const out: Report = {
    drafts: 0,
    publishedSkipped: 0,
    unchanged: 0,
    formattingOnly: 0,
    held: 0,
    byReason: {},
    heldIds: [],
  }
  for (const row of rows) {
    if (row.published) {
      out.publishedSkipped++
      continue
    }
    out.drafts++
    const verdict = verdictFor(row.content, sources)
    if (verdict.kind === 'unchanged') out.unchanged++
    else if (verdict.kind === 'formatting-only') out.formattingOnly++
    else {
      out.held++
      out.heldIds.push({ id: String(row._id ?? '?'), reasons: verdict.reasons })
      for (const reason of verdict.reasons)
        out.byReason[reason] = (out.byReason[reason] ?? 0) + 1
    }
  }
  return out
}

function main() {
  const args = process.argv.slice(2)
  const at = args.indexOf('--storage-origin')
  const origin = at >= 0 ? args[at + 1] : undefined
  const published = args.includes('--published')
  const file = args.find(
    (a, i) => !a.startsWith('--') && !(at >= 0 && i === at + 1)
  )
  if (!file || !origin) {
    console.error(
      'Usage: bun scripts/write/check-old-drafts.ts <export> --storage-origin <https://name.convex.cloud> [--published]'
    )
    process.exit(2)
  }
  const sources: ReadingSources = { storageOrigin: new URL(origin).origin }
  const rows = readExport(readFileSync(file, 'utf8'))
  const result = report(rows, sources)
  console.log(
    `Drafts read: ${result.drafts} (published skipped: ${result.publishedSkipped})`
  )
  console.log(`Open unchanged: ${result.unchanged}`)
  console.log(
    `Open with formatting the reader never shows dropped: ${result.formattingOnly}`
  )
  console.log(
    `Held (words or media would go; opened read-only, nothing changed): ${result.held}`
  )
  for (const [reason, count] of Object.entries(result.byReason))
    console.log(`  ${reason}: ${count}`)
  for (const held of result.heldIds)
    console.log(`  ${held.id}: ${held.reasons.join('; ')}`)
  if (!published) return
  const reading = publishedReport(rows, sources)
  console.log('')
  console.log(`Published articles read: ${reading.published}`)
  console.log(`Shown unchanged: ${reading.unchanged}`)
  console.log(
    `Shown with every word and picture, formatting the reader never shows dropped: ${reading.formattingOnly}`
  )
  for (const [note, count] of Object.entries(reading.byNote))
    console.log(`  ${note}: ${count}`)
  console.log(`Shown with words or media lost: ${reading.loses}`)
  console.log(`Not shown (the page says not available): ${reading.refused}`)
  for (const [reason, count] of Object.entries(reading.byReason))
    console.log(`  ${reason}: ${count}`)
  for (const item of reading.ids)
    console.log(`  ${item.id} (${item.verdict}): ${item.reasons.join('; ')}`)
}

if (import.meta.main) main()
