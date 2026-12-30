/**
 * File upload utilities for handling image uploads to Convex Storage.
 *
 * The file is posted to the address the upload ticket carries, on another
 * origin than the page and the Convex client. The page policy allows that
 * address in `connect-src` (lib/security/uploadDestination.ts).
 */

import { ConvexReactClient } from 'convex/react'
import { api } from '@/convex/_generated/api'
import { convexErrorMessage } from '@/lib/feedback/convexErrorMessage'
import { Id } from '@/convex/_generated/dataModel'
import { shrinkImage } from '@/lib/imageShrink'
import {
  PICTURE_REFUSED,
  PICTURE_REFUSED_COPY,
} from '@/lib/security/pictureRefusal'

export const MAX_IMAGE_UPLOAD_BYTES = 10 * 1024 * 1024

export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
])

export const IMAGE_UPLOAD_FORMAT_HINT = 'PNG, JPG, GIF, or WEBP up to 10MB'

export function isValidImageSourceUrl(value: string): boolean {
  try {
    const u = new URL(value.trim())
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

export type ImageUploadValidationResult =
  | { ok: true }
  | { ok: false; error: string }

export function validateImageUploadFile(
  file: File
): ImageUploadValidationResult {
  if (!file.type || !ALLOWED_IMAGE_MIME_TYPES.has(file.type)) {
    return {
      ok: false,
      error: 'Unsupported image type. Use PNG, JPG, GIF, or WEBP.',
    }
  }

  if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
    return {
      ok: false,
      error: 'Image must be 10MB or smaller',
    }
  }

  return { ok: true }
}

interface UploadResult {
  success: boolean
  url?: string
  error?: string
  /** The picture itself was refused: the same file is refused again. */
  refused?: true
}

interface UploadProgress {
  loaded: number
  total: number
  percentage: number
}

/** The endpoint's code for a refused picture, never its text. */
function isRefusal(xhr: XMLHttpRequest): boolean {
  if (xhr.status !== 400) return false
  try {
    return JSON.parse(xhr.responseText)?.code === PICTURE_REFUSED
  } catch {
    return false
  }
}

const REFUSED: UploadResult = {
  success: false,
  error: PICTURE_REFUSED_COPY,
  refused: true,
}

function makeAbortError(message = 'Upload canceled'): DOMException {
  return new DOMException(message, 'AbortError')
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

/**
 * Upload a file using Convex storage and get back the public URL.
 *
 * Throws a `DOMException('AbortError')` when the provided signal is aborted,
 * so callers can distinguish cancellation from real failures.
 */
export async function uploadFile(
  file: File,
  convexClient: ConvexReactClient,
  uploadType:
    | 'avatar'
    | 'article_image'
    | 'cover_image'
    | 'article_cover' = 'article_image',
  articleId?: Id<'articles'>,
  onProgress?: (progress: UploadProgress) => void,
  signal?: AbortSignal
): Promise<UploadResult> {
  if (signal?.aborted) {
    throw makeAbortError()
  }

  try {
    const validation = validateImageUploadFile(file)
    if (!validation.ok) {
      return { success: false, error: validation.error }
    }

    const ticket = await convexClient.action(api.uploadIngress.issueTicket, {})

    if (signal?.aborted) {
      throw makeAbortError()
    }

    const result = await new Promise<{
      storageId?: Id<'_storage'>
      error?: string
      refused?: boolean
      aborted?: boolean
    }>((resolve) => {
      const xhr = new XMLHttpRequest()

      const onAbort = () => xhr.abort()
      signal?.addEventListener('abort', onAbort)
      const detach = () => signal?.removeEventListener('abort', onAbort)

      xhr.upload.addEventListener('progress', (event) => {
        if (event.lengthComputable && onProgress) {
          const progress: UploadProgress = {
            loaded: event.loaded,
            total: event.total,
            percentage: Math.round((event.loaded / event.total) * 100),
          }
          onProgress(progress)
        }
      })

      xhr.addEventListener('load', () => {
        detach()
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            const response = JSON.parse(xhr.responseText)
            resolve({ storageId: response.storageId })
          } catch {
            resolve({ error: 'Failed to parse upload response' })
          }
        } else {
          resolve({
            error: 'Failed to upload file to storage',
            refused: isRefusal(xhr),
          })
        }
      })

      xhr.addEventListener('error', () => {
        detach()
        resolve({ error: 'Network error occurred during upload' })
      })

      xhr.addEventListener('abort', () => {
        detach()
        resolve({ aborted: true })
      })

      xhr.open('POST', ticket.url)
      xhr.setRequestHeader('X-Upload-Token', ticket.token)
      xhr.setRequestHeader('Content-Type', file.type)
      xhr.send(file)
    })

    if (result.aborted) {
      throw makeAbortError()
    }

    if (result.refused) return REFUSED

    if (result.error || !result.storageId) {
      return {
        success: false,
        error: result.error || 'Upload failed',
      }
    }

    const metadata = await convexClient.mutation(
      api.uploads.storeFileMetadata,
      {
        storageId: result.storageId,
        fileName: file.name,
        fileType: file.type,
        fileSize: file.size,
        uploadType,
        articleId,
      }
    )

    return {
      success: true,
      url: metadata.url || undefined,
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error
    }
    console.error('Upload error:', error)
    return {
      success: false,
      // The refusal's own words, never the raw client error (#633).
      error: convexErrorMessage(error) ?? 'The upload failed. Try again.',
    }
  }
}

/**
 * Upload an image to Convex storage and set it as the signed-in user's avatar.
 */
export async function uploadAvatarFile(
  file: File,
  convexClient: ConvexReactClient,
  onProgress?: (progress: UploadProgress) => void
): Promise<UploadResult> {
  const validation = validateImageUploadFile(file)
  if (!validation.ok) {
    return { success: false, error: validation.error }
  }

  try {
    const ticket = await convexClient.action(api.uploadIngress.issueTicket, {})

    const result = await new Promise<{
      storageId?: Id<'_storage'>
      error?: string
      refused?: boolean
    }>((resolve) => {
      const xhr = new XMLHttpRequest()

      xhr.upload.addEventListener('progress', (event) => {
        if (event.lengthComputable && onProgress) {
          onProgress({
            loaded: event.loaded,
            total: event.total,
            percentage: Math.round((event.loaded / event.total) * 100),
          })
        }
      })

      xhr.addEventListener('load', () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            const response = JSON.parse(xhr.responseText)
            resolve({ storageId: response.storageId })
          } catch {
            resolve({ error: 'Failed to parse upload response' })
          }
        } else {
          resolve({
            error: 'Failed to upload file to storage',
            refused: isRefusal(xhr),
          })
        }
      })

      xhr.addEventListener('error', () => {
        resolve({ error: 'Network error occurred during upload' })
      })

      xhr.open('POST', ticket.url)
      xhr.setRequestHeader('X-Upload-Token', ticket.token)
      xhr.setRequestHeader('Content-Type', file.type)
      xhr.send(file)
    })

    if (result.refused) return REFUSED

    if (result.error || !result.storageId) {
      return {
        success: false,
        error: result.error || 'Upload failed',
      }
    }

    const { avatarUrl } = await convexClient.mutation(
      api.uploads.updateUserAvatar,
      {
        storageId: result.storageId,
        fileName: file.name,
      }
    )

    return {
      success: true,
      url: avatarUrl ?? undefined,
    }
  } catch (error) {
    console.error('Avatar upload error:', error)
    return {
      success: false,
      // The refusal's own words, never the raw client error (#633).
      error: convexErrorMessage(error) ?? 'The upload failed. Try again.',
    }
  }
}

/**
 * Generate a unique filename with timestamp
 */
export function generateUniqueFilename(originalName: string): string {
  const timestamp = Date.now()
  const randomString = Math.random().toString(36).substring(2, 15)
  const extension = originalName.split('.').pop()
  return `${timestamp}-${randomString}.${extension}`
}

/**
 * Shrink an image before upload: at most `maxWidth` wide, in its own type
 * (lib/imageShrink.ts). The width cap applies when the shrunk result is
 * used. A GIF, a result in another type, a result that is not smaller and a
 * canvas that fails leave the original file to upload.
 *
 * Rejects on decode failure, abort, or a 30s timeout so callers never hang.
 */
export function compressImage(
  file: File,
  maxWidth: number = 1200,
  quality: number = 0.8,
  signal?: AbortSignal
): Promise<File> {
  return shrinkImage(
    file,
    {
      maxWidth,
      maxHeight: Number.POSITIVE_INFINITY,
      type: 'same',
      quality,
      keepAtMostBytes: 0,
      square: false,
    },
    { signal }
  )
}
