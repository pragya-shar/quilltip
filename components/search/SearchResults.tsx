import { LIBRARY_NAME, LIBRARY_PATH } from '@/lib/library/credit'
import { directionOf } from '@/lib/text/direction'
import { AppLink } from '@/system/components/AppLink'
import { Avatar } from '@/system/components/Avatar'
import { Heading } from '@/system/components/Heading'
import { MetaDot } from '@/system/components/MetaDot'
import { LibraryFound } from './LibraryFound'
import type { SearchFound } from './types'

/**
 * What a query found: writers first (at most three), then articles, then
 * texts of the Quilltip Library. The heading of the writers or the articles
 * shows only when there is another kind; alone, their rows speak for
 * themselves. Stored text is React text, isolated and set in
 * its own direction.
 */
export function SearchResults({ q, found }: { q: string; found: SearchFound }) {
  const { writers, articles } = found
  // Null, or no answer from an older backend: the Library is not open.
  const library = found.library ?? []
  // A backend still building its index may miss what it has: never say
  // "Nothing for" then.
  const none = writers.length === 0 && articles.length === 0
  if (none && library.length === 0 && found.incomplete)
    return (
      <div className="qt-search__none">
        <Heading level={2} variant="title">
          Search is not ready yet.
        </Heading>
        <p>
          It is still learning the writers and articles here. Try again soon.
        </p>
      </div>
    )
  if (none && library.length === 0)
    return (
      <div className="qt-search__none">
        <Heading level={2} variant="title">
          Nothing for “<bdi>{q}</bdi>”.
        </Heading>
        <p>Try a writer’s name, or a word from a title.</p>
        {found.library ? (
          <p>
            <AppLink href={LIBRARY_PATH} className="qt-search__more">
              {`From the ${LIBRARY_NAME}`}
            </AppLink>
          </p>
        ) : null}
      </div>
    )
  const both =
    [writers, articles, library].filter((kind) => kind.length > 0).length > 1
  return (
    <>
      {writers.length > 0 ? (
        <section
          aria-labelledby="search-writers"
          className="qt-search__section"
        >
          <Heading
            level={2}
            variant="section"
            id="search-writers"
            className={both ? undefined : 'qt-visually-hidden'}
          >
            Writers
          </Heading>
          <ul className="qt-search__list">
            {writers.map((writer) => (
              <li
                key={writer.username}
                className="qt-search__item qt-search__writer"
              >
                <Avatar name={writer.name} size={42} decorative />
                <span className="qt-search__who">
                  <AppLink
                    href={writer.href}
                    className="qt-search__link qt-search__name"
                    dir={directionOf(writer.name)}
                  >
                    {writer.name}
                  </AppLink>
                  <span className="qt-search__handle">
                    @<bdi>{writer.username}</bdi>
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {articles.length > 0 ? (
        <section
          aria-labelledby="search-articles"
          className="qt-search__section"
        >
          <Heading
            level={2}
            variant="section"
            id="search-articles"
            className={both ? undefined : 'qt-visually-hidden'}
          >
            Articles
          </Heading>
          <ul className="qt-search__list">
            {articles.map((result) => (
              <li key={result.articleId} className="qt-search__item">
                <Heading level={3} variant="title" className="qt-search__title">
                  <span
                    className="qt-search__clamp"
                    dir={directionOf(result.title)}
                  >
                    {result.title}
                  </span>
                </Heading>
                {result.first ? (
                  <p
                    className="qt-search__first"
                    data-match={result.href.includes('#w-') ? '' : undefined}
                    dir={directionOf(result.first)}
                  >
                    {result.first}
                  </p>
                ) : null}
                <p className="qt-search__meta">
                  <Avatar name={result.writer.name} size={24} decorative />
                  <span className="qt-search__by">
                    <bdi>{result.writer.name}</bdi>
                    <MetaDot />
                    {result.readMinutes} min
                  </span>
                  {/* The article, as on Today: its box covers the row, so a
                      tap anywhere opens it. */}
                  <AppLink
                    href={result.href}
                    className="qt-search__link qt-search__read"
                    aria-label={`Read more: ${result.title}`}
                  >
                    Read more
                  </AppLink>
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {library.length > 0 ? <LibraryFound texts={library} /> : null}
    </>
  )
}
