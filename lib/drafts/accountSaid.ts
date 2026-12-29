import {
  builtSinceBase,
  fingerprint,
  holdsVersion,
  revEntry,
  takesFromOwner,
  type DraftRecord,
} from './record'

/**
 * What the account said, written on this device's record of a draft.
 *
 * The record stored now need not be the version the account spoke of: another
 * tab may have stored other words of the same draft since, under a higher
 * revision or the very same one. Marked as saved, words that were never sent
 * would go at sign-out; given a base they were not built on, they would go
 * over someone's words in the account. So each fact is written only on a
 * version it is true of, and leaving it out is always safe: the words are
 * then compared with the account's copy again.
 *
 * Nothing is written on a record that is another account's by now (another
 * tab added the draft to it first), or that no account has: what one account
 * said is not true of the other's draft.
 *
 * `mine` is the editor's record now, which names every version its words
 * were built on (`lineage`).
 */

/** A version of the words: its revision and their fingerprint. */
export type Version = { rev: number; words: string }

const wordsOf = (record: DraftRecord) => fingerprint(record.title, record.doc)

/** Whether `stored` has the words of `version`, or was built on them. */
function holds(stored: DraftRecord, mine: DraftRecord, version: Version) {
  return (
    wordsOf(stored) === version.words ||
    (stored.lineage ?? []).includes(`${version.rev}:${version.words}`) ||
    // A later version of this editor's own. It does not name words sent
    // while the device refused them.
    (stored.rev > version.rev && holdsVersion(mine, stored))
  )
}

/** Whether `stored` is a draft this editor's account said nothing about:
 * another account's or article's, or one no account has, unless this very
 * answer gives it to `claimOwner`. */
function notTheirs(
  stored: DraftRecord,
  mine: DraftRecord,
  claimOwner?: string | null
): boolean {
  return (
    takesFromOwner(stored, mine) ||
    (stored.ownerId === null &&
      mine.ownerId !== null &&
      mine.ownerId !== claimOwner)
  )
}

/** The account's draft is this one: true of every version of it that is the
 * same writer's, or of an unowned device draft whose first create the account
 * just confirmed (`claimOwner`, writing ownerId and serverId together so no
 * unownedAccountCopy can exist). */
function withArticle(
  stored: DraftRecord,
  mine: DraftRecord,
  id: string,
  claimOwner?: string | null
): DraftRecord {
  if (stored.serverId !== null) return stored
  // Answered: the draft waits for no press any more.
  const { askedToAdd: _answered, ...rest } = stored
  if (stored.ownerId === mine.ownerId) return { ...rest, serverId: id }
  if (claimOwner && stored.ownerId === null && mine.ownerId === claimOwner)
    return { ...rest, ownerId: claimOwner, serverId: id }
  return stored
}

/** `words` are the account's copy at `updatedAt`, which this version's
 * changes start from. An answer older than the one it has says nothing. */
function withBase(
  stored: DraftRecord,
  words: string,
  updatedAt: number
): DraftRecord {
  if (stored.baseUpdatedAt !== null && stored.baseUpdatedAt > updatedAt)
    return stored
  return { ...stored, baseFingerprint: words, baseUpdatedAt: updatedAt }
}

/** The texts this editor sent, kept with the version it is sending. */
export function sentIn(
  stored: DraftRecord,
  mine: DraftRecord,
  sending: Version,
  sent: string[]
): DraftRecord | null {
  if (takesFromOwner(stored, mine)) return null
  return holds(stored, mine, sending)
    ? { ...stored, sentFingerprints: sent }
    : null
}

/** An earlier create had made the draft `id`: its copy there says what it
 * holds, so there is no base yet. */
export function createdIn(
  stored: DraftRecord,
  mine: DraftRecord,
  sending: Version,
  id: string,
  sent: string[],
  claimOwner?: string | null
): DraftRecord | null {
  if (notTheirs(stored, mine, claimOwner)) return null
  const out = withArticle(stored, mine, id, claimOwner)
  return holds(stored, mine, sending)
    ? { ...out, baseUpdatedAt: null, sentFingerprints: sent }
    : out
}

/** The account holds `version`, sent by this editor or shown in it. */
export function savedIn(
  stored: DraftRecord,
  mine: DraftRecord,
  version: Version,
  row: { id: string; updatedAt: number },
  claimOwner?: string | null
): DraftRecord | null {
  if (notTheirs(stored, mine, claimOwner)) return null
  const out = withArticle(stored, mine, row.id, claimOwner)
  if (holds(stored, mine, version))
    return {
      ...withBase(out, version.words, row.updatedAt),
      syncedRev:
        wordsOf(stored) === version.words
          ? stored.rev
          : Math.max(stored.syncedRev ?? 0, version.rev),
      sentFingerprints: [],
    }
  // Earlier words of this editor: the account's were built on them, so it
  // lacks nothing of theirs. They do not start from its copy.
  if (stored.rev < version.rev && holdsVersion(mine, stored))
    return { ...out, syncedRev: stored.rev, sentFingerprints: [] }
  return out
}

/** The account's copy (`words`) is what this editor's changes start from.
 * `confirms`: it is one of the texts sent, so none is on its way now. */
export function basedIn(
  stored: DraftRecord,
  mine: DraftRecord,
  words: string,
  updatedAt: number,
  confirms: boolean
): DraftRecord | null {
  if (notTheirs(stored, mine)) return null
  if (
    revEntry(stored) !== revEntry(mine) &&
    wordsOf(stored) !== words &&
    !builtSinceBase(stored, words)
  )
    return null
  const out = withBase(stored, words, updatedAt)
  return confirms ? { ...out, sentFingerprints: [] } : out
}
