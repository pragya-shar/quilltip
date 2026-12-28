'use client'

import { AppLink } from '@/system/components/AppLink'
import {
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from 'react'
import { Icon } from '@/system/components/Icon'
import { PendingIcon } from '@/system/icons'
import { OwnRow } from './OwnRow'
import {
  chooseOwn,
  keptForVisit,
  OWN_WAIT_MS,
  type Kept,
  type OwnKind,
} from './ownRows'
import { readPlaces } from './readingPlace'
import { currentPlace } from './resume'
import {
  RESERVE_ATTR,
  reservation,
  reserve,
  rowsMemoryOf,
  sessionHeld,
  writeRowsMemory,
  type Reserved,
  type RowKind,
} from './rowsMemory'
import { useTodayRows } from './rowsSource'
import type { ThanksSummary } from './thanksNotice'
import type { TipsSummary } from './tipsNotice'

// useLayoutEffect warns during the server render; the effect only matters in
// the browser, before paint.
const useBeforePaint =
  typeof window === 'undefined' ? useEffect : useLayoutEffect

const never = () => () => {}
/** True in the first render of a page the server drew, false in one drawn
 * after a navigation inside the app. */
const useHydrating = () =>
  useSyncExternalStore(
    never,
    () => false,
    () => true
  )

/**
 * The rows above the opening, two at most. "Your place" belongs to this
 * browser: it shows for any reader with a stored, unfinished place, signed
 * in or not. Under it, one row for a signed-in person (`ownRows.ts` has the
 * order). They attach after the content and never move it: a row shows only
 * in space reserved before the first paint (by the inline script on a full
 * load, or here before paint after an in-app navigation). Reserved space
 * stays as it is for the whole visit, also with nothing to show in it. What
 * the reservation did not foresee is remembered and shows from the next
 * visit. With no script, nothing shows and nothing is reserved.
 *
 * `notOffered`: articles this browser opened that Today leads nobody to
 * (`today.opening`). As with the space, the first answer of a visit stands.
 */
export function ResumeRows({ notOffered }: { notOffered: readonly string[] }) {
  const reading = useTodayRows()
  const [leftOut] = useState(notOffered)
  const [reserved, setReserved] = useState<Reserved | null>(null)
  const [loaded] = useState(useHydrating())

  useBeforePaint(() => {
    let wanted: Reserved = { place: false, own: false }
    try {
      wanted = reservation(
        sessionHeld(document.documentElement),
        localStorage,
        currentPlace(readPlaces(), leftOut) !== null,
        document.cookie
      )
    } catch {
      // Storage blocked: only what the inline script reserved.
    }
    const root = document.documentElement
    const kinds = ['place', 'own'] as const
    // On a full load, what the inline script reserved is on screen already.
    // Inside the app, an attribute is an earlier page's and counts for
    // nothing: an article opened since has no place here.
    const drawn = (kind: RowKind) =>
      loaded && root.hasAttribute(RESERVE_ATTR[kind])
    const next = {
      place: drawn('place') || wanted.place,
      own: drawn('own') || wanted.own,
    }
    for (const kind of kinds) reserve(root, kind, next[kind])
    setReserved(next)
  }, [loaded, leftOut])

  // Your place belongs to this browser, signed in or not.
  const place = reading.places
    ? currentPlace(reading.places, leftOut)
    : undefined
  const { account, tips, thanks, latest, draft } = reading
  const signedIn = typeof account === 'string'

  const [waited, setWaited] = useState(false)
  useEffect(() => {
    if (!signedIn) return
    const timer = setTimeout(() => setWaited(true), OWN_WAIT_MS)
    return () => clearTimeout(timer)
  }, [signedIn])

  const [kept, setKept] = useState<Kept<TipsSummary> | null>(null)
  const tipsRow = keptForVisit(tips, kept, account)
  const [shown, setShown] = useState<OwnKind | null>()
  const [keptThanks, setKeptThanks] = useState<Kept<ThanksSummary> | null>(null)
  const thanksRow = keptForVisit(thanks, keptThanks, account)
  const own = chooseOwn(
    { tips: tipsRow, thanks: thanksRow, latest, draft },
    shown,
    waited
  )
  if (own !== shown) setShown(own)
  if (
    own === 'tips' &&
    reserved?.own &&
    account &&
    tips &&
    (kept?.account !== account ||
      kept.row.title !== tips.title ||
      kept.row.passage !== tips.passage)
  )
    setKept({ account, row: tips })
  if (
    own === 'thanks' &&
    reserved?.own &&
    account &&
    thanks &&
    (keptThanks?.account !== account ||
      keptThanks.row.newestAt !== thanks.newestAt)
  )
    setKeptThanks({ account, row: thanks })

  // Remember each answer for the next visit (the answer, not a row kept for
  // this one); one not here yet keeps what was remembered.
  const latestId = latest && latest.articleId
  const hasDraft = draft && true
  const hasTips = tips && true
  const thanksAt = thanks && thanks.newestAt
  const thanksTip = thanks?.tip ?? null
  useEffect(() => {
    // Auth can read "signed out" for a moment and take it back, so that
    // clears nothing here: a completed sign-out does (shell/signOut/today.ts).
    if (!account) return
    try {
      const last = rowsMemoryOf(localStorage, account)
      if (
        latestId === undefined &&
        hasDraft === undefined &&
        hasTips === undefined &&
        thanksAt === undefined
      )
        return
      writeRowsMemory(localStorage, {
        account,
        latest: latestId === undefined ? last.latest : latestId,
        tips: hasTips === undefined ? last.tips : hasTips !== null,
        thanks:
          thanksAt === undefined
            ? last.thanks
            : thanksAt !== null && { at: thanksAt, tip: thanksTip },
        draft: hasDraft === undefined ? last.draft : hasDraft !== null,
        // Nothing to show for the follow: no space is held for it.
        followed: latestId === null ? null : last.followed,
      })
    } catch {
      // Storage blocked.
    }
  }, [account, latestId, hasDraft, hasTips, thanksAt, thanksTip])

  const showPlace = Boolean(reserved?.place && place)
  const showOwn = Boolean(reserved?.own && own)
  const any = showPlace || showOwn
  // Nothing to say: the space stays, with nothing drawn in it.
  const noPlace = Boolean(reserved?.place && place === null)
  const noOwn = Boolean(reserved?.own && own === null)
  const quiet =
    (noPlace || noOwn) &&
    (noPlace || !reserved?.place) &&
    (noOwn || !reserved?.own)

  return (
    <div
      className="qt-today__resume"
      data-quiet={quiet || undefined}
      // A group, not a landmark: a place has one navigation, "Main".
      role={any ? 'group' : undefined}
      aria-label={any ? 'For you' : undefined}
    >
      <div
        className="qt-today__slot"
        data-slot="place"
        data-quiet={noPlace || undefined}
        aria-hidden={noPlace || undefined}
      >
        {showPlace && place ? (
          <AppLink
            href={place.href}
            className="qt-today__row"
            aria-label={`Your place: ${place.title}, ${Math.round(place.percent * 100)}% read`}
          >
            <Icon icon={PendingIcon} size={20} />
            <span className="qt-today__row-label">Your place</span>
            <span className="qt-today__row-title">{place.title}</span>
            <span className="qt-today__row-meta">
              {Math.round(place.percent * 100)}%
            </span>
          </AppLink>
        ) : null}
      </div>
      <div
        className="qt-today__slot"
        data-slot="own"
        data-quiet={noOwn || undefined}
        aria-hidden={noOwn || undefined}
      >
        {showOwn && own ? (
          <OwnRow
            kind={own}
            tips={tipsRow}
            thanks={thanksRow}
            latest={latest}
            draft={draft}
          />
        ) : null}
      </div>
    </div>
  )
}
