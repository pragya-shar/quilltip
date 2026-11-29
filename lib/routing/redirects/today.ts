import type { Redirect } from './types'

/**
 * The today package's redirects. Owned by that package.
 * The reading room (`/articles`, with any query: `search=`, `q=`, pages,
 * tags) goes to Today; the search surface adds the query redirect when
 * `/search` exists. The writer introduction (`/demo/write`) goes to the
 * editor.
 */
export const redirects: readonly Redirect[] = [
  { from: '/articles', to: '/' },
  // A function: `/write` redirects too (its old queries, write.ts), and the
  // table reads a fixed target that is also a `from` as a chain.
  { from: '/demo/write', to: () => '/write' },
]
