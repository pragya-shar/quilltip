'use client'

/**
 * Adding a picture to the body: a chosen, pasted or dropped image file is
 * checked, made smaller, uploaded to this deployment's storage with
 * progress, and placed where the caret was when it was chosen. That place
 * moves with the text while the writer keeps typing (`PicturePlace`), and
 * nothing of it is in the document until the picture is. One picture at a
 * time: a second while one is on its way is refused, and the writer is
 * told. The writer can stop it. A picture is never stored as data.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useConvex } from 'convex/react'
import type { Editor } from '@tiptap/core'
import { showToast } from '@/system/toast'
import {
  clearPicturePlace,
  markPicturePlace,
  picturePlace,
} from '@/lib/editor/extensions/PicturePlace'
import { checkedImageAttrs } from '@/lib/editor/extensions/ResizableImage'
import { deploymentSources } from '@/lib/tiptap/sanitizeReadingDoc'
import { UnreadableImageError } from '@/lib/imageShrink'
import { PICTURE_REFUSED_COPY } from '@/lib/security/pictureRefusal'
import {
  compressImage,
  isAbortError,
  uploadFile,
  validateImageUploadFile,
} from '@/lib/upload'

export type UploadState =
  | { kind: 'idle' }
  | { kind: 'uploading'; percent: number }
  | { kind: 'failed'; message: string }

/** Said when a picture does not upload and the same file can go through. One
 * that cannot has its own sentence (`PICTURE_REFUSED_COPY`). */
export const UPLOAD_FAILED = 'The picture did not upload. Try again.'

export const ONE_AT_A_TIME =
  'One picture at a time. Add the next one when this one is in.'

async function sizeOf(
  file: File
): Promise<{ width: number; height: number } | null> {
  try {
    const bitmap = await createImageBitmap(file)
    const size = { width: bitmap.width, height: bitmap.height }
    bitmap.close()
    return size
  } catch {
    return null
  }
}

let nextPlace = 0

export function useBodyImageUpload(editor: Editor | null) {
  const convex = useConvex()
  const [state, setState] = useState<UploadState>({ kind: 'idle' })
  const current = useRef<{ controller: AbortController; place: string } | null>(
    null
  )

  useEffect(() => () => current.current?.controller.abort(), [])

  const unmark = useCallback(
    (place: string) => {
      if (editor && !editor.isDestroyed)
        editor.view.dispatch(clearPicturePlace(editor.state, place))
    },
    [editor]
  )

  const upload = useCallback(
    async (file: File) => {
      if (!editor) return
      if (current.current) {
        showToast({ title: ONE_AT_A_TIME, tone: 'info' })
        return
      }
      const valid = validateImageUploadFile(file)
      if (!valid.ok) {
        setState({ kind: 'failed', message: valid.error })
        return
      }
      const controller = new AbortController()
      const place = `picture-${++nextPlace}`
      current.current = { controller, place }
      editor.view.dispatch(
        markPicturePlace(editor.state, place, editor.state.selection.from)
      )
      setState({ kind: 'uploading', percent: 0 })
      try {
        const small = await compressImage(file, 1600, 0.82, controller.signal)
        const size = await sizeOf(small)
        const result = await uploadFile(
          small,
          convex,
          'article_image',
          undefined,
          (progress) =>
            setState({ kind: 'uploading', percent: progress.percentage }),
          controller.signal
        )
        if (!result.success || !result.url) {
          // Our own sentence: the server's text is not for the writer.
          setState({
            kind: 'failed',
            message: result.refused ? PICTURE_REFUSED_COPY : UPLOAD_FAILED,
          })
          return
        }
        const attrs = checkedImageAttrs(
          { src: result.url, width: size?.width, height: size?.height },
          deploymentSources()
        )
        // Its place now, after the writer's typing; where the caret is when
        // the text around that place was deleted.
        const at = picturePlace(editor.state, place)
        const pos = at ?? editor.state.selection.from
        const placed =
          attrs !== null &&
          editor.commands.insertContentAt(
            pos,
            { type: 'resizableImage', attrs },
            { updateSelection: false }
          )
        setState(
          placed
            ? { kind: 'idle' }
            : {
                kind: 'failed',
                message: 'The picture could not be placed. Try again.',
              }
        )
      } catch (error) {
        if (isAbortError(error)) {
          setState({ kind: 'idle' })
          return
        }
        setState({
          kind: 'failed',
          message:
            error instanceof UnreadableImageError
              ? PICTURE_REFUSED_COPY
              : UPLOAD_FAILED,
        })
      } finally {
        unmark(place)
        if (current.current?.place === place) current.current = null
      }
    },
    [convex, editor, unmark]
  )

  /** A picture cannot be added now (signed out): said in words, and the
   * draft is left as it is. */
  const refuse = useCallback((message: string) => {
    setState({ kind: 'failed', message })
  }, [])

  const stop = useCallback(() => {
    const running = current.current
    running?.controller.abort()
    if (running) unmark(running.place)
    current.current = null
    setState({ kind: 'idle' })
  }, [unmark])

  const dismiss = useCallback(() => setState({ kind: 'idle' }), [])

  return { state, upload, refuse, stop, dismiss }
}
