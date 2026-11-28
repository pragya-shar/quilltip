'use client'

import Link from 'next/link'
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
  signedIn,
  now,
  onRemove,
}: {
  view: KeptView
  signedIn: boolean
  now: number
  onRemove: (line: KeptLine) => void
}) {
  return (
    <section className="qt-shelf__section" aria-labelledby="shelf-kept">
      <Heading level={2} variant="section" id="shelf-kept">
        Lines you kept
      </Heading>
      {!signedIn ? (
        <p className="qt-shelf__empty">
          Keeping a line asks you to sign in. Lines you keep land here.
        </p>
      ) : view.status === 'unavailable' ? null : view.status === 'loading' ? (
        <div className="qt-shelf__loading" aria-busy="true">
          <Skeleton shape="block" height="5rem" />
        </div>
      ) : view.items.length === 0 ? (
        <p className="qt-shelf__empty">
          Lines you keep while reading land here.
        </p>
      ) : (
        <ul className="qt-shelf__list">
          {view.items.map((line) => {
            return (
              <li key={line.id} className="qt-shelf__item">
                <Link href={line.href} className="qt-shelf__link">
                  <span className="qt-shelf__line">
                    <PassageMark state="kept">{line.text}</PassageMark>
                  </span>
                  <span className="qt-shelf__meta">
                    {line.writer}
                    <span aria-hidden="true"> · </span>
                    <span className="qt-visually-hidden">, </span>
                    {line.articleTitle}
                    <span aria-hidden="true"> · </span>
                    <span className="qt-visually-hidden">, </span>
                    {dayLabel(line.at, now)}
                  </span>
                </Link>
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
