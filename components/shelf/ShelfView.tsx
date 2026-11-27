'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/system/components/Button'
import { EmptyState } from '@/system/components/EmptyState'
import { Notice } from '@/system/components/Notice'
import { Skeleton } from '@/system/components/Skeleton'
import { showToast } from '@/system/toast'
import { ShelfIcon } from '@/system/icons'
import { openSignIn } from '@/shell/signIn'
import { KeptSection } from './KeptSection'
import { ReadingSection } from './ReadingSection'
import { TipsSection } from './TipsSection'
import {
  readShelfPlaces,
  removePlace,
  restorePlace,
  type ReadingPlace,
} from './places'
import { useShelfSource } from './source'
import type { KeptLine } from './types'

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
 * The Shelf's sections, drawn once everything they need is known (this
 * browser's places, who is here, the account's lines and tips), so nothing
 * moves after it appears. Until then a still placeholder holds the space
 * below the heading. Rendered only in the browser: the server page around
 * it says what needs a script.
 */
export function ShelfView() {
  const source = useShelfSource()
  const auth = source.useAuth()
  const signedIn = auth === 'signed-in'
  const tips = source.useTips(signedIn)
  const kept = source.useKept(signedIn)
  const keptActions = source.useRemoveKept()
  const places = usePlaces()
  const [now] = useState(() => Date.now())

  const settled =
    places !== undefined &&
    auth !== 'loading' &&
    (!signedIn || (tips.status !== 'loading' && kept.status !== 'loading'))

  // On the server and before the first effect: nothing (the page says what
  // needs a script). Then a still placeholder until everything is known.
  if (places === undefined) return null
  if (!settled)
    return (
      <div className="qt-shelf__loading" aria-busy="true" aria-label="Shelf">
        <Skeleton shape="block" height="6rem" />
        <Skeleton shape="block" height="6rem" />
      </div>
    )

  const removeReading = (place: ReadingPlace) => {
    const removed = removePlace(place.articleId)
    window.dispatchEvent(new Event('storage'))
    if (!removed) return
    showToast({
      title: 'Removed from your Shelf',
      action: {
        label: 'Undo',
        onAction: () => {
          restorePlace(removed)
          window.dispatchEvent(new Event('storage'))
        },
      },
    })
  }

  const removeKept = (line: KeptLine) => {
    keptActions.remove(line.id).then(
      () =>
        showToast({
          title: 'Removed from your Shelf',
          action: {
            label: 'Undo',
            onAction: () => void keptActions.restore(line.id),
          },
        }),
      () =>
        showToast({
          title: 'That did not save. Try again.',
          tone: 'failure',
        })
    )
  }

  // Account sections count only for someone signed in.
  const hasTips = signedIn && tips.status === 'ready' && tips.items.length > 0
  const hasKept = signedIn && kept.status === 'ready' && kept.items.length > 0
  const accountTrouble =
    signedIn &&
    (tips.status === 'unavailable' ||
      tips.status === 'not-connected' ||
      kept.status === 'unavailable')
  const empty = places.length === 0 && !hasTips && !hasKept && !accountTrouble

  const signedOutNote = signedIn ? null : (
    <Notice
      title="Your reading places are saved in this browser."
      action={
        <Button
          href="/login"
          variant="secondary"
          onClick={() => {
            openSignIn()
          }}
        >
          Sign in
        </Button>
      }
    >
      Sign in to keep lines and see your tips.
    </Notice>
  )

  if (empty)
    return (
      <div className="qt-shelf__body">
        <EmptyState
          icon={ShelfIcon}
          title="Your shelf fills itself."
          body="Anything you start reading waits here at your sentence, with no account needed. Lines you keep and tip land here too."
          action={
            <Button href="/" variant="secondary">
              Find something to read
            </Button>
          }
        />
        {signedOutNote}
      </div>
    )

  return (
    <div className="qt-shelf__body">
      {signedOutNote}
      <ReadingSection places={places} now={now} onRemove={removeReading} />
      <TipsSection view={tips} signedIn={signedIn} now={now} />
      <KeptSection
        view={kept}
        signedIn={signedIn}
        now={now}
        onRemove={removeKept}
      />
    </div>
  )
}
