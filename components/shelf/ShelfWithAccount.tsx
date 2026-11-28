'use client'

import { useState, type ReactNode } from 'react'
import { Button } from '@/system/components/Button'
import { EmptyState } from '@/system/components/EmptyState'
import { showToast } from '@/system/toast'
import { ShelfIcon } from '@/system/icons'
import { AccountSkeleton } from './AccountSkeleton'
import { FailedNotice } from './FailedNotice'
import { KeptSection } from './KeptSection'
import type { ReadingPlace } from './places'
import { useShelfSource } from './source'
import { TipsSection } from './TipsSection'
import type { KeptLine, KeptView } from './types'
import { offerUndo } from './undo'

/**
 * The Shelf with the account's rows: Reading (passed in, from this browser)
 * at once, the account's sections as skeletons until it answers, and one
 * notice with Try again when a section did not load. Signed out: Reading
 * only, and one sentence about signing in.
 */
export function ShelfWithAccount({
  places,
  now,
  reading,
  onRetry,
}: {
  places: ReadingPlace[]
  now: number
  reading: ReactNode
  onRetry: () => void
}) {
  const source = useShelfSource()
  const auth = source.useAuth()
  const signedIn = auth === 'signed-in'
  const tips = source.useTips(signedIn)
  const kept = source.useKept(signedIn)
  const keptActions = source.useRemoveKept()

  // A removed line leaves at once; it comes back if the server refuses.
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set())
  const hide = (id: string, on: boolean) =>
    setHidden((set) => {
      const next = new Set(set)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  const removeKept = (line: KeptLine) => {
    hide(line.id, true)
    keptActions.remove(line.id).then(
      () =>
        offerUndo({
          title: 'Line removed',
          description: 'From your kept lines.',
          undo: () => {
            hide(line.id, false)
            keptActions.restore(line.id).catch(() => {
              hide(line.id, true)
              showToast({
                title: 'That line did not come back. Try again.',
                tone: 'failure',
              })
            })
          },
        }),
      () => {
        hide(line.id, false)
        showToast({
          title: 'That line was not removed. Try again.',
          tone: 'failure',
        })
      }
    )
  }
  const keptShown: KeptView =
    kept.status === 'ready'
      ? { ...kept, items: kept.items.filter((line) => !hidden.has(line.id)) }
      : kept

  const failed =
    signedIn && (tips.status === 'unavailable' || kept.status === 'unavailable')
  const loading =
    auth === 'loading' ||
    (signedIn && (tips.status === 'loading' || kept.status === 'loading'))
  // Account sections count only for someone signed in.
  const hasTips = signedIn && tips.status === 'ready' && tips.items.length > 0
  const hasKept =
    signedIn && keptShown.status === 'ready' && keptShown.items.length > 0
  const empty =
    !loading &&
    !failed &&
    places.length === 0 &&
    !hasTips &&
    !hasKept &&
    !(signedIn && tips.status === 'not-connected')

  // Signed out, the Shelf is this browser's reading places and one
  // sentence, below them so it never moves them.
  const signedOutNote =
    auth === 'signed-out' ? (
      <p className="qt-shelf__signed-out">
        Your reading places are saved in this browser. Sign in to keep lines and
        see your tips.
      </p>
    ) : null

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
      {failed ? <FailedNotice onRetry={onRetry} /> : null}
      {reading}
      {signedOutNote}
      {auth === 'loading' ? (
        <>
          <AccountSkeleton id="shelf-tips" title="Your tips" rows={2} />
          <AccountSkeleton id="shelf-kept" title="Lines you kept" rows={1} />
        </>
      ) : auth === 'signed-out' ? null : (
        <>
          {/* A section that did not load is said once, above. */}
          {tips.status === 'unavailable' ? null : (
            <TipsSection view={tips} now={now} />
          )}
          {kept.status === 'unavailable' ? null : (
            <KeptSection view={keptShown} now={now} onRemove={removeKept} />
          )}
        </>
      )}
    </div>
  )
}
