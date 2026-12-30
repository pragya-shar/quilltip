'use client'

import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react'
import { useConvex } from 'convex/react'
import { api } from '@/convex/_generated/api'
import { Button } from '@/system/components/Button'
import { Notice } from '@/system/components/Notice'
import { Skeleton } from '@/system/components/Skeleton'
import { Switch } from '@/system/components/Switch'
import { TextField } from '@/system/components/TextField'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { useHandleEditor } from '@/hooks/profile/useHandleEditor'
import { usePublish, type PublishProps } from '@/hooks/write/usePublish'
import { cleanProfileText, profileNameError } from '@/lib/profile/profileRules'
import {
  HANDLE_MAX_LENGTH,
  handleBaseFromName,
  handleFormatError,
} from '@/lib/profile/handleRules'
import { canLinkLine } from '@/lib/drafts/shareLine'
import { writerLinkHost } from '@/lib/drafts/writerLink'
import { LineCard } from '../LineCard'
import { EditorCover } from '../editor/EditorCover'
import { CoverThumb } from './CoverThumb'
import {
  deploymentSources,
  safeImageSrc,
} from '@/lib/tiptap/sanitizeReadingDoc'
import { useSettlingPresses } from '@/hooks/write/useSettlingPresses'
import { TipsStep } from './TipsStep'
import { usePasskeyPublish } from '@/hooks/write/usePasskeyPublish'
import { PASSKEY_PUBLISH_WORDS } from '@/lib/drafts/passkeyPublish'
import { permanentCopyWords } from '@/lib/drafts/permanentCopy'
import { focusDestination } from '@/system/inputModality'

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
  const convex = useConvex()
  // Signed out where passkeys can be made: the passkey publishes first,
  // email second.
  const passkey = usePasskeyPublish(publish.signedOut, publish.passkey)
  // Signed out, the site's signed-out check answers; without an answer the
  // link is checked once the writer has signed up, before anything is
  // published.
  const handle = useHandleEditor('', {
    check: !publish.signedOut,
    checkSignedOut: publish.signedOut,
  })
  const [name, setName] = useState('')
  // Until the writer types a link of their own, it follows the name (the
  // same check as a typed one; saved only by Publish).
  const [linkTyped, setLinkTyped] = useState(false)
  const [tried, setTried] = useState(false)
  const linkField = useRef<HTMLInputElement>(null)
  const failureNotice = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (publish.wrongAccount && publish.failure)
      focusDestination(failureNotice.current)
  }, [publish.wrongAccount, publish.failure])

  // Back from signing up with the name and link typed before it, on an
  // account this sign-in made (no name or chosen link yet): the same press
  // publishes once the link is checked free and the account has taken
  // them (keepFirstProfile). An offered permanent copy asks for a press
  // here. A taken link stops here with
  // the nearest free one filled in; the writer presses once more.
  const kept = publish.kept
  const newAccount =
    !publish.loading && !publish.signedOut && publish.check.needsNameAndLink
  const [carried, setCarried] = useState<'no' | 'filled' | 'done'>('no')
  const [takenLine, setTakenLine] = useState<string | null>(null)
  // The link as it is now, for an answer that arrives later.
  const linkValue = useRef(handle.value)
  linkValue.current = handle.value
  // A check with no answer (offline, say) is said, not left as checking.
  const [slowCheck, setSlowCheck] = useState(false)
  const checking = handle.status === 'checking'
  useEffect(() => {
    setSlowCheck(false)
    if (!checking) return
    const timer = setTimeout(() => setSlowCheck(true), SLOW_CHECK_MS)
    return () => clearTimeout(timer)
  }, [checking, handle.handle])
  useEffect(() => {
    if (!kept || !newAccount || carried !== 'no') return
    setName(kept.name)
    handle.setValue(kept.handle)
    setLinkTyped(true)
    setCarried('filled')
  }, [kept, newAccount, carried, handle])
  useEffect(() => {
    if (!kept || carried !== 'filled' || publish.covered) return
    if (handle.handle !== kept.handle) return
    const taken = () =>
      void nearestFree(convex, kept.handle).then((free) => {
        // The writer typed meanwhile: what they typed stays.
        if (linkValue.current.trim() !== kept.handle) return
        if (free) handle.setValue(free)
        setTakenLine(
          free
            ? `${kept.handle} is taken. ${free} is free and filled in; change it if you like, then publish.`
            : `${kept.handle} is taken. Choose another link, then publish.`
        )
        linkField.current?.focus()
      })
    if (handle.status === 'taken') {
      setCarried('done')
      taken()
      return
    }
    if (handle.status !== 'available') return
    // When a permanent copy is offered, the first publish awaits the same
    // explicit press as any other. The signed-out press could not opt in.
    if (publish.permanentCopy.checking || publish.permanentCopy.offered) return
    setCarried('done')
    // A draft still saving is no reason to stop: the publish waits for
    // the save (publishWhenSaved).
    const refused = publish.check.refusals.some(
      (refusal) => refusal.reason !== 'not-saved'
    )
    if (profileNameError(name) || refused) return
    // The account saves the name and link only for an account made
    // minutes ago with no chosen link; only then does Publish follow with
    // no press. Any refusal leaves them filled in, for the writer's press.
    void publish
      .keepFirstProfile(
        { name: cleanProfileText(name), handle: handle.handle },
        publish.forAccount
      )
      .then((answer) => {
        if (!answer) return
        if (answer.kept)
          void publish.publish(
            {
              saved: {
                name: cleanProfileText(name),
                username: answer.username,
              },
            },
            publish.forAccount
          )
        else if (answer.reason === 'taken') taken()
      })
  }, [kept, carried, handle, name, publish, convex])
  // Every tag that is published is shown: past the first few, behind a
  // count the writer opens.
  const [allTags, setAllTags] = useState(false)
  // After a passkey refusal, keep that note's room while a retry asks for
  // the passkey again so the button below does not move up under a second tap.
  const passkeyNote =
    passkey.note ?? (passkey.limited ? PASSKEY_PUBLISH_WORDS.busy : null)
  const [heldNote, setHeldNote] = useState<string | null>(null)
  if (passkeyNote !== null && heldNote !== passkeyNote) setHeldNote(passkeyNote)
  else if (!passkey.busy && passkeyNote === null && heldNote !== null)
    setHeldNote(null)
  // A second tap never presses what a result put in the first one's place.
  const settle = useSettlingPresses<HTMLDivElement>(
    [
      publish.loading,
      publish.busy,
      publish.failure ?? '',
      publish.alreadyLive ?? '',
      publish.published ? 'published' : '',
      passkey.busy,
      passkey.note ?? '',
    ].join('|')
  )
  // Keep the mounted sheet body under the cover once it has loaded at least
  // once, so a sign-in re-check never replaces the form or TipsStep with a
  // loading skeleton.
  const everLoaded = useRef(false)
  if (!publish.loading) everLoaded.current = true

  // Every step sits in one element, so the guard and cover follow the sheet.
  const held = (step: ReactNode) => (
    <EditorCover covered={publish.covered} stored={publish.stored} inSheet>
      <div ref={settle} className="qt-write-settle">
        {step}
      </div>
    </EditorCover>
  )

  if (publish.published)
    return held(
      <TipsStep
        articleId={publish.published.articleId}
        contentVersion={publish.published.contentVersion}
        title={publish.published.title}
        path={publish.published.path}
        onGo={publish.goToArticle}
        passage={publish.published.passage}
        permanentCopy={permanentCopyWords(publish.permanentCopy.status)}
        card={
          <LineCard
            line={publish.published.line}
            handle={publish.user?.username ?? (handle.handle || null)}
            name={publish.user?.name ?? (name || null)}
            title={publish.published.title}
          />
        }
      />
    )

  if (publish.loading && !everLoaded.current)
    return held(
      <div className="qt-write-publish" aria-busy="true" aria-label="Checking">
        <Skeleton shape="block" height="10rem" />
        <Skeleton width="70%" />
      </div>
    )

  const form = publish.check.needsNameAndLink
  const nameError = form ? profileNameError(name) : null
  const linkReady =
    handle.status === 'available' ||
    (publish.signedOut && handle.status === 'unchecked')
  const formReady = !form || (!nameError && linkReady)
  const linkError =
    tried || handle.status === 'taken' ? (handle.error ?? null) : null
  // Publish is not pressable until the name is given and the link is
  // checked free; the reason is said above it, as the writer types.
  const notReady = !form
    ? null
    : (nameError ??
      (linkReady
        ? null
        : handle.status === 'checking'
          ? slowCheck
            ? 'The link cannot be checked right now. Check your connection; Publish works once it is checked.'
            : 'Checking that the link is free…'
          : handle.status === 'empty'
            ? 'Add your link.'
            : (handle.error ?? 'Choose another link.')))
  const blocked = publish.check.refusals.length > 0

  // Publishing happens only on the Publish button: Enter in a field never
  // publishes.
  const noSubmit = (event: FormEvent) => event.preventDefault()
  const publishNow = () => {
    if (publish.covered) return
    setTried(true)
    if (blocked || !formReady) return
    // Signed out: sign up first; the name and link go with the press.
    if (publish.signIn) {
      publish.signIn({ name: cleanProfileText(name), handle: handle.handle })
      return
    }
    void publish.publish(
      form ? { name: cleanProfileText(name), saveHandle: handle.save } : null,
      publish.forAccount
    )
  }
  // From the tap itself: the system sheet opens with nothing awaited.
  const createWithPasskey = () => {
    if (publish.covered) return
    setTried(true)
    if (blocked || !formReady) return
    passkey.press({ name: cleanProfileText(name), handle: handle.handle })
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
          />
          {/* The link's answer arrives while the writer may already reach
              for Publish: it takes the hint's place, in room kept for two
              lines, so nothing under it moves. */}
          <TextField
            className="qt-write-publish__link"
            label="Your link"
            // The host alone: the field's styles draw the slash after it,
            // and drop a long host's start (write.css).
            prefix={writerLinkHost()}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={handle.value}
            onChange={(event) => {
              setTakenLine(null)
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
                    : handle.status === 'unchecked'
                      ? 'Checked when you publish.'
                      : 'Letters, numbers and underscores.'
            }
            ref={linkField}
          />
          {takenLine ? (
            <p className="qt-write-publish__note" role="status">
              {takenLine}
            </p>
          ) : null}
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
          ? 'We couldn’t identify the exact line you chose. Choose it again in Read it, or share the whole article.'
          : !publish.line
            ? 'After publishing you can copy the article link.'
            : !canLinkLine(publish.line)
              ? 'This sentence is too long for a link. Choose a shorter one in Read it or share the whole article.'
              : 'Share a link straight to these words after publishing. To change them, tap another sentence in Read it.'}
      </p>

      <div className="qt-write-publish__rows">
        <div className="qt-write-publish__row">
          <span className="qt-write-publish__row-title">Tips</span>
          <span className="qt-write-publish__row-text">
            {publish.tipsWords(passkey.offer)}
          </span>
        </div>
        {publish.permanentCopy.offered ? (
          <Switch
            label="Keep a permanent copy"
            description="The copy is public, and nobody can remove it."
            checked={publish.permanentCopy.chosen}
            onChange={publish.permanentCopy.toggle}
            pending={publish.busy}
          />
        ) : null}
      </div>

      {blocked ? (
        <Notice tone="info" title="Not ready to publish">
          {/* The role: Safari drops a list's role with its markers. */}
          {/* eslint-disable-next-line jsx-a11y/no-redundant-roles -- Safari */}
          <ul className="qt-write-publish__reasons" role="list">
            {publish.check.refusals.map((refusal) => (
              <li key={refusal.reason}>{refusal.words}</li>
            ))}
          </ul>
        </Notice>
      ) : null}
      {publish.failure ? (
        <div
          ref={publish.wrongAccount ? failureNotice : undefined}
          tabIndex={publish.wrongAccount ? -1 : undefined}
        >
          <Notice
            tone={publish.alreadyLive ? 'info' : 'failure'}
            live={!publish.wrongAccount}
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
        </div>
      ) : null}
      {blocked || publish.alreadyLive || publish.wrongAccount ? null : (
        <>
          {/* The passkey leads only once the switch answers open; until
              then, and anywhere passkeys cannot be made, the sheet is the
              email one, with Publish ready at once. */}
          {passkey.offer !== true ? (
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
          ) : (
            <>
              {/* After a choice, its note goes above the actions; while a
                  retry asks for the passkey again, keep that note's room so
                  the button does not move up under a second tap. */}
              {passkeyNote ? (
                <p
                  id="write-publish-passkey-note"
                  className="qt-write-publish__note"
                  role="status"
                >
                  {passkeyNote}
                </p>
              ) : heldNote ? (
                <p
                  className="qt-write-publish__note qt-write-details__room"
                  aria-hidden="true"
                  data-words={heldNote}
                />
              ) : null}
              {/* Once the lost answer cannot be sent again, or the press was
                  refused as signed in, no tap here can publish: I have an
                  account leads instead. */}
              {passkey.spent || passkey.signedIn ? null : (
                <Button
                  type="button"
                  variant="primary"
                  size="l"
                  block
                  // While the passkey's code and challenge load.
                  loading={passkey.busy}
                  unavailable={
                    notReady ??
                    (passkey.limited ? PASSKEY_PUBLISH_WORDS.busy : undefined)
                  }
                  aria-describedby={
                    passkeyNote ? 'write-publish-passkey-note' : undefined
                  }
                  onClick={createWithPasskey}
                >
                  {passkey.resend
                    ? PASSKEY_PUBLISH_WORDS.sendAgain
                    : PASSKEY_PUBLISH_WORDS.primary}
                </Button>
              )}
            </>
          )}
          {publish.signIn ? (
            <Button
              type="button"
              variant={passkey.spent || passkey.signedIn ? 'primary' : 'quiet'}
              size="l"
              block
              onClick={() => publish.signIn?.(null)}
            >
              I have an account
            </Button>
          ) : null}
          {passkey.offer ? (
            <>
              <p className="qt-write-publish__note">
                {PASSKEY_PUBLISH_WORDS.fine}
              </p>
              <Button
                type="button"
                variant="quiet"
                size="l"
                block
                unavailable={notReady ?? undefined}
                onClick={publishNow}
              >
                {PASSKEY_PUBLISH_WORDS.email}
              </Button>
              <p className="qt-write-publish__note">
                {PASSKEY_PUBLISH_WORDS.emailNoTips}
              </p>
            </>
          ) : null}
          {/* The reason, under the buttons, in room kept for two lines
              while the form is shown: the sheet grows from the bottom, so
              a line coming and going would move Publish. */}
          {form ? (
            <p className="qt-write-publish__reason" aria-live="polite">
              {/* Said once: not again when the link's own error says it. */}
              {notReady !== linkError ? notReady : null}
            </p>
          ) : null}
        </>
      )}
    </form>
  )
}

/** How long a link check may go unanswered before the sheet says so. */
const SLOW_CHECK_MS = 6_000

/** The nearest free form of a link that was taken (`link_2`, `link_3`…),
 * by the account's own check; null when none of the first few is free. */
async function nearestFree(
  convex: ReturnType<typeof useConvex>,
  handle: string
): Promise<string | null> {
  for (let n = 2; n <= 9; n++) {
    const suffix = `_${n}`
    const candidate = `${handle.slice(0, HANDLE_MAX_LENGTH - suffix.length)}${suffix}`
    if (handleFormatError(candidate)) continue
    const answer = await convex
      .query(api.handles.checkHandle, { handle: candidate })
      .catch(() => null)
    if (answer?.status === 'available') return candidate
  }
  return null
}
