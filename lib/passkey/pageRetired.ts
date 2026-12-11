/**
 * A page that another account's session retired (lib/auth/accountMove.ts),
 * whose full load the person refused, makes no passkey: it asks for no
 * challenge and opens no system sheet (`createCeremony`'s `retired`). Its
 * code, shaped as a server refusal, and the one line the screens say.
 */
export const PAGE_RETIRED = 'PAGE_RETIRED'

export const PAGE_RETIRED_WORDS =
  'This page is signed out. Load it again to go on.'

/** Whether the page's Convex client is retired (`GatedConvexClient`). Read
 * as a field, so no account code loads with the screen. */
export const clientRetired = (client: unknown): boolean =>
  (client as { retired?: boolean } | null | undefined)?.retired === true
