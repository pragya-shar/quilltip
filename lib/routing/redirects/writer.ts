import type { Redirect } from './types'

/**
 * The writer package's redirects. Owned by that package. Reserved words
 * with no page of their own would reach the writer page and read as a
 * missing writer: Today is the home page, and the writer introduction
 * (`/demo`, whose `/demo/write` goes to the editor) is gone.
 */
export const redirects: readonly Redirect[] = [
  { from: '/today', to: '/' },
  { from: '/demo', to: '/' },
]
