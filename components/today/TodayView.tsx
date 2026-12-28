import { Button } from '@/system/components/Button'
import { EmptyState } from '@/system/components/EmptyState'
import { Heading } from '@/system/components/Heading'
import { ReadingUnavailable } from '@/system/components/ReadingUnavailable'
import { TestnetNote } from '@/system/components/TestnetNote'
import { TextLink } from '@/system/components/TextLink'
import { IconButton } from '@/system/components/IconButton'
import { SearchIcon, TodayIcon, YouIcon } from '@/system/icons'
import { LibraryRow } from './LibraryRow'
import { MoreToday } from './MoreToday'
import { OfflineNote } from './OfflineNote'
import { ResumeRows } from './ResumeRows'
import { TodayOpening } from './TodayOpening'
import { READING_PLACE_KEY } from './readingPlace'
import { reserveScript } from './rowsMemory'
import type { TodayData } from './types'
import { SearchAhead } from './SearchAhead'

const RESERVE_SCRIPT = reserveScript(READING_PLACE_KEY)

/**
 * Today: the opening, in the first response, with the rows for a returning
 * person reserved above it. Every part is server HTML except the rows and
 * the offline note, which attach after it without moving it.
 */
export function TodayView({
  data,
  nonce,
  retryHref = '/',
}: {
  data: TodayData
  /** The CSP nonce for the inline reservation script. */
  nonce?: string
  /** This page's URL with its query, for "Try again" (`retryHrefFor`). */
  retryHref?: string
}) {
  const result = data.status === 'ready' ? data.result : null
  const notOffered = result?.notOffered ?? []
  // One article and an open Library: its texts are what else there is to
  // read, so the way there stands right under the opening.
  const libraryNext = !!(
    result?.library &&
    result.opening &&
    result.more.length === 0
  )
  return (
    <div className="qt-page qt-today" data-width="read">
      {/* Before the rows and the opening are parsed: reserve the rows this
          browser will show (Your place for any reader with a stored place,
          Your draft for a held session that showed it last time), so filling
          them later moves nothing. It never runs with scripts off. */}
      <script
        nonce={nonce}
        dangerouslySetInnerHTML={{
          __html:
            notOffered.length > 0
              ? reserveScript(READING_PLACE_KEY, notOffered)
              : RESERVE_SCRIPT,
        }}
      />
      <div className="qt-today__layout">
        <OfflineNote />
        {/* The main column: on a wide page More to read sits beside it. */}
        <div className="qt-today__main">
          {/* Not a <header>: a public page has no banner landmark. */}
          <div className="qt-today__head">
            <div className="qt-today__top">
              <p className="qt-today__wordmark">Quilltip</p>
              <div className="qt-today__tools">
                {/* The way to You, for a browser that holds a session: drawn
                    here and shown before the first paint by the session
                    marker (shell/prePaint.ts), at the left of Search, so it
                    moves nothing. */}
                <IconButton
                  icon={YouIcon}
                  label="You and settings"
                  href="/you"
                  className="qt-today__you"
                />
                <IconButton icon={SearchIcon} label="Search" href="/search" />
                <SearchAhead />
              </div>
            </div>
            <p className="qt-today__intro">
              Writing you can tip, down to the sentence.
            </p>
          </div>
          <ResumeRows notOffered={notOffered} />
          {!result ? (
            <ReadingUnavailable what="Today" retryHref={retryHref} />
          ) : result.opening ? (
            <>
              <TodayOpening article={result.opening} nonce={nonce} />
              {libraryNext ? <LibraryRow /> : null}
            </>
          ) : (
            <>
              {/* EmptyState sets its title in a paragraph; the page's one
              heading stays apart until it can take a level. */}
              <Heading level={1} className="qt-visually-hidden">
                Today
              </Heading>
              <EmptyState
                icon={TodayIcon}
                title="Nothing to read yet."
                body="The first article published here opens Today."
                action={
                  <Button href="/write" variant="primary">
                    Write the first article
                  </Button>
                }
              />
            </>
          )}
        </div>
        {result && result.more.length > 0 ? (
          <MoreToday items={result.more} />
        ) : null}
        {/* Seam for later work: the finite mix of articles and paid lines,
          the Following row and the way into /lines (the "Top lines" row)
          come here, after passage identity and counts exist. Until then
          nothing here leads anywhere. The page stays finite: it ends. */}
        {result?.opening ? (
          <div className="qt-today__end">
            <p>
              {libraryNext
                ? 'You are up to date.'
                : 'You are up to date. New writing arrives through the day.'}
            </p>
            {/* The way to the volunteer form, for a reader who has come to
                the end: never between articles, and not on a page with
                nothing to read. It is not prefetched, so Today loads
                nothing for it. */}
            <TextLink
              href="/contact#volunteer"
              variant="standalone"
              prefetch={false}
            >
              Volunteer for a reading or writing study
            </TextLink>
          </div>
        ) : null}
        {result?.library && !libraryNext ? <LibraryRow /> : null}
        {/* Every state of Today names tipping (the line under the wordmark),
          so every state says once that tips have no cash value. */}
        <TestnetNote className="qt-today__testnet" />
      </div>
    </div>
  )
}
