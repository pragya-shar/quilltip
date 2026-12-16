import type { Redirect } from './types'

/**
 * The shelf package's redirects. Owned by that package. The library
 * (`/library`) became the Shelf: saved highlights are its "Lines you kept",
 * and the article it was reading waits under "Reading". Bookmarks are not
 * carried over: the Shelf has no bookmark.
 */
export const redirects: readonly Redirect[] = [
  { from: '/library', to: '/shelf' },
]
