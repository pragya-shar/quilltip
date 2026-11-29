'use client'

import { useState, type FormEvent, type ReactNode } from 'react'
import { Button } from '@/system/components/Button'
import { Notice } from '@/system/components/Notice'
import { Skeleton } from '@/system/components/Skeleton'
import { TextField } from '@/system/components/TextField'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { useHandleEditor } from '@/hooks/profile/useHandleEditor'
import { usePublish, type PublishProps } from '@/hooks/write/usePublish'
import { profileNameError } from '@/lib/profile/profileRules'
import { handleBaseFromName } from '@/lib/profile/handleRules'
import { WRITER_LINK_PREFIX } from '@/lib/drafts/writerLink'
import { LineCard } from '../LineCard'
import { CoverThumb } from './CoverThumb'
import {
  deploymentSources,
  safeImageSrc,
} from '@/lib/tiptap/sanitizeReadingDoc'
import { useSettlingPresses } from '@/hooks/write/useSettlingPresses'
import { TipsStep } from './TipsStep'

/** The tags shown before "and N more". */
const TAGS_SHOWN = 6

/**
 * The Publish sheet. For a first article without a name or a link, both
 * are asked for and saved first. The line card shows the line people see
 * when the article is shared. Every reason the account would refuse is said
 * here before the tap, and the button is offered only when none applies.
 */
export default function PublishSheet({ props }: SheetBodyProps<PublishProps>) {
  const publish = usePublish(props)
  const handle = useHandleEditor('')
  const [name, setName] = useState('')
  // Until the writer types a link of their own, it follows the name (the
  // same check as a typed one; saved only by Publish).
  const [linkTyped, setLinkTyped] = useState(false)
  const [tried, setTried] = useState(false)
  // Every tag that is published is shown: past the first few, behind a
  // count the writer opens.
  const [allTags, setAllTags] = useState(false)
  // A second tap never presses what a result put in the first one's place.
  const settle = useSettlingPresses<HTMLDivElement>(
    [
      publish.loading,
      publish.busy,
      publish.failure ?? '',
      publish.alreadyLive ?? '',
      publish.published ? 'published' : '',
    ].join('|')
  )
  // Every step sits in one element, so the guard follows the sheet.
  const held = (step: ReactNode) => (
    <div ref={settle} className="qt-write-settle">
      {step}
    </div>
  )

  if (publish.published)
    return held(
      <TipsStep
        articleId={publish.published.articleId}
        title={publish.published.title}
        path={publish.published.path}
        onGo={publish.goToArticle}
        line={publish.line}
        card={
          <LineCard
            line={publish.line}
            handle={publish.user?.username ?? (handle.handle || null)}
            name={publish.user?.name ?? (name || null)}
            title={publish.published.title}
          />
        }
      />
    )

  if (publish.loading)
    return held(
      <div className="qt-write-publish" aria-busy="true" aria-label="Checking">
        <Skeleton shape="block" height="10rem" />
        <Skeleton width="70%" />
      </div>
    )

  const form = publish.check.needsNameAndLink
  const nameError = form ? profileNameError(name) : null
  const formReady = !form || (!nameError && handle.status === 'available')
  const linkError =
    tried || handle.status === 'taken' ? (handle.error ?? null) : null
  // Publish is not pressable until the name is given and the link is
  // checked free; the reason is said above it, as the writer types.
  const notReady = !form
    ? null
    : (nameError ??
      (handle.status === 'available'
        ? null
        : handle.status === 'checking'
          ? 'Checking that the link is free…'
          : handle.status === 'empty'
            ? 'Add your link.'
            : (handle.error ?? 'Choose another link.')))
  const blocked = publish.check.refusals.length > 0

  // Publishing happens only on the Publish button: Enter in a field never
  // publishes.
  const noSubmit = (event: FormEvent) => event.preventDefault()
  const publishNow = () => {
    setTried(true)
    if (blocked || !formReady) return
    void publish.publish(form ? { name, saveHandle: handle.save } : null)
  }

  // The cover as the article page would draw it, or null.
  const coverShown = publish.cover
    ? safeImageSrc(publish.cover, deploymentSources())
    : null
  const shownHandle = form
    ? handle.handle || null
    : (publish.user?.username ?? null)
  const shownName = form ? name : (publish.user?.name ?? null)

  return held(
    <form className="qt-write-publish" onSubmit={noSubmit} noValidate>
      {form ? (
        <div className="qt-write-publish__form">
          <p className="qt-write-publish__lead">
            Your first article. Readers will see this name, and your page lives
            at the link.
          </p>
          <TextField
            label="Name"
            autoComplete="name"
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              if (!linkTyped)
                handle.setValue(handleBaseFromName(event.target.value) ?? '')
            }}
            error={tried ? nameError : null}
            maxLength={50}
          />
          {/* The link's answer arrives while the writer may already reach
              for Publish: it takes the hint's place, in room kept for two
              lines, so nothing under it moves. */}
          <TextField
            className="qt-write-publish__link"
            label="Your link"
            prefix={WRITER_LINK_PREFIX}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={handle.value}
            onChange={(event) => {
              handle.setValue(event.target.value)
              // Cleared: the name suggests one again.
              setLinkTyped(event.target.value.trim() !== '')
            }}
            error={linkError}
            errorAnnouncement="live"
            hint={
              linkError
                ? undefined
                : handle.status === 'available'
                  ? 'That link is free.'
                  : handle.status === 'checking'
                    ? 'Checking…'
                    : 'Letters, numbers and underscores.'
            }
          />
        </div>
      ) : null}

      {publish.cover ? (
        <div className="qt-write-publish__cover">
          <CoverThumb src={coverShown} />
          <span className="qt-write-publish__cover-label">
            Cover image
            {coverShown ? null : (
              <span className="qt-write-publish__cover-note">
                This image cannot be shown on Quilltip.
              </span>
            )}
          </span>
          <Button
            variant="quiet"
            aria-label="Remove cover image"
            onClick={publish.removeCover}
          >
            Remove
          </Button>
        </div>
      ) : null}
      {publish.tags.length ? (
        <div className="qt-write-publish__tags">
          <span className="qt-write-publish__cover-label">
            Tags
            <span className="qt-write-publish__tags-list">
              {(allTags
                ? publish.tags
                : publish.tags.slice(0, TAGS_SHOWN)
              ).join(', ')}
              {!allTags && publish.tags.length > TAGS_SHOWN ? (
                <>
                  {' '}
                  <button
                    type="button"
                    className="qt-write-publish__tags-more"
                    aria-expanded={false}
                    aria-label={`Show all ${publish.tags.length} tags`}
                    onClick={() => setAllTags(true)}
                  >
                    and {publish.tags.length - TAGS_SHOWN} more
                  </button>
                </>
              ) : null}
            </span>
          </span>
          <Button
            variant="quiet"
            aria-label="Remove tags"
            onClick={publish.removeTags}
          >
            Remove
          </Button>
        </div>
      ) : null}
      <LineCard
        line={publish.line}
        handle={shownHandle}
        name={shownName}
        title={publish.title}
      />
      <p className="qt-write-publish__note">
        {publish.shareLineLost
          ? 'The line you chose is no longer in the article, so the first full sentence is shown. To choose another, use Read it and tap a sentence.'
          : 'The line people see when the article is shared. To change it, use Read it and tap another sentence.'}
      </p>

      <div className="qt-write-publish__rows">
        <div className="qt-write-publish__row">
          <span className="qt-write-publish__row-title">Tips</span>
          <span className="qt-write-publish__row-text">
            {publish.tipsWords}
          </span>
        </div>
      </div>

      {blocked ? (
        <Notice tone="info" title="Not ready to publish">
          <ul className="qt-write-publish__reasons">
            {publish.check.refusals.map((refusal) => (
              <li key={refusal.reason}>{refusal.words}</li>
            ))}
          </ul>
        </Notice>
      ) : null}
      {publish.failure ? (
        <Notice
          tone={publish.alreadyLive ? 'info' : 'failure'}
          live
          action={
            publish.alreadyLive ? (
              <Button variant="secondary" href={publish.alreadyLive}>
                Go to your article
              </Button>
            ) : undefined
          }
        >
          {publish.failure}
        </Notice>
      ) : null}
      {blocked || publish.alreadyLive ? null : (
        <>
          <Button
            type="button"
            variant="primary"
            size="l"
            block
            loading={publish.busy}
            unavailable={notReady ?? undefined}
            onClick={publishNow}
          >
            Publish
          </Button>
          {/* Under the button, so the button never moves as the reason
              comes and goes. */}
          {notReady ? (
            <p className="qt-write-publish__note" aria-live="polite">
              {notReady}
            </p>
          ) : null}
        </>
      )}
    </form>
  )
}
