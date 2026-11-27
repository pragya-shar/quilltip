import type { Redirect } from './types'

/**
 * The signin package's redirects. Owned by that package. The older sign-in
 * pages end here; their links (with `returnTo`, `next` or `redirect`) keep
 * working, and /signin reads the same names. A reset link's code travels in
 * the fragment, which a browser keeps across a redirect.
 */
export const redirects: readonly Redirect[] = [
  { from: '/login', to: '/signin', keepQuery: true },
  {
    from: '/register',
    to: (url) => {
      const query = new URLSearchParams(url.search)
      query.set('mode', 'create')
      return `/signin?${query.toString()}`
    },
  },
  { from: '/forgot-password', to: '/signin/reset', keepQuery: true },
  { from: '/reset-password', to: '/signin/reset', keepQuery: true },
]
