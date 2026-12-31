'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import type { Editor, JSONContent } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { caretNear } from '@/lib/editor/caretPlace'
import { editableDoc } from '@/lib/editor/storedDoc'
import { clearMissingPicture } from '@/lib/editor/extensions/MissingPictures'
import { Button } from '@/system/components/Button'
import { Icon } from '@/system/components/Icon'
import { Notice } from '@/system/components/Notice'
import { EditIcon, ReadItIcon } from '@/system/icons'
import { showToast } from '@/system/toast'
import { firstPage } from '@/shell/firstPage'
import { SIGN_IN_SHEET, openSignIn, signInHref } from '@/shell/signIn'
import { sheetStack } from '@/shell/sheetStack'
import { draftIntent, publishIntent } from '@/lib/drafts/signInIntent'
import {
  keptFields,
  passkeyPublishHooks,
  signInModeFor,
} from '@/lib/drafts/resumedPublish'
import { saveIntent } from '@/lib/auth/intent'
import { useResumedIntentWithOrigin } from '@/hooks/auth/useResumedIntent'
import { provideRegistrar } from '../sheets/tips/registrar'

// Turning tips on (the wallet kit with it) loads on the writer's press, from
// the editor's own code: the Publish sheet's code does not name it.
provideRegistrar(() => import('../sheets/tips/registerTips'))
import { useBodyImageUpload } from '@/hooks/write/useBodyImageUpload'
import { offline } from '@/hooks/write/useCheckCover'
import { useDraft, type DraftAddress } from '@/hooks/write/useDraft'
import type { AccountRow } from '@/lib/drafts/accountErrors'
import {
  CHECKING_FOR_PICTURES,
  CHECKING_FOR_PUBLISH,
  OFFLINE_FOR_PICTURES,
  OFFLINE_WORDS,
} from '@/lib/drafts/checkWords'
import { needsAdding } from '@/lib/drafts/record'
import { SETTLE_DOC_MS } from '@/hooks/write/useSettledDoc'
import { useWriterAuth } from '@/hooks/write/useWriterAuth'
import { useCaretPlace } from '@/hooks/write/useCaretPlace'
import { LOST_SHARE_LINE, publishedSentence } from '@/lib/drafts/shareLine'
import { EditorFrame } from '../EditorFrame'
import { AccountRowWatch } from './AccountRowWatch'
import { EditorCover } from './EditorCover'
import { EditorNotices, notSavedText } from './EditorNotices'
import { EditorStatus } from './EditorStatus'
import { LinkSheet } from './LinkSheet'
import { ReadIt } from './ReadIt'
import { RowBoundary } from './RowBoundary'
import { SignedOutNotice } from './SignedOutNotice'
import { TitleField } from './TitleField'
import { WritingSurface } from './WritingSurface'
import { WritingToolbar } from './WritingToolbar'
import { noteLeaving } from '@/shell/address'

const ROW_RETRY_MS = 5_000
/** Reads of the account's copy tried before the editor stops and says so
 * (a wrong address fails every time; its error text may be withheld). */
const ROW_ATTEMPTS = 4
const SIGN_IN_FOR_PICTURES = 'Sign in to add pictures to a draft.'

/** The account refused the address itself: it is not a draft id. Where
 * the error's text is withheld this says no, and the bounded retries
 * stop instead. */
function isNotADraftId(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /ArgumentValidationError|does not match validator/i.test(message)
}

/**
 * The editor, loaded after the screen's first paint: the title and body,
 * the save status, Read it, and the toolbar above the keyboard. Close
 * stores the draft on this device and starts the account save; it does
 * not wait for the account.
 */
export default function EditorApp({ address }: { address: DraftAddress }) {
  const router = useRouter()
  const auth = useWriterAuth()
  const draft = useDraft(address, auth)
  const session = draft.session
  const covered = draft.checking
  const coveredRef = useRef(covered)
  coveredRef.current = covered
  /** Why no picture can be added now, or null. */
  const noPictures = auth.userId
    ? null
    : auth.loading
      ? offline()
        ? OFFLINE_FOR_PICTURES
        : CHECKING_FOR_PICTURES
      : SIGN_IN_FOR_PICTURES
  // Keep PublishSheet mounted and covered while sign-in is being re-checked,
  // and close it immediately if the check settles signed out or on another
  // account (when the editor unmounts before the cover lifts).
  const unavailableToViewer =
    !!session &&
    ((session.ownerSignedOut && !draft.holdingTyping) ||
      draft.hidden ||
      session.status.kind === 'gone')
  useEffect(() => {
    if (unavailableToViewer) sheetStack.close('write-publish')
  }, [unavailableToViewer])
  const [editor, setEditor] = useState<Editor | null>(null)
  const [title, setTitle] = useState('')
  const [reading, setReading] = useState(false)
  const [focus, setFocus] = useState(false)
  const [link, setLink] = useState<{ open: boolean; current: string | null }>({
    open: false,
    current: null,
  })
  /** The chosen share line went with an edit (the Publish sheet says so). */
  const [shareLineLost, setShareLineLost] = useState(false)
  /** The draft whose kept Publish the account did not take, until Publish
   * is pressed again. */
  const [notPublished, setNotPublished] = useState<typeof session>(null)
  /** The draft being added to the writer's account, and the one that the
   * account did not take, until the next press. */
  const [adding, setAdding] = useState<typeof session>(null)
  const [notAdded, setNotAdded] = useState<typeof session>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const upload = useBodyImageUpload(editor)
  // Back where the writer left off (never on a new draft: it starts at its
  // title).
  useCaretPlace(editor, session, {
    loaded: !!session && !session.loading,
    restore:
      !!session && !session.held && !session.locked && address.kind !== 'new',
  })

  // The title shows what the session opened, and any newer version.
  const opened = useRef<string | null>(null)
  useEffect(() => {
    // Not while the draft is not here: signing in may still open it.
    if (!session || session.loading || session.status.kind === 'gone') return
    const key = `${session.localId}:${session.serverId}`
    if (opened.current === key) return
    opened.current = key
    setTitle(session.record.title)
  }, [session, draft.version])
  useEffect(() => {
    draft.onReplace((doc: JSONContent, nextTitle: string) => {
      editor?.commands.setContent(editableDoc(doc), { emitUpdate: false })
      setTitle(nextTitle)
    })
  }, [draft, editor])

  // Signed out, the account has no copy to wait for: the device copy shows
  // as it is (signed out is not the same as "the account has none").
  useEffect(() => {
    if (session?.loading && !auth.loading && !auth.userId)
      session.accountUnknown()
  }, [session, auth.loading, auth.userId])

  // A failed read of the account's copy is tried again a few times; it
  // never reads as "the draft is gone". An address the account says is not
  // a draft id is not here.
  const [rowAttempt, setRowAttempt] = useState(0)
  const [rowGaveUp, setRowGaveUp] = useState(false)
  /** Failed reads since the last success or Try again. */
  const rowFailures = useRef(0)
  const rowError = useCallback(
    (error: unknown) => {
      if (isNotADraftId(error)) {
        draft.accountRow(null)
        return
      }
      session?.accountUnreadable()
      rowFailures.current += 1
      if (rowFailures.current >= ROW_ATTEMPTS) {
        setRowGaveUp(true)
        return
      }
      window.setTimeout(() => setRowAttempt((n) => n + 1), ROW_RETRY_MS)
    },
    [draft, session]
  )
  const accountRow = draft.accountRow
  const onRow = useCallback(
    (row: AccountRow | null) => {
      rowFailures.current = 0
      accountRow(row)
    },
    [accountRow]
  )
  const readAgain = useCallback(() => {
    rowFailures.current = 0
    setRowGaveUp(false)
    setRowAttempt((n) => n + 1)
  }, [])

  /** Signs in over this page, or on the sign-in page, back to this draft.
   * When the sheet closes the account is asked again (the writer may be
   * the same as before, whose session the account said had ended). */
  const signIn = useCallback(() => {
    const path = window.location.pathname
    const intent = session
      ? draftIntent({ path, draftId: session.localId })
      : null
    if (!openSignIn(intent)) {
      // No sheet here: the sign-in page, in this app (no full load), which
      // comes back to this draft.
      if (intent) saveIntent(intent)
      noteLeaving()
      router.push(signInHref(path))
      return
    }
    const off = sheetStack.subscribe(() => {
      if (sheetStack.get().some((e) => e.id === SIGN_IN_SHEET && e.open)) return
      off()
      session?.retryNow()
    })
  }, [router, session])

  useEffect(() => {
    editor?.commands.setFocusMode(focus)
  }, [editor, focus])

  // After edits the share line is looked up again by its words: when
  // typing pauses, and at once before Publish.
  const shareLine = session?.record.shareLine ?? null
  const checkShareLine = useCallback(() => {
    if (!session || !shareLine || session.held || session.locked) return
    if (publishedSentence(session.editorDoc, shareLine)) return
    if (shareLine.text) session.setShareLine(LOST_SHARE_LINE)
    setShareLineLost(true)
  }, [session, shareLine])
  useEffect(() => {
    if (!session || !shareLine) return
    checkShareLine()
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = session.subscribe(() => {
      clearTimeout(timer)
      timer = setTimeout(checkShareLine, SETTLE_DOC_MS)
    })
    return () => {
      clearTimeout(timer)
      off()
    }
  }, [session, shareLine, checkShareLine])

  const close = useCallback(async () => {
    await draft.close()
    noteLeaving()
    if (firstPage.navigated()) router.back()
    else router.push('/write')
  }, [draft, router])

  // Read when called: the link shortcut is bound once, when the editor is
  // built, before the editor exists.
  const editorRef = useRef<Editor | null>(null)
  useEffect(() => {
    editorRef.current = editor
  }, [editor])
  const openLink = useCallback(() => {
    if (coveredRef.current) return
    const current = editorRef.current
    if (!current) return
    setLink({
      open: true,
      current:
        (current.getAttributes('link').href as string | undefined) ?? null,
    })
  }, [])

  // The body's handlers keep their identity, so typing never re-renders
  // the writing surface.
  const onBodyChange = useCallback(
    (next: JSONContent) => {
      session?.change({ doc: next })
      if (coveredRef.current) session?.pageHidden()
    },
    [session]
  )
  const onBodyParsed = useCallback(
    (parsed: JSONContent) => session?.editorParsed(parsed),
    [session]
  )
  const picture = useRef({ blocked: noPictures, upload })
  useEffect(() => {
    picture.current = { blocked: noPictures, upload }
  })
  // Upload where a pasted picture was not added: the line goes, the caret
  // goes to its place, and the picture chosen is put there.
  // Signed out, the line stays and says what adding a picture needs.
  const onUploadPicture = useCallback((pos: number, id: string) => {
    if (coveredRef.current) return
    const current = editorRef.current
    if (!current) return
    if (picture.current.blocked) {
      picture.current.upload.refuse(picture.current.blocked)
      return
    }
    current.view.dispatch(
      clearMissingPicture(
        current.state.tr.setSelection(
          caretNear(current.state.doc.resolve(pos))
        ),
        id
      )
    )
    fileInput.current?.click()
  }, [])

  const onImageFile = useCallback((file: File) => {
    if (coveredRef.current) return
    const { blocked, upload: current } = picture.current
    if (blocked) current.refuse(blocked)
    else void current.upload(file)
  }, [])

  /** How often a signed-in press opened Publish. A press that waited for the
   * account opens nothing if another one opened it meanwhile. */
  const openings = useRef(0)

  /** Publish: signed out, sign in first (the draft waits here); signed in,
   * the draft goes to the account and the sheet opens. When `forAccount` is
   * set (a kept press back from sign-in), an unowned draft waits for the
   * account's confirmation before taking an owner or opening the sheet. */
  const openPublish = useCallback(
    async (kept?: { name: string; handle: string }, forAccount?: string) => {
      if (!session || coveredRef.current) return
      if (auth.loading) {
        showToast({
          title: 'Not published yet',
          description: offline() ? OFFLINE_WORDS : CHECKING_FOR_PUBLISH,
        })
        return
      }
      setNotPublished(null)
      setNotAdded(null)
      // The line chosen in Read it, looked up now: typing may not have
      // paused.
      const lost =
        shareLineLost ||
        (shareLine !== null &&
          !session.held &&
          !session.locked &&
          !publishedSentence(session.editorDoc, shareLine))
      checkShareLine()
      if (!auth.userId) {
        if (forAccount !== undefined) return
        // Signed out, the sheet asks for the name and link first; its
        // Publish signs the writer up, keeping the press, the name and the
        // link until it is back on this page (lib/auth/intent.ts), and the
        // publish follows with no second press.
        sheetStack.open('write-publish', {
          session,
          shareLineLost: lost,
          signIn: (fields: { name: string; handle: string } | null) => {
            const path = window.location.pathname
            // An existing writer ("I have an account") keeps only the
            // press: their account already has a name and a link.
            const intent = publishIntent({
              path,
              draftId: session.localId,
              ...(fields ?? {}),
            })
            sheetStack.close('write-publish')
            // A newcomer's Publish opens on creating an account; "I have
            // an account" on signing in.
            if (!openSignIn(intent, { mode: signInModeFor(fields) })) {
              if (intent) saveIntent(intent)
              noteLeaving()
              router.push(signInHref(path))
            }
          },
          // "Create a passkey and publish": kept as for an email sign-up;
          // the passkey that makes the account marks it created, so the
          // publish follows (the resume below) with no second press.
          passkey: passkeyPublishHooks({
            draftId: session.localId,
            path: () => window.location.pathname,
            close: () => sheetStack.close('write-publish'),
          }),
        })
        return
      }
      const before = openings.current
      // The writer's own draft, too, waits for the account before the sheet.
      const adds = forAccount ?? (session.writersOwn ? auth.userId : undefined)
      if (adds !== undefined) {
        if (adds !== auth.userId) return
        if (needsAdding(session.record)) {
          const claimed = await session.addToAccount({ forAccount: adds })
          if (!claimed) {
            if (!session.left) setNotPublished(session)
            return
          }
        } else if (session.record.ownerId !== adds) {
          return
        }
      } else if (needsAdding(session.record)) {
        await session.addToAccount()
        // The writer went to another page while the account answered, or is
        // not the one signed in any more.
        if (session.left || session.signedInAs !== auth.userId) return
      }
      // Another press opened it in the wait: the writer may have closed it.
      if (openings.current !== before) return
      openings.current += 1
      void session.saveNow()
      sheetStack.open('write-publish', {
        session,
        shareLineLost: lost,
        ...(kept ? { kept } : {}),
        ...(forAccount !== undefined ? { forAccount } : {}),
      })
    },
    [
      auth.loading,
      auth.userId,
      router,
      session,
      shareLineLost,
      shareLine,
      checkShareLine,
    ]
  )

  /** Add to your account, on a draft that no account has. */
  const addDraft = useCallback(async () => {
    if (!session || !auth.userId) return
    setNotPublished(null)
    setNotAdded(null)
    setAdding(session)
    try {
      const added = await session.addToAccount({ forAccount: auth.userId })
      if (!added && !session.left) setNotAdded(session)
    } finally {
      setAdding(null)
    }
  }, [auth.userId, session])

  // Back from signing in after pressing Publish: the sheet opens again,
  // once, for this draft. The name and link typed before signing up go
  // with it (and publish with no second press) only when that sign-in made
  // the account; any other account presses Publish itself.
  const resumedWithOrigin = useResumedIntentWithOrigin('publish')
  const resumed = resumedWithOrigin?.intent ?? null
  const reopened = useRef<string | null>(null)
  useEffect(() => {
    if (!resumed || !resumedWithOrigin || !session || session.loading) return
    // Covered, the press would be lost (openPublish): it waits.
    if (auth.loading || !auth.userId || covered) return
    if (resumedWithOrigin.account !== auth.userId) return
    const ids = [session.localId, session.serverId]
    if (!ids.includes(resumed.draftId)) return
    if (reopened.current === resumed.draftId) return
    reopened.current = resumed.draftId
    void openPublish(keptFields(resumedWithOrigin), resumedWithOrigin.account)
  }, [
    resumed,
    resumedWithOrigin,
    session,
    auth.loading,
    auth.userId,
    covered,
    openPublish,
  ])

  // The shell's Close stores the draft first, then goes back or to the desk.
  const storeAndLeave = useCallback(() => draft.close(), [draft])

  // The account's copy is followed from the start: an article id with no
  // copy on this device opens only once it arrives.
  const rowWatch =
    auth.userId && session?.serverId ? (
      <RowBoundary key={`${session.serverId}:${rowAttempt}`} onError={rowError}>
        <AccountRowWatch
          serverId={session.serverId}
          userId={auth.userId}
          onRow={onRow}
        />
      </RowBoundary>
    ) : null

  // An account draft with no copy on this device, and no one signed in:
  // nothing can open it here until the writer signs in, so say that, never
  // an empty page or "not here". Nothing of it is stored here meanwhile
  // (lib/drafts/record.ts, unownedAccountCopy).
  if (
    address.kind === 'account' &&
    !auth.loading &&
    !auth.userId &&
    (!session || session.loading || session.status.kind === 'gone')
  )
    return (
      <EditorFrame onClose={storeAndLeave}>
        <div className="qt-write__column">
          <SignedOutNotice onSignIn={signIn} inAccount />
        </div>
      </EditorFrame>
    )

  if (!session || session.loading)
    return (
      <>
        {rowWatch}
        <EditorFrame onClose={storeAndLeave}>
          {rowGaveUp ? (
            <div className="qt-write__column">
              <Notice
                tone="info"
                title="This draft could not be opened."
                action={
                  <div className="qt-write__notice-actions">
                    <Button variant="primary" onClick={readAgain}>
                      Try again
                    </Button>
                    <Button variant="secondary" href="/write">
                      Go to your desk
                    </Button>
                  </div>
                }
              >
                Your account did not give it: the address may not be one of your
                drafts, or your account is not answering.
              </Notice>
            </div>
          ) : session?.rowTrouble ? (
            <div className="qt-write__column">
              <Notice tone="info" title="Your draft could not be read.">
                Your account did not answer. Trying again in a moment.
              </Notice>
            </div>
          ) : draft.slow ? (
            <div className="qt-write__column">
              <Notice
                tone="info"
                title="Your drafts on this device are not answering."
                action={
                  <div className="qt-write__notice-actions">
                    {address.kind !== 'new' ? (
                      <Button variant="primary" href="/write/new">
                        Start a new draft
                      </Button>
                    ) : null}
                    <Button variant="secondary" href="/write">
                      Go to your desk
                    </Button>
                  </div>
                }
              >
                Another Quilltip page in this browser may be holding them: a
                tab, or a page the browser kept from earlier. This draft opens
                on its own once they answer.
              </Notice>
            </div>
          ) : null}
        </EditorFrame>
      </>
    )

  const status = session.status
  // The writer's draft, and the session ended: say so, and the way back.
  // Keep the surface mounted only while an automatic retirement reload is
  // briefly waiting for active typing to pause so no keystrokes are lost.
  if (session.ownerSignedOut && !draft.holdingTyping)
    return (
      <EditorFrame onClose={storeAndLeave}>
        <div className="qt-write__column">
          <SignedOutNotice
            onSignIn={signIn}
            notSaved={
              status.kind === 'not-saved'
                ? notSavedText(status.sameDraft)
                : draft.saveStalled
                  ? notSavedText()
                  : undefined
            }
          />
        </div>
      </EditorFrame>
    )
  if (draft.hidden || status.kind === 'gone')
    return (
      <EditorFrame onClose={storeAndLeave}>
        <div className="qt-write__column">
          <Notice
            tone="info"
            title={
              session.keptForAnother
                ? 'This draft is kept for another account'
                : 'This draft is not here.'
            }
            action={
              <Button variant="secondary" href="/write">
                Go to your desk
              </Button>
            }
          >
            {session.keptForAnother
              ? `It is on this device. Sign in with the account that ${session.writersOwn ? 'wrote it' : 'pressed Publish on it'} to see it again.`
              : 'It may have been deleted, or it belongs to another account.'}
          </Notice>
        </div>
      </EditorFrame>
    )

  const editable = !session.held && !session.locked
  const doc = session.editorDoc
  const actions = (
    <>
      <button
        type="button"
        className="qt-write__chip"
        onClick={() => {
          if (!reading) void session.saveNow()
          setReading(!reading)
        }}
      >
        <Icon icon={reading ? EditIcon : ReadItIcon} size={20} />
        <span className="qt-write__chip-label">
          {reading ? 'Edit' : 'Read it'}
        </span>
      </button>
      {session.locked ? null : (
        <button
          type="button"
          className="qt-write__publish"
          onClick={() => void openPublish()}
        >
          Publish
        </button>
      )}
    </>
  )

  return (
    <EditorFrame
      onClose={storeAndLeave}
      status={<EditorStatus status={status} />}
      actions={actions}
      covered={covered}
    >
      <EditorCover covered={covered} stored={draft.stored}>
        {rowWatch}
        <div className="qt-write__column" data-reading={reading || undefined}>
          <EditorNotices
            notice={session.notice}
            status={status}
            refusedForAnother={session.refusedForAnother}
            own={session.writersOwn}
            adding={adding === session}
            notAdded={notAdded === session}
            onAdd={() => void addDraft()}
            rowTrouble={session.rowTrouble}
            rowStopped={rowGaveUp}
            onReadAgain={readAgain}
            notPublished={notPublished === session}
            published={
              session.locked && session.serverId
                ? { articleId: session.serverId, title }
                : null
            }
            upload={upload.state}
            onKeepEditing={() => void session.keepEditing()}
            onClose={() => void close()}
            onSignIn={signIn}
            signedIn={!!auth.userId}
            onStopUpload={upload.stop}
            onDismissUpload={upload.dismiss}
          />
          {reading ? (
            <ReadIt
              title={title}
              doc={doc}
              shareLine={shareLine}
              onChoose={(choice) => {
                session.setShareLine(choice)
                setShareLineLost(false)
                showToast({
                  title: 'Share line chosen',
                  description: 'It goes on the card when you publish.',
                  tone: 'done',
                })
              }}
            />
          ) : null}
          <div className="qt-write__writing" hidden={reading}>
            <TitleField
              value={title}
              editable={editable}
              onChange={(next) => {
                setTitle(next)
                session.change({ title: next })
                if (coveredRef.current) session.pageHidden()
              }}
              onEnter={() => editor?.commands.focus('start')}
              // A new draft starts at its title: the writer asked to write.
              focusOnOpen={address.kind === 'new' && editable}
            />
            <WritingSurface
              key={session.surface}
              initial={doc}
              editable={editable}
              onChange={onBodyChange}
              onParsed={onBodyParsed}
              onReady={setEditor}
              onLink={openLink}
              onImageFile={onImageFile}
              onUploadPicture={onUploadPicture}
            />
          </div>
        </div>
        {reading ? null : (
          <WritingToolbar
            editor={editor}
            session={session}
            editable={editable}
            focus={focus}
            onFocus={setFocus}
            onLink={openLink}
            onImage={() => fileInput.current?.click()}
            imageBlocked={noPictures}
          />
        )}
        <input
          ref={fileInput}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) onImageFile(file)
          }}
        />
      </EditorCover>
      <LinkSheet
        key={link.open ? 'open' : 'closed'}
        open={link.open}
        current={link.current}
        covered={covered}
        stored={draft.stored}
        onClose={() => setLink({ open: false, current: null })}
        onLink={(href) => {
          if (coveredRef.current) return
          if (editor) {
            const { empty } = editor.state.selection
            if (empty && !link.current)
              editor
                .chain()
                .focus()
                .insertContent({
                  type: 'text',
                  text: href.replace(/^mailto:/, ''),
                  marks: [{ type: 'link', attrs: { href } }],
                })
                .run()
            else {
              // The linked words stay; the caret goes to their end, so the
              // next key writes after the link instead of over it.
              const chain = editor.chain().focus()
              if (link.current) chain.extendMarkRange('link')
              chain
                .setLink({ href })
                .command(({ tr }) => {
                  tr.setSelection(TextSelection.create(tr.doc, tr.selection.to))
                  return true
                })
                .run()
            }
          }
          setLink({ open: false, current: null })
        }}
        onUnlink={() => {
          if (coveredRef.current) return
          editor?.chain().focus().unsetLink().run()
          setLink({ open: false, current: null })
        }}
      />
    </EditorFrame>
  )
}
