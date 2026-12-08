'use client'

import { useState } from 'react'
import dynamic from 'next/dynamic'
import type { DeskDevice } from '@/hooks/write/deskDevice'
import { Button } from '@/system/components/Button'
import { Heading } from '@/system/components/Heading'
import { IconButton } from '@/system/components/IconButton'
import { Notice } from '@/system/components/Notice'
import { Skeleton } from '@/system/components/Skeleton'
import { TestnetNote } from '@/system/components/TestnetNote'
import { AddIcon, WriteIcon } from '@/system/icons'
import { useDrafts } from '@/hooks/write/useDrafts'
import { useWriterAuth } from '@/hooks/write/useWriterAuth'
import {
  useMyPasskeyAccount,
  usePasskeyTipsClosed,
  useWriterPasskeyAvailability,
} from '@/hooks/write/passkeyTips'
import { usePasskeySupported } from '@/hooks/auth/usePasskeySupported'
import { deskSaysShare } from '@/lib/drafts/tipsRow'
import { WRITER_SHARE } from '@/lib/drafts/writerShare'
import { DeskCurrent } from './DeskCurrent'
import { DeskDeleted } from './DeskDeleted'
import { DeskDraftRow } from './DeskDraftRow'
import { DeskOnDevice } from './DeskOnDevice'
import { DeskPublished } from './DeskPublished'
import { DeskShowMore } from './DeskShowMore'

const NEW_ARTICLE = '/write/new'

// This device's side of the desk (hooks/write/deskDevice.ts), named in the
// page by the server so its files download with the page: the desk's
// content waits on them and on the device read, not on a second round of
// downloads after hydration. Its only import site: two would make two
// copies of its files. It draws nothing.
const DeskDeviceCode = dynamic(() => import('@/hooks/write/deskDevice'), {
  loading: () => null,
})

/**
 * The Write place: the draft last edited, large, to continue; the other
 * drafts, those only on this device first; New article; and the articles
 * already published. Signed out, the drafts this browser keeps. Rendered
 * inside `DeskBoundary`.
 */
export function WriteDesk({
  worth = 'Write something worth reading.',
}: {
  /** The empty desk's first line, finished on the server
   * (lib/drafts/deskWorth.ts). */
  worth?: string
}) {
  const auth = useWriterAuth()
  // This device's side, given by the component below once it has loaded.
  const [device, setDevice] = useState<DeskDevice | null>(null)
  const desk = useDrafts(auth, device)
  const [current, ...rest] = desk.drafts
  const empty =
    !desk.loading &&
    desk.drafts.length === 0 &&
    desk.published.length === 0 &&
    desk.deleting.length === 0
  // The share is a promise about money: said only where this person can
  // turn tips on, by the Publish sheet's own rule.
  const passkeysHere = usePasskeySupported()
  const passkey = useMyPasskeyAccount()
  const availability = useWriterPasskeyAvailability()
  const passkeyClosed = usePasskeyTipsClosed()
  const share =
    !auth.loading &&
    deskSaysShare({
      signedOut: !auth.userId,
      passkeysHere,
      passkey: passkey.stage,
      availability,
      passkeyClosed,
    })

  return (
    <div className="qt-page qt-write-desk">
      <DeskDeviceCode onReady={setDevice} />
      <div className="qt-write-desk__head">
        <Heading level={1} variant="title">
          Write
        </Heading>
        {empty ? null : (
          <IconButton icon={AddIcon} label="New article" href={NEW_ARTICLE} />
        )}
      </div>

      {desk.loading ? (
        <div
          className="qt-write-desk__loading"
          aria-busy="true"
          aria-label="Loading your drafts"
        >
          <Skeleton shape="block" height="13.5rem" />
          <Skeleton shape="block" height="3.5rem" />
        </div>
      ) : empty ? (
        <div className="qt-write-desk__empty">
          <p className="qt-write-desk__empty-line">{worth}</p>
          <p className="qt-write-desk__empty-body">
            Readers tip the exact line that got them.
            {share ? ` You keep ${WRITER_SHARE} of every tip.` : null}
            {/* Signed in, there is nothing left to set up. */}
            {auth.userId ? null : ' No setup: you sign in when you publish.'}
          </p>
          <TestnetNote />
          <Button
            variant="primary"
            size="l"
            icon={WriteIcon}
            href={NEW_ARTICLE}
          >
            New article
          </Button>
        </div>
      ) : (
        <>
          {desk.ownerless.length ? (
            <DeskOnDevice
              count={desk.ownerless.length}
              onAdd={desk.addToAccount}
            />
          ) : null}
          {desk.failedDelete ? (
            <Notice tone="failure" live>
              “{desk.failedDelete}” was not deleted. It is still on your desk.
            </Notice>
          ) : null}
          {current ? (
            <DeskCurrent draft={current} onDelete={desk.remove} />
          ) : null}
          {desk.deleting.length || rest.length ? (
            <ul className="qt-write-desk__list" aria-label="Other drafts">
              {desk.deleting.map(({ draft, phase }) => (
                <li key={`deleted-${draft.key}`}>
                  <DeskDeleted draft={draft} phase={phase} onUndo={desk.undo} />
                </li>
              ))}
              {rest.map((draft) => (
                <li key={draft.key}>
                  <DeskDraftRow draft={draft} onDelete={desk.remove} />
                </li>
              ))}
            </ul>
          ) : null}
          {desk.moreDrafts ? (
            <DeskShowMore more={desk.moreDrafts}>Show more drafts</DeskShowMore>
          ) : null}
          {desk.published.length ? (
            <DeskPublished rows={desk.published}>
              {desk.morePublished ? (
                <DeskShowMore more={desk.morePublished}>
                  Show more articles
                </DeskShowMore>
              ) : null}
            </DeskPublished>
          ) : null}
        </>
      )}
    </div>
  )
}
