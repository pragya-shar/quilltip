'use client'

import { Button } from '@/system/components/Button'
import { Notice } from '@/system/components/Notice'
import { limitReason } from '@/lib/drafts/limits'
import {
  ADD_TO_ACCOUNT,
  GUEST_DRAFT,
  OWN_DRAFT,
  statusSentence,
  type DraftNotice,
  type DraftStatus,
} from '@/lib/drafts/status'
import type { UploadState } from '@/hooks/write/useBodyImageUpload'
import { PublishedNotice } from './PublishedNotice'
import { SignedOutNotice } from './SignedOutNotice'

/**
 * The not-saved notice. It names a cause only when the read of the one
 * place this browser keeps for a draft's unsaved words showed this draft
 * from another tab; an empty or unreadable place is not named.
 */
export function notSavedText(sameDraft?: boolean): string {
  return `${
    sameDraft
      ? 'These words are not saved on this device: this draft has unsaved words in another tab, and this browser can keep only one copy.'
      : 'These words are not saved on this device.'
  } Keep this page open until it says Saved, or copy your words before you leave.`
}

/** What the writer needs to know about this draft, next to it. */
export function EditorNotices({
  notice,
  status,
  refusedForAnother = false,
  own = false,
  adding = false,
  notAdded = false,
  onAdd,
  rowTrouble,
  rowStopped,
  onReadAgain,
  notPublished,
  published,
  upload,
  onKeepEditing,
  onClose,
  onSignIn,
  signedIn = false,
  onStopUpload,
  onDismissUpload,
}: {
  notice: DraftNotice | null
  status: DraftStatus
  /** The writer's press was refused: another account is signed in by now. */
  refusedForAnother?: boolean
  /** The writer wrote this draft signed in, and no account has it yet. */
  own?: boolean
  /** Add to your account was pressed, and the account has not answered. */
  adding?: boolean
  /** The account did not take the draft at that press. */
  notAdded?: boolean
  /** Adds the draft to the account of the writer signed in now. */
  onAdd?: () => void
  /** The account's copy could not be read just now. */
  rowTrouble: boolean
  /** Reading it was tried a few times and stopped. */
  rowStopped: boolean
  onReadAgain: () => void
  /** Publish was pressed, the writer signed in for it, and the account did
   * not take the draft. */
  notPublished: boolean
  /** The article, when this draft is published. */
  published: { articleId: string; title: string } | null
  upload: UploadState
  onKeepEditing: () => void
  onClose: () => void
  /** Signs in and comes back to this draft. */
  onSignIn: () => void
  /** Whether a writer is signed in now: a draft that no account has can be
   * added from here, one without an owner before the first word too. */
  signedIn?: boolean
  onStopUpload: () => void
  onDismissUpload: () => void
}) {
  const line = statusSentence(status)
  const add = signedIn && (adding || status.kind === 'device')
  const place = status.kind === 'device' ? line : OWN_DRAFT
  return (
    <div className="qt-write__notices">
      {add ? (
        <div className="qt-write__own">
          {/* The first letter on a draft written signed out changes this
              sentence. The line has room for both, so her text stays. */}
          <p
            className="qt-write__status-line"
            data-other={place === OWN_DRAFT ? GUEST_DRAFT : OWN_DRAFT}
          >
            <span>{place}</span>
          </p>
          <Button variant="secondary" loading={adding} onClick={onAdd}>
            {ADD_TO_ACCOUNT}
          </Button>
        </div>
      ) : line && status.kind !== 'device' ? (
        <Notice tone={status.kind === 'not-saved' ? 'failure' : 'pending'}>
          {line}
        </Notice>
      ) : line ? (
        <p className="qt-write__status-line">{line}</p>
      ) : null}
      {status.kind === 'device-only' && status.reason === 'signed-out' ? (
        <SignedOutNotice onSignIn={onSignIn} />
      ) : null}
      {refusedForAnother ? (
        <Notice
          tone="info"
          live
          title="This browser is signed in to another account now"
        >
          {own || notAdded
            ? 'This draft was not added. It stays on this device, kept for the account you were signed in with. Sign in with that account to see it again.'
            : 'Nothing was published. This draft stays on this device, kept for the account you pressed Publish with. Sign in with that account to see it again.'}
        </Notice>
      ) : null}
      {/* Another press meets the same refusal: only the notice above then. */}
      {notPublished && !refusedForAnother && status.kind !== 'locked' ? (
        <Notice tone="failure" live title="Not published">
          Press Publish to try again.
        </Notice>
      ) : null}
      {notAdded && !refusedForAnother && add && !adding ? (
        <Notice tone="failure" live title="Not added">
          Press {ADD_TO_ACCOUNT} to try again.
        </Notice>
      ) : null}
      {notice?.kind === 'held' ? (
        <Notice
          tone="info"
          live
          title="Part of this draft cannot be edited here. Nothing has been changed."
          action={
            <div className="qt-write__notice-actions">
              <Button variant="primary" onClick={onKeepEditing}>
                Keep editing
              </Button>
              <Button variant="secondary" onClick={onClose}>
                Close
              </Button>
            </div>
          }
        >
          Keep editing saves the part shown here. The whole draft, as it was,
          stays on this device.
        </Notice>
      ) : null}
      {notice?.kind === 'kept-both' ? (
        <Notice tone="info" live title="Both versions are kept">
          This draft was changed somewhere else. Your text from here is now a
          separate draft, “{notice.title}”. Both are on your desk.
        </Notice>
      ) : null}
      {notice?.kind === 'published-elsewhere' ? (
        <Notice tone="info" live title="Your words are kept">
          This article was published from somewhere else, without the words you
          wrote here. They are kept as a new draft, “{notice.title}”.
        </Notice>
      ) : null}
      {notice?.kind === 'account-gone' ? (
        <Notice tone="info" live title="Your text is kept">
          This draft is no longer in your account. Your text from here is kept
          as a new draft.
        </Notice>
      ) : null}
      {notice?.kind === 'deleted' ? (
        <Notice tone="info" live title="Your text is kept">
          This draft was deleted somewhere else. Your text from here is kept as
          a new draft.
        </Notice>
      ) : null}
      {status.kind === 'device-only' &&
      status.reason === 'too-large' &&
      status.limit ? (
        <Notice tone="pending" live>
          {limitReason(status.limit)} It is saved on this device.
        </Notice>
      ) : null}
      {status.kind === 'not-saved' && status.oneSlot ? (
        <Notice tone="failure" live title="This draft is not saved yet">
          {notSavedText(status.sameDraft)}
        </Notice>
      ) : null}
      {rowTrouble ? (
        <Notice
          tone="info"
          title="Your account did not answer"
          action={
            rowStopped ? (
              <Button variant="secondary" onClick={onReadAgain}>
                Try again
              </Button>
            ) : undefined
          }
        >
          {rowStopped
            ? 'Your words are on this device.'
            : 'Your words are on this device. Trying your account again in a moment.'}
        </Notice>
      ) : null}
      {status.kind === 'locked' && published ? (
        <PublishedNotice
          articleId={published.articleId}
          title={published.title}
        />
      ) : null}
      {upload.kind === 'uploading' ? (
        <Notice
          tone="pending"
          action={
            <Button variant="quiet" onClick={onStopUpload}>
              Stop
            </Button>
          }
        >
          <span
            role="progressbar"
            aria-label="Adding the picture"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={upload.percent}
          >
            Adding the picture… {upload.percent}%
          </span>
        </Notice>
      ) : null}
      {upload.kind === 'failed' ? (
        <Notice
          tone="failure"
          live
          action={
            <Button variant="quiet" onClick={onDismissUpload}>
              OK
            </Button>
          }
        >
          {upload.message}
        </Notice>
      ) : null}
    </div>
  )
}
