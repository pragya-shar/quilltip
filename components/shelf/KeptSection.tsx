'use client'

import { directionOf } from '@/lib/text/direction'
import { AppLink } from '@/system/components/AppLink'
import { Button } from '@/system/components/Button'
import { Heading } from '@/system/components/Heading'
import { IconButton } from '@/system/components/IconButton'
import { PassageMark } from '@/system/components/PassageMark'
import { Skeleton } from '@/system/components/Skeleton'
import { CloseIcon } from '@/system/icons'
import type { KeptLine, KeptView } from './types'
import { dayLabel } from './when'

/**
 * Lines you kept: lines kept on the account, newest first, a page at a
 * time. Each opens its article at that line; each can be taken off the
 * Shelf (with Undo). Skeleton rows while the account answers; a failure
 * is said once, above the Shelf's sections.
 */
export function KeptSection({
  view,
  now,
  onRemove,
}: {
  view: KeptView
  now: number
  onRemove: (line: KeptLine) => void
}) {
  // Shown only with rows (or while they load): the empty Shelf speaks for
  // all of them.
  if (view.status === 'ready' && view.items.length === 0) return null
  return (
    <section className="qt-shelf__section" aria-labelledby="shelf-kept">
      <Heading level={2} variant="section" id="shelf-kept">
        Lines you kept
      </Heading>
      {view.status === 'unavailable' ? null : view.status === 'loading' ? (
        <div className="qt-shelf__loading" aria-busy="true">
          <Skeleton shape="block" height="5rem" />
        </div>
      ) : (
        <ul className="qt-shelf__list">
          {view.items.map((line) => {
            return (
              <li key={line.id} className="qt-shelf__item">
                <div className="qt-shelf__row">
                  <span className="qt-shelf__line" dir={directionOf(line.text)}>
                    <PassageMark state="kept">{line.text}</PassageMark>
                  </span>
                  <span className="qt-shelf__foot">
                    <span className="qt-shelf__meta">
                      <bdi>{line.writer}</bdi>
                      <span aria-hidden="true"> · </span>
                      <span className="qt-visually-hidden">, </span>
                      <bdi>{line.articleTitle}</bdi>
                      <span aria-hidden="true"> · </span>
                      <span className="qt-visually-hidden">, </span>
                      {dayLabel(line.at, now)}
                    </span>
                    {/* The article at the kept line. Its box covers the row,
                        so a tap anywhere opens it. */}
                    <AppLink
                      href={line.href}
                      className="qt-shelf__read"
                      aria-label={`Read more: ${line.articleTitle}, at the line you kept`}
                    >
                      Read more
                    </AppLink>
                  </span>
                </div>
                <IconButton
                  icon={CloseIcon}
                  label="Remove this line from your Shelf"
                  onClick={() => onRemove(line)}
                  className="qt-shelf__remove"
                />
              </li>
            )
          })}
        </ul>
      )}
      {view.status === 'ready' && view.canLoadMore ? (
        <p className="qt-shelf__more">
          <Button
            variant="quiet"
            loading={view.loadingMore}
            onClick={() => view.loadMore()}
          >
            Show more kept lines
          </Button>
        </p>
      ) : null}
    </section>
  )
}
