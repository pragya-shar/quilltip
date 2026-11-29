import type { Metadata } from 'next'
import AppNotFound from '../../../not-found'

// Its own title and noindex in the first HTML: an article that is not here
// says so in its <head> even with no script, not the site default.
export const metadata: Metadata = {
  title: 'Page not found',
  robots: { index: false },
}

export default function ArticleNotFound() {
  return <AppNotFound />
}
