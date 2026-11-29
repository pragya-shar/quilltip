import { directionOf } from '@/lib/text/direction'
import { Avatar } from '@/system/components/Avatar'
import { Heading } from '@/system/components/Heading'
import { ReadingUnavailable } from '@/system/components/ReadingUnavailable'
import { PushedHeader } from '@/shell/PushedHeader'
import { PushedScreen } from '@/shell/PushedScreen'
import { AppLink } from '@/system/components/AppLink'
import { SearchForm } from './SearchForm'
import type { SearchData } from './data'
import { searchHref } from './query'

/**
 * Search (`/search?q=…`), a pushed screen: the field, then articles that
 * match, best match first. Server HTML for a given query; with no script
 * the form is a plain GET. The query is shown only as text.
 */
export function SearchView({ data }: { data: SearchData }) {
  const q = data.status === 'empty' ? '' : data.q
  return (
    <PushedScreen>
      <div className="qt-page qt-search" data-width="read">
        <PushedHeader fallbackHref="/" backLabel="Back to Today" />
        <Heading level={1} variant="title" className="qt-visually-hidden">
          {q ? `Search: ${q}` : 'Search'}
        </Heading>
        <SearchForm q={q} />
        {data.status === 'empty' ? (
          <p className="qt-search__hint">
            Search articles by a word from the title or the text.
          </p>
        ) : data.status === 'unreachable' ? (
          <ReadingUnavailable
            what="Search"
            retryHref={searchHref(data.q)}
            headingLevel={2}
          />
        ) : data.results.length === 0 ? (
          <div className="qt-search__none">
            <Heading level={2} variant="title">
              {`Nothing for “${data.q}”.`}
            </Heading>
            <p>Try a word from an article’s title, or a word you remember.</p>
          </div>
        ) : (
          <section aria-labelledby="search-articles">
            <Heading level={2} variant="section" id="search-articles">
              Articles
            </Heading>
            <ul className="qt-search__list">
              {data.results.map((result) => (
                <li key={result.articleId} className="qt-search__item">
                  <Heading
                    level={3}
                    variant="title"
                    className="qt-search__title"
                  >
                    <AppLink
                      href={result.href}
                      className="qt-search__link"
                      dir={directionOf(result.title)}
                    >
                      {result.title}
                    </AppLink>
                  </Heading>
                  {result.first ? (
                    <p
                      className="qt-search__first"
                      dir={directionOf(result.first)}
                    >
                      {result.first}
                    </p>
                  ) : null}
                  <p className="qt-search__meta">
                    <Avatar name={result.writer.name} size={24} decorative />
                    <span>
                      {result.writer.name}
                      <span aria-hidden="true"> · </span>
                      <span className="qt-visually-hidden">, </span>
                      {result.readMinutes} min
                    </span>
                  </p>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </PushedScreen>
  )
}
