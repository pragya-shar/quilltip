'use client'

import { Button } from '@/system/components/Button'
import { Heading } from '@/system/components/Heading'
import { IconButton } from '@/system/components/IconButton'
import { Notice } from '@/system/components/Notice'
import { Skeleton } from '@/system/components/Skeleton'
import { TestnetNote } from '@/system/components/TestnetNote'
import { AddIcon, WriteIcon } from '@/system/icons'
import { useDrafts } from '@/hooks/write/useDrafts'
import { useWriterAuth } from '@/hooks/write/useWriterAuth'
import { useOpeningTip } from '@/hooks/write/useOpeningTip'
import { worthLine } from '@/lib/drafts/deskWords'
import { DeskCurrent } from './DeskCurrent'
import { DeskDeleted } from './DeskDeleted'
import { DeskDraftRow } from './DeskDraftRow'
import { DeskOnDevice } from './DeskOnDevice'
import { DeskPublished } from './DeskPublished'

const NEW_ARTICLE = '/write/new'

/**
 * The Write place: the draft last edited, large, to continue; the other
 * drafts, those only on this device first; New article; and the articles
 * already published. Signed out, the drafts this browser keeps.
 */
export function WriteDesk() {
  const auth = useWriterAuth()
  const desk = useDrafts(auth)
  // The empty desk names the amount a reader's tip opens at: it waits for
  // it, so the words never change under the writer.
  const opening = useOpeningTip()
  const [current, ...rest] = desk.drafts
  const empty =
    !desk.loading &&
    desk.drafts.length === 0 &&
    desk.published.length === 0 &&
    desk.deleting.length === 0
  const waiting = desk.loading || (empty && opening === undefined)

  return (
    <div className="qt-page qt-write-desk">
      <div className="qt-write-desk__head">
        <Heading level={1} variant="title">
          Write
        </Heading>
        {empty ? null : (
          <IconButton icon={AddIcon} label="New article" href={NEW_ARTICLE} />
        )}
      </div>

      {waiting ? (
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
          <p className="qt-write-desk__empty-line">
            {worthLine(opening ?? null)}
          </p>
          <p className="qt-write-desk__empty-body">
            Readers tip the exact line that got them. You keep 97.5% of every
            tip. No setup: you sign in when you publish.
          </p>
          <TestnetNote>
            Quilltip runs on Stellar testnet. Tips are practice money.
          </TestnetNote>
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
          {desk.published.length ? (
            <DeskPublished rows={desk.published} />
          ) : null}
        </>
      )}
    </div>
  )
}
