import type { Redirect } from './types'

/** The write package's redirects. Owned by that package. */
export const redirects: readonly Redirect[] = [
  {
    // The earlier editor's addresses: a draft by query, or the desk.
    from: '/write',
    to: (url) => {
      const id = url.searchParams.get('id') ?? url.searchParams.get('draft')
      if (id) return `/write/${encodeURIComponent(id)}`
      return url.searchParams.has('desk') ? '/write' : null
    },
  },
  // To the desk with no query, which `/write` itself never redirects (a
  // function, because the table's check reads any fixed target that is
  // also a `from` as a chain).
  { from: '/drafts', to: () => '/write' },
  // `/demo/write` is Today's: it removes the writer introduction.
]
