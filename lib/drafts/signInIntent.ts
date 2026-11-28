/**
 * The intent Write hands the sign-in sheet when Publish is pressed signed
 * out: what the sheet shows, and what the page takes back after sign-in.
 *
 * The same shape and checks as the sign-in package's `publishIntent`
 * (`lib/auth/intent.ts`, not in this tree yet). Once that package is here,
 * re-export its builder from this file, resume with its
 * `useResumedIntent('publish')`, and delete `lib/drafts/publishIntent.ts`:
 * one memory of the press, not two.
 */
export type PublishIntent = {
  kind: 'publish'
  /** The editor's address when Publish was pressed (no query). */
  path: string
  /** This device's id for the draft, or its article id. */
  draftId: string
}

const ID = /^[A-Za-z0-9_-]{1,64}$/

/** The intent, or null when its fields are not what the sheet accepts. */
export function publishIntent(fields: {
  path: string
  draftId: string
}): PublishIntent | null {
  const { path, draftId } = fields
  if (!path.startsWith('/') || path.startsWith('//')) return null
  if (!ID.test(draftId)) return null
  return { kind: 'publish', path: path.split(/[?#]/)[0]!, draftId }
}
