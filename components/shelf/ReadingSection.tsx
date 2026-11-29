'use client'

import { directionOf } from '@/lib/text/direction'
import { AppLink } from '@/system/components/AppLink'
import { Heading } from '@/system/components/Heading'
import { IconButton } from '@/system/components/IconButton'
import { CloseIcon } from '@/system/icons'
import type { ReadingPlace } from './places'
import { dayLabel } from './when'

/**
 * Reading: articles started in this browser and not finished, newest
 * first. Each opens the article, which returns the reader to their
 * sentence; each can be taken off the Shelf.
 */
export function ReadingSection({
  places,
  now,
  onRemove,
}: {
  places: ReadingPlace[]
  now: number
  onRemove: (place: ReadingPlace) => void
}) {
  return (
    <section className="qt-shelf__section" aria-labelledby="shelf-reading">
      <Heading level={2} variant="section" id="shelf-reading">
        Reading
      </Heading>
      {places.length === 0 ? (
        <p className="qt-shelf__empty">
          Articles you start reading wait here at your sentence.
        </p>
      ) : (
        <ul className="qt-shelf__list">
          {places.map((place) => {
            const percent = Math.round(place.percent * 100)
            return (
              <li key={place.articleId} className="qt-shelf__item">
                <div className="qt-shelf__row">
                  <span
                    className="qt-shelf__title"
                    dir={directionOf(place.title)}
                  >
                    {place.title}
                  </span>
                  {place.sentence ? (
                    <span
                      className="qt-shelf__quote"
                      dir={directionOf(place.sentence)}
                    >
                      “{place.sentence}”
                    </span>
                  ) : null}
                  <span className="qt-shelf__progress" aria-hidden="true">
                    <span style={{ inlineSize: `${percent}%` }} />
                  </span>
                  <span className="qt-shelf__foot">
                    <span className="qt-shelf__meta">
                      {percent}% read
                      <span aria-hidden="true"> · </span>
                      <span className="qt-visually-hidden">, </span>
                      left {dayLabel(place.updatedAt, now).toLowerCase()}
                    </span>
                    {/* The article at the reader's sentence. Its box covers
                        the row, so a tap anywhere opens it. */}
                    <AppLink
                      href={place.href}
                      className="qt-shelf__read"
                      aria-label={`Read more: ${place.title}`}
                    >
                      Read more
                    </AppLink>
                  </span>
                </div>
                <IconButton
                  icon={CloseIcon}
                  label={`Remove ${place.title} from your Shelf`}
                  onClick={() => onRemove(place)}
                  className="qt-shelf__remove"
                />
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
