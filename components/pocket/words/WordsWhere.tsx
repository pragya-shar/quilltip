'use client'

import { Skeleton } from '@/system/components/Skeleton'
import { NO_PLACE, usePlace } from './usePlace'

/**
 * Under words that have two lines: which of their places in the article this
 * line is, by the few words before it, or why that is not known.
 */
export function WordsWhere({ receiptId }: { receiptId: string }) {
  const place = usePlace(receiptId)
  if (place === undefined)
    return (
      <p className="qt-words__where" aria-busy="true" aria-label="Loading">
        <Skeleton width="60%" />
      </p>
    )
  if (place?.at === 'here')
    return (
      <p className="qt-words__where">
        {place.after === null ? (
          'The first words of the article'
        ) : (
          <>
            After “<bdi>{place.after}</bdi>”
          </>
        )}
      </p>
    )
  return (
    <p className="qt-words__where">
      {(place && NO_PLACE[place.at]) ??
        'Which place in the article this is did not load.'}
    </p>
  )
}
