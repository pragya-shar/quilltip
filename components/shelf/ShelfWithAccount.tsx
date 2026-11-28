'use client'

import type { ReactNode } from 'react'
import { Button } from '@/system/components/Button'
import { EmptyState } from '@/system/components/EmptyState'
import { Notice } from '@/system/components/Notice'
import { showToast } from '@/system/toast'
import { ShelfIcon } from '@/system/icons'
import { openSignIn } from '@/shell/signIn'
import { AccountSkeleton } from './AccountSkeleton'
import { FailedNotice } from './FailedNotice'
import { KeptSection } from './KeptSection'
import type { ReadingPlace } from './places'
import { useShelfSource } from './source'
import { TipsSection } from './TipsSection'
import type { KeptLine } from './types'

/**
 * The Shelf with the account's rows: Reading (passed in, from this browser)
 * at once, the account's sections as skeletons until it answers, and one
 * notice with Try again when a section did not load.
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

  const failed =
    signedIn && (tips.status === 'unavailable' || kept.status === 'unavailable')
  const loading =
    auth === 'loading' ||
    (signedIn && (tips.status === 'loading' || kept.status === 'loading'))
  // Account sections count only for someone signed in.
  const hasTips = signedIn && tips.status === 'ready' && tips.items.length > 0
  const hasKept = signedIn && kept.status === 'ready' && kept.items.length > 0
  const empty =
    !loading &&
    !failed &&
    places.length === 0 &&
    !hasTips &&
    !hasKept &&
    !(signedIn && tips.status === 'not-connected')

  // Below Reading, so it never moves what this browser already shows.
  const signedOutNote =
    auth === 'signed-out' ? (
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
      ) : (
        <>
          {/* A section that did not load is said once, above. */}
          {tips.status === 'unavailable' ? null : (
            <TipsSection view={tips} signedIn={signedIn} now={now} />
          )}
          {kept.status === 'unavailable' ? null : (
            <KeptSection
              view={kept}
              signedIn={signedIn}
              now={now}
              onRemove={removeKept}
            />
          )}
        </>
      )}
    </div>
  )
}
