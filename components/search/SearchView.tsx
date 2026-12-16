import { Heading } from '@/system/components/Heading'
import { PushedHeader } from '@/shell/PushedHeader'
import { PushedScreen } from '@/shell/PushedScreen'
import { SearchLive } from './SearchLive'
import type { SearchData } from './types'

/**
 * Search (`/search?q=…`), a pushed screen: one field over writers and
 * articles. Server HTML for the query in the address; results then follow
 * the field as it is typed. With no script the form is a plain GET.
 */
export function SearchView({ data }: { data: SearchData }) {
  return (
    <PushedScreen>
      <div className="qt-page qt-search" data-width="read">
        <PushedHeader fallbackHref="/" backLabel="Back to Today" />
        <Heading level={1} variant="title" className="qt-visually-hidden">
          Search
        </Heading>
        <SearchLive initial={data} />
      </div>
    </PushedScreen>
  )
}
