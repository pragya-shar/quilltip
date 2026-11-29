/**
 * A tab tip that was prepared but never accepted (#706): a refused or
 * abandoned submit leaves it `PREPARED`, and the expiry job moves it to
 * `EXPIRED`. It moved no value, so it is not a sent tip: the sent-tip reads
 * (#739) and the tip history (#706) leave it out. One rule, used by code paths
 * (`isUnacceptedTabRow`) and by the query filter in `tipReads.ts`
 * (`notUnacceptedTabRow`), built from the constants below. No imports, so the
 * client can use it too.
 */
export const UNACCEPTED_TAB_CHANNEL = 'tab'
export const UNACCEPTED_TAB_STATUSES = ['PREPARED', 'EXPIRED'] as const

export function isUnacceptedTabRow(row: {
  channel?: string
  status: string
}): boolean {
  return (
    row.channel === UNACCEPTED_TAB_CHANNEL &&
    (UNACCEPTED_TAB_STATUSES as readonly string[]).includes(row.status)
  )
}
