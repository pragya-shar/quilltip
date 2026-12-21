/**
 * The signed-in person's row, under "Your place". Today keeps space for one,
 * so a returning person never has more than two rows over the opening. The
 * one notice a writer gets leads: tips they have not seen. Then a writer's
 * thanks the reader has not seen, then an article by a writer they follow,
 * which is nowhere else, then their draft, which Write always shows.
 */
export const OWN_ORDER = ['tips', 'thanks', 'latest', 'draft'] as const
export type OwnKind = (typeof OWN_ORDER)[number]

/** How long the row waits for an answer that would come before the ones
 * already here. Past it, the best of those shows. */
export const OWN_WAIT_MS = 3000

/**
 * Which row fills the one space: `undefined` while it is not decided, `null`
 * when there is none. The first in the order wins, so it waits for the
 * answers before it (until `waited`). A row that shows stays while it has
 * something to say: a later answer never takes its place under a finger.
 */
export function chooseOwn(
  rows: Record<OwnKind, unknown>,
  shown: OwnKind | null | undefined,
  waited: boolean
): OwnKind | null | undefined {
  if (shown && rows[shown]) return shown
  let unknown = false
  for (const kind of OWN_ORDER) {
    if (rows[kind]) return kind
    if (rows[kind] === undefined) {
      if (!waited) return undefined
      unknown = true
    }
  }
  return unknown ? undefined : null
}

/** A row that showed, and the account it was for. */
export type Kept<T> = { account: string; row: T }

/**
 * The tips row stays for the whole visit once it showed, also after Balance
 * showed the tips: taking it away would move the page the person is on. It
 * is gone at the next load of Today. Only for the person it was for. The
 * thanks row stays the same way after it has shown.
 */
export function keptForVisit<T>(
  live: T | null | undefined,
  kept: Kept<T> | null,
  account: string | null | undefined
): T | null | undefined {
  if (live) return live
  return account && kept?.account === account ? kept.row : live
}
