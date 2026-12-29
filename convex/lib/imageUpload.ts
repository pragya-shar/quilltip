import { withoutDetails } from '../../lib/security/pictureDetails'

/** The picture itself cannot be taken: the same file is refused again. */
export class PictureRefusedError extends Error {}

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024
export const IMAGE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
]

export function matchesImageSignature(
  bytes: Uint8Array,
  type: string
): boolean {
  const ascii = (start: number, length: number) =>
    String.fromCharCode(...bytes.slice(start, start + length))
  if (type === 'image/png')
    return [137, 80, 78, 71, 13, 10, 26, 10].every((b, i) => bytes[i] === b)
  if (type === 'image/jpeg')
    return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
  if (type === 'image/gif') return ['GIF87a', 'GIF89a'].includes(ascii(0, 6))
  return (
    type === 'image/webp' && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP'
  )
}

/**
 * The picture an upload carries, without the details hidden in its file. Every
 * picture a person puts on Quilltip is stored through here: in an article, as
 * its cover or as a profile photo.
 */
export async function readImage(request: Request): Promise<Blob> {
  const type = request.headers.get('content-type')?.split(';')[0]?.trim() ?? ''
  if (!IMAGE_TYPES.includes(type))
    throw new PictureRefusedError('Unsupported image type')
  const length = Number(request.headers.get('content-length'))
  if (length > MAX_IMAGE_BYTES)
    throw new PictureRefusedError('Image exceeds 10MB')
  const reader = request.body?.getReader()
  if (!reader) throw new Error('Missing image')
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_IMAGE_BYTES)
        throw new PictureRefusedError('Image exceeds 10MB')
      chunks.push(new Uint8Array(value))
    }
  } finally {
    await reader.cancel()
    reader.releaseLock()
  }
  // Cut off on the way: the file on the person's device may be whole.
  if (size < length) throw new Error('Image did not arrive whole')
  const bytes = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks.splice(0)) {
    bytes.set(chunk, at)
    at += chunk.byteLength
  }
  if (!matchesImageSignature(bytes.subarray(0, 12), type))
    throw new PictureRefusedError('Invalid image content')
  const clean = withoutDetails(bytes, type)
  if (!clean)
    throw new PictureRefusedError('Image details could not be removed')
  return new Blob(clean, { type })
}
