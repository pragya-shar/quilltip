'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import type { Editor, JSONContent } from '@tiptap/core'
import { Button } from '@/system/components/Button'
import { Icon } from '@/system/components/Icon'
import { IconButton } from '@/system/components/IconButton'
import { Notice } from '@/system/components/Notice'
import { CloseIcon, EditIcon, ReadItIcon } from '@/system/icons'
import { showToast } from '@/system/toast'
import { firstPage } from '@/shell/firstPage'
import { openSignIn } from '@/shell/signIn'
import { sheetStack } from '@/shell/sheetStack'
import { getSafeReturnPath } from '@/lib/auth/safeReturnPath'
import { rememberPublish, takePublishIntent } from '@/lib/drafts/publishIntent'
import { useBodyImageUpload } from '@/hooks/write/useBodyImageUpload'
import { useDraft, type DraftAddress } from '@/hooks/write/useDraft'
import { useWriterAuth } from '@/hooks/write/useWriterAuth'
import { hasSentence } from '@/lib/drafts/shareLine'
import { EditorFrame } from '../EditorFrame'
import { AccountRowWatch } from './AccountRowWatch'
import { EditorNotices } from './EditorNotices'
import { EditorStatus } from './EditorStatus'
import { LinkSheet } from './LinkSheet'
import { ReadIt } from './ReadIt'
import { RowBoundary } from './RowBoundary'
import { TitleField } from './TitleField'
import { WritingSurface } from './WritingSurface'
import { WritingToolbar } from './WritingToolbar'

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
  const fileInput = useRef<HTMLInputElement>(null)
  const upload = useBodyImageUpload(editor)

  // The title shows what the session opened, and any newer version.
  const opened = useRef<string | null>(null)
  useEffect(() => {
    if (!session || session.loading) return
    const key = `${session.localId}:${session.serverId}`
    if (opened.current === key) return
    opened.current = key
    setTitle(session.record.title)
  }, [session, draft.version])
  useEffect(() => {
    draft.onReplace((doc: JSONContent, nextTitle: string) => {
      editor?.commands.setContent(doc, { emitUpdate: false })
      setTitle(nextTitle)
    })
  }, [draft, editor])

  // Signed out, the account has no copy to wait for.
  useEffect(() => {
    if (session?.loading && !auth.loading && !auth.userId)
      draft.accountRow(null)
  }, [session, auth.loading, auth.userId, draft])

  useEffect(() => {
    editor?.commands.setFocusMode(focus)
  }, [editor, focus])

  // After every edit the share line is looked up again by its words.
  const shareLine = session?.record.shareLine?.text ?? null
  const currentDoc = session?.editorDoc
  useEffect(() => {
    if (!session || !shareLine || session.held || session.locked) return
    if (hasSentence(currentDoc, shareLine)) return
    session.setShareLine(null)
    setShareLineLost(true)
  }, [session, shareLine, currentDoc])

  const close = useCallback(async () => {
    await draft.close()
    if (firstPage.navigated()) router.back()
    else router.push('/write')
  }, [draft, router])

  const openLink = useCallback(() => {
    if (!editor) return
    setLink({
      open: true,
      current:
        (editor.getAttributes('link').href as string | undefined) ?? null,
    })
  }, [editor])

  /** Publish: signed out, sign in first (the draft waits here); signed in,
   * the draft goes to the account and the sheet opens. */
  const openPublish = useCallback(async () => {
    if (!session) return
    if (!auth.userId) {
      rememberPublish(session.localId)
      const path = window.location.pathname
      if (!openSignIn({ kind: 'publish', draft: session.localId }))
        window.location.assign(
          `/login?next=${encodeURIComponent(getSafeReturnPath(path, '/write'))}`
        )
      return
    }
    if (session.record.ownerId === null) await session.addToAccount()
    void session.saveNow()
    sheetStack.open('write-publish', { session, shareLineLost })
  }, [auth.userId, session, shareLineLost])

  // Back from signing in after pressing Publish: the sheet opens again.
  useEffect(() => {
    if (!session || session.loading || auth.loading || !auth.userId) return
    if (takePublishIntent(session.localId)) void openPublish()
  }, [session, auth.loading, auth.userId, openPublish])

  const closeButton = (
    <IconButton icon={CloseIcon} label="Close" onClick={() => void close()} />
  )

  // The account's copy is followed from the start: an article id with no
  // copy on this device opens only once it arrives.
  const rowWatch =
    auth.userId && session?.serverId ? (
      <RowBoundary
        key={session.serverId}
        onError={() => draft.accountRow(null)}
      >
        <AccountRowWatch
          serverId={session.serverId}
          userId={auth.userId}
          onRow={draft.accountRow}
        />
      </RowBoundary>
    ) : null

  if (!session || session.loading)
    return (
      <>
        {rowWatch}
        <EditorFrame close={closeButton} />
      </>
    )

  const status = session.status
  if (draft.hidden || status.kind === 'gone')
    return (
      <EditorFrame close={closeButton}>
        <div className="qt-write__column">
          <Notice
            tone="info"
            title="This draft is not here."
            action={
              <Button variant="secondary" href="/write">
                Go to your desk
              </Button>
            }
          >
            It may have been deleted, or it belongs to another account.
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
        {reading ? 'Edit' : 'Read it'}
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
      close={closeButton}
      status={<EditorStatus status={status} />}
      actions={actions}
    >
      {rowWatch}
      <div className="qt-write__column" data-reading={reading || undefined}>
        <EditorNotices
          notice={session.notice}
          status={status}
          published={
            session.locked && session.serverId
              ? { articleId: session.serverId, title }
              : null
          }
          upload={upload.state}
          onKeepEditing={() => void session.keepEditing()}
          onClose={() => void close()}
          onStopUpload={upload.stop}
          onDismissUpload={upload.dismiss}
        />
        {reading ? (
          <ReadIt
            title={title}
            doc={doc}
            shareLine={shareLine}
            onChoose={(text) => {
              session.setShareLine({ text })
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
            }}
            onEnter={() => editor?.commands.focus('start')}
          />
          <WritingSurface
            key={session.localId}
            initial={doc}
            editable={editable}
            onChange={(next) => session.change({ doc: next })}
            onParsed={(parsed) => session.editorParsed(parsed)}
            onReady={setEditor}
            onLink={openLink}
            onImageFile={(file) => void upload.upload(file)}
          />
        </div>
      </div>
      {reading ? null : (
        <WritingToolbar
          editor={editor}
          doc={doc}
          editable={editable}
          focus={focus}
          onFocus={setFocus}
          onLink={openLink}
          onImage={() => fileInput.current?.click()}
          imageBlocked={
            auth.userId ? null : 'Sign in to add pictures to a draft.'
          }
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
          if (file) void upload.upload(file)
        }}
      />
      <LinkSheet
        key={link.open ? 'open' : 'closed'}
        open={link.open}
        current={link.current}
        onClose={() => setLink({ open: false, current: null })}
        onLink={(href) => {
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
            else editor.chain().focus().setLink({ href }).run()
          }
          setLink({ open: false, current: null })
        }}
        onUnlink={() => {
          editor?.chain().focus().unsetLink().run()
          setLink({ open: false, current: null })
        }}
      />
    </EditorFrame>
  )
}
