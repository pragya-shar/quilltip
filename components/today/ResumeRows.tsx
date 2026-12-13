'use client'

import { AppLink } from '@/system/components/AppLink'
import { useEffect, useLayoutEffect, useState } from 'react'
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
  readRowsMemory,
  reservation,
  reserve,
  sessionHeld,
  writeRowsMemory,
  type Reserved,
} from './rowsMemory'
import { useTodayRows } from './rowsSource'
import type { TipsSummary } from './tipsNotice'

// useLayoutEffect warns during the server render; the effect only matters in
// the browser, before paint.
const useBeforePaint =
  typeof window === 'undefined' ? useEffect : useLayoutEffect

/**
 * The rows above the opening, two at most. "Your place" belongs to this
 * browser: it shows for any reader with a stored, unfinished place, signed
 * in or not. Under it, one row for a signed-in person (`ownRows.ts` has the
 * order). They attach after the content and never move it: a row shows only
 * in space reserved before the first paint (by the inline script on a full
 * load, or here before paint after an in-app navigation). What the
 * reservation did not foresee is remembered and shows from the next visit.
 * With no script, nothing shows and nothing is reserved.
 */
export function ResumeRows() {
  const reading = useTodayRows()
  const [reserved, setReserved] = useState<Reserved | null>(null)

  useBeforePaint(() => {
    let wanted: Reserved = { place: false, own: false }
    try {
      wanted = reservation(
        sessionHeld(document.documentElement),
        localStorage,
        currentPlace(readPlaces()) !== null,
        document.cookie
      )
    } catch {
      // Storage blocked: only what the inline script reserved.
    }
    const root = document.documentElement
    const next = {
      place: root.hasAttribute(RESERVE_ATTR.place) || wanted.place,
      // As wanted now: an earlier visit inside the app can have left the
      // attribute, for an article the reader opened from this row.
      own: wanted.own,
    }
    for (const kind of ['place', 'own'] as const)
      reserve(root, kind, next[kind])
    setReserved(next)
  }, [])

  // Your place belongs to this browser, signed in or not.
  const place = reading.places ? currentPlace(reading.places) : undefined
  // The person's own: not known while auth loads, nothing signed out.
  const signedIn = reading.auth === 'signed-in'
  const unknown = reading.auth === 'loading' ? undefined : null
  const tips = signedIn ? reading.tips : unknown
  const latest = signedIn ? reading.latest : unknown
  const draft = signedIn ? reading.draft : unknown

  const [waited, setWaited] = useState(false)
  useEffect(() => {
    if (!signedIn) return
    const timer = setTimeout(() => setWaited(true), OWN_WAIT_MS)
    return () => clearTimeout(timer)
  }, [signedIn])

  const [kept, setKept] = useState<Kept<TipsSummary> | null>(null)
  const tipsRow = keptForVisit(tips, kept, reading.owner)
  const [shown, setShown] = useState<OwnKind | null>()
  const own = chooseOwn({ tips: tipsRow, latest, draft }, shown, waited)
  if (own !== shown) setShown(own)
  if (
    own === 'tips' &&
    reserved?.own &&
    tips &&
    (kept?.owner !== reading.owner || kept.row.title !== tips.title)
  )
    setKept({ owner: reading.owner, row: tips })

  // Give back the space of a reserved row that has nothing to show.
  useEffect(() => {
    if (reserved?.place && place === null)
      reserve(document.documentElement, 'place', false)
  }, [reserved, place])
  useEffect(() => {
    if (reserved?.own && own === null)
      reserve(document.documentElement, 'own', false)
  }, [reserved, own])

  // Remember each answer for the next visit (the answer, not a row kept for
  // this one); one not here yet keeps what was remembered.
  const latestId = latest && latest.articleId
  const hasDraft = draft && true
  const hasTips = tips && true
  useEffect(() => {
    if (
      latestId === undefined &&
      hasDraft === undefined &&
      hasTips === undefined
    )
      return
    try {
      const last = readRowsMemory(localStorage)
      writeRowsMemory(localStorage, {
        latest: latestId === undefined ? last.latest : latestId,
        tips: hasTips === undefined ? last.tips : hasTips !== null,
        draft: hasDraft === undefined ? last.draft : hasDraft !== null,
      })
    } catch {
      // Storage blocked.
    }
  }, [latestId, hasDraft, hasTips])

  const showPlace = Boolean(reserved?.place && place)
  const showOwn = Boolean(reserved?.own && own)
  const any = showPlace || showOwn

  return (
    <div
      className="qt-today__resume"
      // A group, not a landmark: a place has one navigation, "Main".
      role={any ? 'group' : undefined}
      aria-label={any ? 'For you' : undefined}
    >
      <div className="qt-today__slot" data-slot="place">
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
      <div className="qt-today__slot" data-slot="own">
        {showOwn && own ? (
          <OwnRow kind={own} tips={tipsRow} latest={latest} draft={draft} />
        ) : null}
      </div>
    </div>
  )
}
