'use client'

import { Button } from '@/system/components/Button'
import { Notice } from '@/system/components/Notice'
import { limitReason } from '@/lib/drafts/limits'
import type { DraftNotice, DraftStatus } from '@/lib/drafts/session'
import type { UploadState } from '@/hooks/write/useBodyImageUpload'
import { PublishedNotice } from './PublishedNotice'

/** What the writer needs to know about this draft, next to it. */
export function EditorNotices({
  notice,
  status,
  rowTrouble,
  published,
  upload,
  onKeepEditing,
  onClose,
  onStopUpload,
  onDismissUpload,
}: {
  notice: DraftNotice | null
  status: DraftStatus
  /** The account's copy could not be read just now. */
  rowTrouble: boolean
  /** The article, when this draft is published. */
  published: { articleId: string; title: string } | null
  upload: UploadState
  onKeepEditing: () => void
  onClose: () => void
  onStopUpload: () => void
  onDismissUpload: () => void
}) {
  return (
    <div className="qt-write__notices">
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
      {status.kind === 'device-only' &&
      status.reason === 'too-large' &&
      status.limit ? (
        <Notice tone="pending" live>
          {limitReason(status.limit)} It is saved on this device.
        </Notice>
      ) : null}
      {status.kind === 'not-saved' && status.oneSlot ? (
        <Notice tone="failure" live title="This draft is not saved yet">
          This browser can keep only one unsaved draft while its storage is
          full, and another draft holds that place. Keep this page open until it
          says Saved, or copy your words before you leave.
        </Notice>
      ) : null}
      {rowTrouble ? (
        <Notice tone="info" title="Your account did not answer">
          Your words are on this device. Trying your account again in a moment.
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
