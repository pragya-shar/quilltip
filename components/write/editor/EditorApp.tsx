'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import type { Editor, JSONContent } from '@tiptap/core'
import { Button } from '@/system/components/Button'
import { Icon } from '@/system/components/Icon'
import { IconButton } from '@/system/components/IconButton'
import { Notice } from '@/system/components/Notice'
import { CloseIcon, EditIcon, ReadItIcon } from '@/system/icons'
import { firstPage } from '@/shell/firstPage'
import { useBodyImageUpload } from '@/hooks/write/useBodyImageUpload'
import { useDraft, type DraftAddress } from '@/hooks/write/useDraft'
import { useWriterAuth } from '@/hooks/write/useWriterAuth'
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

  const closeButton = (
    <IconButton icon={CloseIcon} label="Close" onClick={() => void close()} />
  )

  if (!session || session.loading) return <EditorFrame close={closeButton} />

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
  )

  return (
    <EditorFrame
      close={closeButton}
      status={<EditorStatus status={status} />}
      actions={actions}
    >
      {auth.userId && session.serverId ? (
        <RowBoundary onError={() => draft.accountRow(null)}>
          <AccountRowWatch
            serverId={session.serverId}
            userId={auth.userId}
            onRow={draft.accountRow}
          />
        </RowBoundary>
      ) : null}
      <div className="qt-write__column" data-reading={reading || undefined}>
        <EditorNotices
          notice={session.notice}
          status={status}
          upload={upload.state}
          onKeepEditing={() => void session.keepEditing()}
          onClose={() => void close()}
          onStopUpload={upload.stop}
          onDismissUpload={upload.dismiss}
        />
        {reading ? <ReadIt title={title} doc={doc} /> : null}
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
