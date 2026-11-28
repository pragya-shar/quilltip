/**
 * The intents Write hands the sign-in sheet: Publish pressed signed out
 * (`publish`: "Publish on Quilltip"), and signing in to save a draft the
 * account does not have yet (`draft`: "Save this draft"). What the sheet
 * shows, and what the page takes back after sign-in.
 *
 * The same shapes and checks as the sign-in package's `publishIntent` and
 * `draftIntent` (`lib/auth/intent.ts`, not in this tree yet). Once that
 * package is here, re-export its builders from this file, resume with its
 * `useResumedIntent`, and delete `lib/drafts/publishIntent.ts`: one memory
 * of the press, not two.
 */
export type PublishIntent = {
  kind: 'publish'
  /** The editor's address when Publish was pressed (no query). */
  path: string
  /** This device's id for the draft, or its article id. */
  draftId: string
}

export type DraftIntent = Omit<PublishIntent, 'kind'> & { kind: 'draft' }

const ID = /^[A-Za-z0-9_-]{1,64}$/

function fieldsOf(fields: { path: string; draftId: string }) {
  const { path, draftId } = fields
  if (!path.startsWith('/') || path.startsWith('//')) return null
  if (!ID.test(draftId)) return null
  return { path: path.split(/[?#]/)[0]!, draftId }
}

/** The intent, or null when its fields are not what the sheet accepts. */
export function publishIntent(fields: {
  path: string
  draftId: string
}): PublishIntent | null {
  const checked = fieldsOf(fields)
  return checked && { kind: 'publish', ...checked }
}

/** Signing in to save this draft to the account (null as above). */
export function draftIntent(fields: {
  path: string
  draftId: string
}): DraftIntent | null {
  const checked = fieldsOf(fields)
  return checked && { kind: 'draft', ...checked }
}
