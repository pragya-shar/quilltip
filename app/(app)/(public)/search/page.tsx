import type { Metadata } from 'next'
import '@/components/search/search.css'
import { readSearch } from '@/components/search/data'
import { normalizeQuery } from '@/components/search/query'
import { SearchView } from '@/components/search/SearchView'

// Result pages are not for search engines.
export const metadata: Metadata = {
  title: 'Search',
  robots: { index: false, follow: true },
}

/**
 * Search (`/search?q=…`): server-rendered for the query in the address,
 * complete with no script. The read is bounded (1.5 s); no loading.tsx.
 */
export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const q = normalizeQuery((await searchParams).q)
  return <SearchView data={await readSearch(q)} />
}
