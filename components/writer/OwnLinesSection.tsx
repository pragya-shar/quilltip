'use client'

import { usePaginatedQuery } from 'convex/react'
import { api } from '@/convex/_generated/api'
import { Button } from '@/system/components/Button'
import { Heading } from '@/system/components/Heading'
import { toWriterLine } from './lines'
import { LineRows } from './LineRows'

/** Own lines per page in the writer's own view. */
const OWN_LINES_PAGE = 8

/** Every line readers tipped, for the writer, from 1, 8 at a time. */
export function OwnLinesSection() {
  const { results, status, loadMore } = usePaginatedQuery(
    api.writerLines.mine,
    {},
    { initialNumItems: OWN_LINES_PAGE }
  )
  const lines = results.map(toWriterLine)
  return (
    <section className="qt-writer__section" aria-labelledby="writer-lines">
      <Heading level={2} variant="section" id="writer-lines">
        Lines readers tipped
      </Heading>
      {status === 'LoadingFirstPage' ? null : lines.length === 0 ? (
        <p className="qt-writer__fine">
          When readers tip your lines, they show here. Counts update once a day.
        </p>
      ) : (
        <>
          <p className="qt-writer__fine">
            You see every tipped line. Readers see the lines 2 or more people
            tipped. Counts update once a day.
          </p>
          <LineRows lines={lines} />
          {status === 'CanLoadMore' ? (
            <Button variant="quiet" onClick={() => loadMore(OWN_LINES_PAGE)}>
              Show more
            </Button>
          ) : null}
        </>
      )}
    </section>
  )
}
