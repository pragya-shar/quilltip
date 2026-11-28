'use client'

import { useEffect, useState } from 'react'
import { AccountBoundary } from './AccountBoundary'
import { FailedNotice } from './FailedNotice'
import { ReadingSection } from './ReadingSection'
import { ShelfWithAccount } from './ShelfWithAccount'
import { offerUndo, undoFromKey } from './undo'
import {
  readShelfPlaces,
  removePlace,
  restorePlace,
  type ReadingPlace,
} from './places'

/** The browser's reading places, read after mount and when another tab writes. */
function usePlaces(): ReadingPlace[] | undefined {
  const [places, setPlaces] = useState<ReadingPlace[] | undefined>(undefined)
  useEffect(() => {
    const read = () => setPlaces(readShelfPlaces())
    read()
    window.addEventListener('storage', read)
    return () => window.removeEventListener('storage', read)
  }, [])
  return places
}

/**
 * The Shelf's sections. This browser's rows (Reading) show at once; rows
 * that come from the account (tips, kept lines) hold skeletons until it
 * answers. A failure of the account never hides what the browser has: the
 * Shelf says it did not load, keeps the browser's rows and offers Try
 * again. Rendered only in the browser: the server page around it says what
 * needs a script.
 */
export function ShelfView() {
  const places = usePlaces()
  const [now] = useState(() => Date.now())
  // A thrown failure while the account loads, and the attempt it belongs to.
  const [threw, setThrew] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const retry = () => {
    setThrew(false)
    setAttempt((n) => n + 1)
  }
  // Ctrl or Cmd+Z undoes the newest removal while its toast shows.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => void undoFromKey(event)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // On the server and before the first effect: nothing (the page says what
  // needs a script).
  if (places === undefined) return null

  const removeReading = (place: ReadingPlace) => {
    const removed = removePlace(place.articleId)
    window.dispatchEvent(new Event('storage'))
    if (!removed) return
    offerUndo({
      title: 'Removed from Reading',
      description: removed.title,
      undo: () => {
        restorePlace(removed)
        window.dispatchEvent(new Event('storage'))
      },
    })
  }
  const reading = (
    <ReadingSection places={places} now={now} onRemove={removeReading} />
  )

  if (threw)
    return (
      <div className="qt-shelf__body">
        <FailedNotice onRetry={retry} />
        {reading}
      </div>
    )
  return (
    <AccountBoundary key={attempt} onError={() => setThrew(true)}>
      <ShelfWithAccount
        places={places}
        now={now}
        reading={reading}
        onRetry={retry}
      />
    </AccountBoundary>
  )
}
