/**
 * Shrinks an image in the browser before it is uploaded, so that what is
 * stored is about the size it is drawn at (#405). A profile photo is drawn
 * at 42 to 56 px, and a stored 512 px PNG of about 250 KB was the last
 * thing the article and writer pages waited for on a slow phone.
 *
 * Rules, for every caller:
 * - Never upscale, and keep the aspect ratio. The browser decodes the file
 *   with its orientation applied, so a phone photo keeps its way up.
 * - A GIF is uploaded as it is: a canvas would keep only its first frame,
 *   and no browser encodes GIF (it would make a PNG under a GIF name, which
 *   the upload refuses).
 * - The original is kept when the browser cannot encode the type asked for
 *   (a canvas falls back to PNG for a type it cannot encode, so the result's
 *   type is checked, never assumed), and when the result is not smaller.
 * - Nothing changes for images already stored.
 */

export type ShrinkTarget = {
  /** Largest width and height, in pixels. */
  maxWidth: number
  maxHeight: number
  /** The type to encode, or 'same' to keep the source's type. */
  type: 'image/jpeg' | 'same'
  /** Encoder quality, 0 to 1, for lossy types. */
  quality: number
  /** A source that already fits and is at most this many bytes is kept. */
  keepAtMostBytes: number
}

/**
 * A profile photo: at most 256 px on each side (2x to 4x of the 42 to
 * 56 px it is drawn at), as JPEG. JPEG, not WebP: the writer page names the
 * photo as its link preview image, and link-preview crawlers do not all read
 * WebP; and some browsers cannot encode WebP from a canvas. Transparent
 * parts are drawn on white, the background most link previews and the
 * paper show it on.
 */
export const AVATAR_UPLOAD: ShrinkTarget = {
  maxWidth: 256,
  maxHeight: 256,
  type: 'image/jpeg',
  quality: 0.85,
  keepAtMostBytes: 32 * 1024,
}

/** The background a JPEG gets where the source is transparent. */
export const FLATTEN_COLOR = '#ffffff'

/** Types this code decodes and re-encodes. GIF is left as it is. */
const SHRINKABLE = new Set(['image/jpeg', 'image/png', 'image/webp'])

/** The size to draw at: within the box, aspect ratio kept, never larger. */
export function fitWithin(
  width: number,
  height: number,
  maxWidth: number,
  maxHeight: number
): { width: number; height: number } {
  const scale = Math.min(1, maxWidth / width, maxHeight / height)
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

/** The type the result is encoded as. */
export function outputType(sourceType: string, target: ShrinkTarget): string {
  return target.type === 'same' ? sourceType : target.type
}

/** Whether the source is uploaded as it is, without decoding it. */
export function leftAsIs(file: { type: string }): boolean {
  return !SHRINKABLE.has(file.type)
}

/** Whether a decoded source is small enough to upload as it is. */
export function smallEnough(
  file: { size: number },
  width: number,
  height: number,
  target: ShrinkTarget
): boolean {
  return (
    width <= target.maxWidth &&
    height <= target.maxHeight &&
    file.size <= target.keepAtMostBytes
  )
}

/** Whether the encoded result replaces the source. */
export function takesResult(
  file: { size: number },
  result: { type: string; size: number } | null,
  wanted: string
): boolean {
  return result !== null && result.type === wanted && result.size < file.size
}

/** The file name for a result: the source's, with the new type's extension. */
export function resultName(name: string, type: string): string {
  const extension = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
  }[type]
  if (!extension) return name
  const dot = name.lastIndexOf('.')
  return `${dot > 0 ? name.slice(0, dot) : name}.${extension}`
}

export type DecodedImage = {
  width: number
  height: number
  source: CanvasImageSource
}

/** How an image is read and written; the browser's canvas by default. */
export type ImageCodec = {
  decode(file: File, signal?: AbortSignal): Promise<DecodedImage>
  encode(
    image: DecodedImage,
    size: { width: number; height: number },
    type: string,
    quality: number,
    background: string | null
  ): Promise<Blob | null>
}

const DECODE_TIMEOUT_MS = 30_000

function abortError(): DOMException {
  return new DOMException('Upload canceled', 'AbortError')
}

/** Reads a file through an image element: its orientation applied. */
export const browserCodec: ImageCodec = {
  decode(file, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortError())
        return
      }
      const img = new Image()
      const url = URL.createObjectURL(file)
      let settled = false
      const settle = (fn: () => void) => {
        if (settled) return
        settled = true
        window.clearTimeout(timeout)
        signal?.removeEventListener('abort', onAbort)
        URL.revokeObjectURL(url)
        img.onload = null
        img.onerror = null
        fn()
      }
      const onAbort = () => settle(() => reject(abortError()))
      const timeout = window.setTimeout(
        () =>
          settle(() =>
            reject(
              new Error('Image compression timed out. Try a smaller image.')
            )
          ),
        DECODE_TIMEOUT_MS
      )
      signal?.addEventListener('abort', onAbort)
      img.onload = () =>
        settle(() =>
          resolve({
            width: img.naturalWidth,
            height: img.naturalHeight,
            source: img,
          })
        )
      img.onerror = () =>
        settle(() =>
          reject(
            new Error(
              'Could not read image. The file may be corrupt or unsupported.'
            )
          )
        )
      img.src = url
    })
  },
  encode(image, size, type, quality, background) {
    const canvas = document.createElement('canvas')
    canvas.width = size.width
    canvas.height = size.height
    const ctx = canvas.getContext('2d')
    if (!ctx)
      return Promise.reject(new Error('Failed to get 2D canvas context'))
    if (background) {
      ctx.fillStyle = background
      ctx.fillRect(0, 0, size.width, size.height)
    }
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image.source, 0, 0, size.width, size.height)
    return new Promise((resolve) => canvas.toBlob(resolve, type, quality))
  },
}

/**
 * The file to upload: the source shrunk to the target, or the source
 * itself when the rules above keep it. Rejects only when the file cannot be
 * read, the read times out, or the signal aborts.
 */
export async function shrinkImage(
  file: File,
  target: ShrinkTarget,
  {
    codec = browserCodec,
    signal,
  }: { codec?: ImageCodec; signal?: AbortSignal } = {}
): Promise<File> {
  if (leftAsIs(file)) return file
  const image = await codec.decode(file, signal)
  if (smallEnough(file, image.width, image.height, target)) return file
  const type = outputType(file.type, target)
  const size = fitWithin(
    image.width,
    image.height,
    target.maxWidth,
    target.maxHeight
  )
  const blob = await codec.encode(
    image,
    size,
    type,
    target.quality,
    type === 'image/jpeg' ? FLATTEN_COLOR : null
  )
  if (signal?.aborted) throw abortError()
  if (!takesResult(file, blob, type)) return file
  return new File([blob!], resultName(file.name, type), {
    type,
    lastModified: Date.now(),
  })
}
