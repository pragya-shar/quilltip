'use client'

import type { MouseEvent } from 'react'
import { Button } from '@/system/components/Button'
import { Skeleton } from '@/system/components/Skeleton'
import { TextLink } from '@/system/components/TextLink'
import { sheetStack } from '@/shell/sheetStack'
import { goToWords, onThisPage } from './goToWords'
import { NO_PLACE, usePlace } from './usePlace'

/**
 * The way from the tipped words to the same words in the article. When they
 * are gone, changed, or stand there twice, it says so and opens the article
 * at its top: it never points at words that may not be the ones. Read for the
 * one line that is open, because it reads the article.
 */
export function WordsPlace({
  receiptId,
  said,
}: {
  receiptId: string
  /** The line says itself why no place is known (./WordsWhere.tsx). */
  said: boolean
}) {
  const place = usePlace(receiptId)
  if (place === undefined)
    return (
      <p className="qt-words__place" aria-busy="true" aria-label="Loading">
        <Skeleton width="60%" />
      </p>
    )
  if (place === null)
    return (
      <p className="qt-words__place">
        The way to these words did not load. Close them and open them again.
      </p>
    )
  // A link followed here closes the sheets, so nothing stays open over the
  // article. One that opens a new tab leaves them.
  const follow = (event: MouseEvent) => {
    const link = (event.target as HTMLElement).closest('a')
    if (!link || event.button !== 0) return
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    if (place.at === 'here' && onThisPage(link.href)) {
      event.preventDefault()
      goToWords(link.href)
    } else sheetStack.closeAll()
  }
  if (place.at === 'here')
    return (
      <div className="qt-words__place" onClickCapture={follow}>
        <Button href={place.href}>Show these words in the article</Button>
      </div>
    )
  const why = said ? null : NO_PLACE[place.at]
  const href =
    place.at === 'unpublished' || onThisPage(place.href) ? null : place.href
  if (!why && !href) return null
  return (
    <p className="qt-words__place" onClickCapture={follow}>
      {why}{' '}
      {href ? (
        <TextLink href={href} variant="standalone">
          Read more
        </TextLink>
      ) : null}
    </p>
  )
}
