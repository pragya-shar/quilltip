'use client'

import Link from 'next/link'
import { Heading } from '@/system/components/Heading'
import { IconButton } from '@/system/components/IconButton'
import { Notice } from '@/system/components/Notice'
import { PassageMark } from '@/system/components/PassageMark'
import { CloseIcon } from '@/system/icons'
import type { KeptLine, KeptView } from './types'
import { dayLabel } from './when'

/**
 * Lines you kept: lines kept on the account, newest first. Each opens its
 * article at that line; each can be taken off the Shelf (with Undo).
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
      ) : view.status === 'unavailable' ? (
        <Notice tone="failure" title="Your kept lines did not load.">
          They are safe. Try again in a moment.
        </Notice>
      ) : view.status === 'loading' ? null : view.items.length === 0 ? (
        <p className="qt-shelf__empty">
          Lines you keep while reading land here.
        </p>
      ) : (
        <ul className="qt-shelf__list">
          {view.items.map((line) => {
            const body = (
              <>
                <span className="qt-shelf__line">
                  <PassageMark state="kept">{line.text}</PassageMark>
                </span>
                <span className="qt-shelf__meta">
                  {line.writer ?? 'An article that is gone'}
                  <span aria-hidden="true"> · </span>
                  <span className="qt-visually-hidden">, </span>
                  {dayLabel(line.at, now)}
                </span>
              </>
            )
            return (
              <li key={line.id} className="qt-shelf__item">
                {line.href ? (
                  <Link href={line.href} className="qt-shelf__link">
                    {body}
                  </Link>
                ) : (
                  <div className="qt-shelf__link">{body}</div>
                )}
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
    </section>
  )
}
