'use client'

/**
 * Adding a picture to the body: a chosen, pasted or dropped image file is
 * checked, made smaller, uploaded to this deployment's storage with
 * progress, and placed at the caret with its size. The writer can stop it.
 * A picture is never stored in the document as data.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useConvex } from 'convex/react'
import type { Editor } from '@tiptap/core'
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

export function useBodyImageUpload(editor: Editor | null) {
  const convex = useConvex()
  const [state, setState] = useState<UploadState>({ kind: 'idle' })
  const abort = useRef<AbortController | null>(null)

  useEffect(() => () => abort.current?.abort(), [])

  const upload = useCallback(
    async (file: File) => {
      if (!editor) return
      const valid = validateImageUploadFile(file)
      if (!valid.ok) {
        setState({ kind: 'failed', message: valid.error })
        return
      }
      abort.current?.abort()
      const controller = new AbortController()
      abort.current = controller
      // Where the picture goes, as the caret was when it was chosen.
      const at = editor.state.selection.from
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
          setState({
            kind: 'failed',
            message: result.error ?? 'The picture did not upload. Try again.',
          })
          return
        }
        const placed = editor
          .chain()
          .focus()
          .setTextSelection(Math.min(at, editor.state.doc.content.size))
          .setResizableImage({
            src: result.url,
            width: size?.width,
            height: size?.height,
          })
          .run()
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
          message: 'The picture did not upload. Try again.',
        })
      } finally {
        if (abort.current === controller) abort.current = null
      }
    },
    [convex, editor]
  )

  const stop = useCallback(() => {
    abort.current?.abort()
    abort.current = null
    setState({ kind: 'idle' })
  }, [])

  const dismiss = useCallback(() => setState({ kind: 'idle' }), [])

  return { state, upload, stop, dismiss }
}
