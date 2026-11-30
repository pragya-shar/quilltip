import { searchHref } from '@/components/search/query'
import type { Redirect } from './types'

/**
 * The today package's redirects. Owned by that package.
 * The reading room (`/articles`) goes to Today, or to search when it
 * carried a query: only the query moves (from `q`, or the reading room's
 * older `search`), normalized; pages, tags and sorts are dropped. The
 * writer introduction (`/demo/write`) goes to the editor.
 */
export const redirects: readonly Redirect[] = [
  {
    from: '/articles',
    to: (url) => {
      // An empty `q` gives way to `search`.
      const q = url.searchParams.get('q') || url.searchParams.get('search')
      const href = searchHref(q ?? '')
      return href === '/search' ? '/' : href
    },
  },
  // A function: `/write` redirects too (its old queries, write.ts), and the
  // table reads a fixed target that is also a `from` as a chain.
  { from: '/demo/write', to: () => '/write' },
]
