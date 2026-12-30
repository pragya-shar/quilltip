/**
 * Shrinks an image in the browser before it is uploaded, so that what is
 * stored is about the size it is drawn at (#405). A profile photo is drawn
 * at 42 to 56 px, and a stored 512 px PNG of about 250 KB was the last
 * thing the article and writer pages waited for on a slow phone.
 *
 * Rules, for every caller:
 * - Never upscale. The browser decodes the file with its orientation
 *   applied, so a phone photo keeps its way up, and any crop is taken from
 *   the image as it is seen.
 * - The result is used only when it has the type asked for: a canvas falls
 *   back to PNG for a type it cannot encode, so the result's type is checked,
 *   never assumed.
 * - Nothing changes for images already stored.
 *
 * A profile photo (`AVATAR_UPLOAD`): a JPEG that is already square, within
 * 256 px and at most 32 KB is kept as it is. A JPEG, PNG, WebP or GIF is
 * otherwise stored as the JPEG of its centre square, at most 256 px; a GIF
 * gives its first frame. When the browser cannot read the file, draw it or
 * encode it as a JPEG, the photo is refused (`UnusableImageError`): the
 * original is never stored in its place.
 *
 * Other uploads (article images) keep their own type and shape, at most
 * their width. A GIF uploads as it is, animation and all: no browser encodes
 * GIF. The original uploads when the result is not smaller, has another
 * type, or the canvas fails.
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
  /** Keep only the centre square, as a round avatar with cover shows it. */
  square: boolean
}

/**
 * A profile photo: the centre square, at most 256 px (2x to 4x of the 42 to
 * 56 px it is drawn at), as JPEG. JPEG, not WebP: the writer page names the
 * photo as its link preview image, and link-preview crawlers do not all read
 * WebP; and some browsers cannot encode WebP from a canvas. Transparent
 * parts are drawn on white, the background most link previews show it on.
 */
export const AVATAR_UPLOAD: ShrinkTarget = {
  maxWidth: 256,
  maxHeight: 256,
  type: 'image/jpeg',
  quality: 0.85,
  keepAtMostBytes: 32 * 1024,
  square: true,
}

/** The background a JPEG gets where the source is transparent. */
export const FLATTEN_COLOR = '#ffffff'

/** Types this code decodes and re-encodes for every target. */
const SHRINKABLE = new Set(['image/jpeg', 'image/png', 'image/webp'])

/** A profile photo the browser could not turn into its JPEG. */
export class UnusableImageError extends Error {
  constructor() {
    super('This image cannot be used as a photo.')
    this.name = 'UnusableImageError'
  }
}

/** The browser cannot read the file: damaged, or no picture. */
export class UnreadableImageError extends UnusableImageError {}

export type Area = { x: number; y: number; width: number; height: number }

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

/** The part of the source that is drawn: all of it, or its centre square. */
export function sourceArea(
  width: number,
  height: number,
  target: ShrinkTarget
): Area {
  if (!target.square) return { x: 0, y: 0, width, height }
  const side = Math.min(width, height)
  return {
    x: Math.floor((width - side) / 2),
    y: Math.floor((height - side) / 2),
    width: side,
    height: side,
  }
}

/** The type the result is encoded as. */
export function outputType(sourceType: string, target: ShrinkTarget): string {
  return target.type === 'same' ? sourceType : target.type
}

/** Whether a GIF must become a still: true for a profile photo. */
function stillOnly(file: { type: string }, target: ShrinkTarget): boolean {
  return file.type === 'image/gif' && target.type !== 'same'
}

/** Whether the source is uploaded as it is, without decoding it. */
export function leftAsIs(
  file: { type: string },
  target: ShrinkTarget
): boolean {
  return !SHRINKABLE.has(file.type) && !stillOnly(file, target)
}

/** Whether a decoded source is small enough to upload as it is. */
export function smallEnough(
  file: { type: string; size: number },
  width: number,
  height: number,
  target: ShrinkTarget
): boolean {
  if (target.type !== 'same' && file.type !== target.type) return false
  if (target.square && width !== height) return false
  return (
    width <= target.maxWidth &&
    height <= target.maxHeight &&
    file.size <= target.keepAtMostBytes
  )
}

/**
 * Whether the encoded result replaces the source. It must have the type
 * asked for. In the source's own type it must also be smaller; a profile
 * photo's JPEG is taken whatever its size, as only it is square and still.
 */
export function takesResult(
  file: { size: number },
  result: { type: string; size: number } | null,
  wanted: string,
  target: ShrinkTarget
): boolean {
  if (result === null || result.type !== wanted) return false
  return target.type !== 'same' || result.size < file.size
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
  /** Draws `area` of the image at `size`; null when the canvas fails. */
  encode(
    image: DecodedImage,
    area: Area,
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

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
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
      img.onerror = () => settle(() => reject(new UnreadableImageError()))
      img.src = url
    })
  },
  encode(image, area, size, type, quality, background) {
    try {
      const canvas = document.createElement('canvas')
      canvas.width = size.width
      canvas.height = size.height
      // No context, for example a canvas over the browser's size limit: no
      // result, so the caller keeps the original.
      const ctx = canvas.getContext('2d')
      if (!ctx) return Promise.resolve(null)
      if (background) {
        ctx.fillStyle = background
        ctx.fillRect(0, 0, size.width, size.height)
      }
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(
        image.source,
        area.x,
        area.y,
        area.width,
        area.height,
        0,
        0,
        size.width,
        size.height
      )
      return new Promise((resolve) => {
        try {
          canvas.toBlob(resolve, type, quality)
        } catch {
          resolve(null)
        }
      })
    } catch {
      return Promise.resolve(null)
    }
  },
}

/**
 * The file to upload: the source shrunk to the target, or the source
 * itself when the rules above keep it. Rejects when the signal aborts. A
 * profile photo rejects with `UnusableImageError` when the file cannot be
 * read or the browser gives no JPEG; an article image rejects when the file
 * cannot be read, and keeps the original when the browser gives no result.
 */
export async function shrinkImage(
  file: File,
  target: ShrinkTarget,
  {
    codec = browserCodec,
    signal,
  }: { codec?: ImageCodec; signal?: AbortSignal } = {}
): Promise<File> {
  if (leftAsIs(file, target)) return file
  const strict = target.type !== 'same'
  let image: DecodedImage
  try {
    image = await codec.decode(file, signal)
  } catch (error) {
    if (strict && !isAbort(error) && !(error instanceof UnusableImageError))
      throw new UnusableImageError()
    throw error
  }
  if (smallEnough(file, image.width, image.height, target)) return file
  const type = outputType(file.type, target)
  const area = sourceArea(image.width, image.height, target)
  const size = fitWithin(
    area.width,
    area.height,
    target.maxWidth,
    target.maxHeight
  )
  const blob = await codec
    .encode(
      image,
      area,
      size,
      type,
      target.quality,
      type === 'image/jpeg' ? FLATTEN_COLOR : null
    )
    .catch(() => null)
  if (signal?.aborted) throw abortError()
  if (!takesResult(file, blob, type, target)) {
    if (strict) throw new UnusableImageError()
    return file
  }
  return new File([blob!], resultName(file.name, type), {
    type,
    lastModified: Date.now(),
  })
}

/**
 * A profile photo to upload: the kept JPEG or the new one. Rejects with
 * `UnusableImageError` when neither can be had, so no other file is stored.
 */
export function profilePhotoFile(
  file: File,
  options: { codec?: ImageCodec } = {}
): Promise<File> {
  return shrinkImage(file, AVATAR_UPLOAD, options)
}
