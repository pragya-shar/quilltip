'use client'

import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { showToast } from '@/system/toast'
import { hasAuthToken } from '@/shell/prePaint'
import { AccountSkeleton } from './AccountSkeleton'
import { FailedNotice } from './FailedNotice'
import { KeptSection } from './KeptSection'
import { ShelfEmpty } from './ShelfEmpty'
import { ShelfYouLink } from './ShelfYouLink'
import { SignedOutNote } from './SignedOutNote'
import type { ReadingPlace } from './places'
import { useShelfSource } from './source'
import { TipsSection } from './TipsSection'
import type { KeptLine, KeptView } from './types'
import { offerUndo } from './undo'

const noSubscribe = () => () => {}
const tokenHeld = () => {
  try {
    return hasAuthToken(window.localStorage)
  } catch {
    return false
  }
}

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
  /** Undefined on the server and until this browser's places are read. */
  places: ReadingPlace[] | undefined
  now: number
  reading: ReactNode
  onRetry: () => void
}) {
  const source = useShelfSource()
  // While auth loads, a browser that holds no session token is signed out:
  // it keeps the empty Shelf the server drew instead of passing through
  // skeletons it would never fill.
  const held = useSyncExternalStore(noSubscribe, tokenHeld, () => false)
  const answered = source.useAuth()
  const auth = answered === 'loading' && !held ? 'signed-out' : answered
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
    !loading && !failed && places?.length === 0 && !hasTips && !hasKept

  // On the server and before the first effect: the empty Shelf a first
  // visitor sees, so it is in the server HTML. The page's pre-paint script
  // hides it before the first paint when this browser has a reading place
  // or holds a session, and it is hidden with no script (shelf.css). A
  // first visitor keeps its elements when the page starts: a link they are
  // pressing, or have the focus on, stays theirs.
  const first = places === undefined

  // Signed out, the Shelf is this browser's reading places and one
  // sentence, below them so it never moves them.
  const signedOutNote =
    first || auth === 'signed-out' ? <SignedOutNote /> : null

  const you = <ShelfYouLink signedIn={signedIn} />

  if (first || empty)
    return (
      <div className="qt-shelf__body" data-first-paint={first ? '' : undefined}>
        {you}
        <ShelfEmpty />
        {signedOutNote}
      </div>
    )

  return (
    <div className="qt-shelf__body">
      {you}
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
