// Imported by a Convex function: keep it free of browser, Next and Node-only
// imports.
/**
 * Takes the hidden details out of a picture's file: where and when a photo
 * was taken, the camera, comments, a second picture behind the first. Only
 * the blocks that draw the picture are copied, so a block this code has never
 * heard of goes too. The picture itself is not decoded: its pixels, its
 * colours, an animation and the way up (which a photo keeps beside its place)
 * are as they were. A colour profile stays whole, with the name and the rights
 * its maker wrote in it.
 *
 * Returns the parts of the clean file, in order, or null for a file whose
 * blocks cannot be followed: it must not be stored.
 */
export function withoutDetails(
  bytes: Uint8Array<ArrayBuffer>,
  type: string
): Uint8Array<ArrayBuffer>[] | null {
  try {
    switch (type) {
      case 'image/jpeg':
        return jpeg(bytes)
      case 'image/png':
        return png(bytes)
      case 'image/gif':
        return gif(bytes)
      case 'image/webp':
        return webp(bytes)
      default:
        return null
    }
  } catch (error) {
    // A block that says it is longer than the file.
    if (error instanceof RangeError) return null
    throw error
  }
}

type Bytes = Uint8Array<ArrayBuffer>

const viewOf = (bytes: Bytes) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

/** The bytes from `from` to `to`; throws where the file ends before. */
function cut(bytes: Bytes, from: number, to: number): Bytes {
  if (from < 0 || to < from || to > bytes.length)
    throw new RangeError('The file ends inside a block')
  return bytes.subarray(from, to)
}

const ascii = (bytes: Bytes, from: number, to: number) =>
  String.fromCharCode(...cut(bytes, from, to))

const EXIF = 'Exif\0\0'

/**
 * The way up from a photo's details (EXIF tag 0x0112): 2 to 8, or null where
 * the picture is stored as it is seen.
 */
function wayUp(details: Bytes): number | null {
  const view = viewOf(details)
  const start =
    details.length >= 6 && ascii(details, 0, 6) === EXIF ? EXIF.length : 0
  if (details.length < start + 8) return null
  const order = view.getUint16(start)
  if (order !== 0x4949 && order !== 0x4d4d) return null
  const little = order === 0x4949
  const list = start + view.getUint32(start + 4, little)
  if (list + 2 > details.length) return null
  const count = view.getUint16(list, little)
  for (let i = 0; i < count; i++) {
    const at = list + 2 + i * 12
    if (at + 12 > details.length) return null
    if (view.getUint16(at, little) !== 0x0112) continue
    if (view.getUint16(at + 2, little) !== 3) return null
    const value = view.getUint16(at + 8, little)
    return value >= 2 && value <= 8 ? value : null
  }
  return null
}

/** Details that say the way up and nothing else. */
const onlyWayUp = (value: number): Bytes =>
  // prettier-ignore
  new Uint8Array([
    0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8,
    0, 1,
    0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, value, 0, 0,
    0, 0, 0, 0,
  ])

const text = (value: string): Bytes =>
  Uint8Array.from(value, (char) => char.charCodeAt(0))

const joined = (...parts: Bytes[]): Bytes => {
  const all = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0))
  let at = 0
  for (const part of parts) {
    all.set(part, at)
    at += part.length
  }
  return all
}

// JPEG: a marker (0xff and a kind), its length and its block. The picture's
// own data follow each start of scan, up to the next marker.

const ICC = 'ICC_PROFILE\0'

/** Tables, frames and scans: what a decoder needs. */
const drawsJpeg = (kind: number) =>
  (kind >= 0xc0 && kind <= 0xcf && kind !== 0xc8) ||
  (kind >= 0xda && kind <= 0xdf)

function jpeg(bytes: Bytes): Bytes[] | null {
  const kept: Bytes[] = []
  let head: Bytes | null = null
  let turned: number | null = null
  let looked = false
  let frame = false
  let scan = false
  let ended = false
  let at = 2
  while (at < bytes.length) {
    // Between blocks only markers count; decoders pass over the rest.
    at = bytes.indexOf(0xff, at)
    if (at === -1) break
    while (bytes[at] === 0xff) at++
    const kind = bytes[at++]
    if (kind === 0xd9) ended = true
    if (kind === undefined) kept.push(new Uint8Array([0xff]))
    if (kind === undefined || ended) break
    // Stuffing, a restart or a second start: no block follows.
    if (kind <= 0x01 || (kind >= 0xd0 && kind <= 0xd8)) continue
    const length = at + 2 > bytes.length ? 2 : viewOf(bytes).getUint16(at)
    if (length < 2) return null
    const end = at + length
    // Cut off inside a table between two scans: browsers draw what came before
    // it, and draw it differently without this start of a table.
    if (end > bytes.length) {
      if (drawsJpeg(kind)) kept.push(cut(bytes, at - 2, bytes.length))
      break
    }
    const body = cut(bytes, at + 2, end)
    const whole = () => {
      kept.push(new Uint8Array([0xff, kind]), cut(bytes, at, end))
    }
    if (drawsJpeg(kind)) {
      whole()
      if (kind >= 0xc0 && kind <= 0xcf && kind !== 0xc4 && kind !== 0xcc)
        frame = true
    } else if (kind === 0xe0) {
      // The header, without the small picture it can carry.
      if (!head && body.length >= 12 && ascii(body, 0, 5) === 'JFIF\0')
        head = joined(
          new Uint8Array([0xff, 0xe0, 0, 16]),
          cut(body, 0, 12),
          new Uint8Array(2)
        )
    } else if (kind === 0xe1) {
      if (!looked && body.length >= 6 && ascii(body, 0, 6) === EXIF) {
        looked = true
        turned = wayUp(body)
      }
    } else if (kind === 0xe2) {
      if (body.length >= ICC.length && ascii(body, 0, ICC.length) === ICC)
        whole()
    } else if (kind === 0xee) {
      // How its colours are stored.
      if (body.length >= 12 && ascii(body, 0, 5) === 'Adobe')
        kept.push(new Uint8Array([0xff, 0xee, 0, 14]), cut(body, 0, 12))
    }
    at = end
    if (kind !== 0xda) continue
    scan = true
    const from = at
    // The data end at a marker that is neither stuffing nor a restart.
    while (true) {
      at = bytes.indexOf(0xff, at)
      if (at === -1) {
        at = bytes.length
        break
      }
      const next = bytes[at + 1]
      if (next === undefined) break
      if (next === 0 || (next >= 0xd0 && next <= 0xd7)) at += 2
      else if (next === 0xff) at++
      else break
    }
    kept.push(cut(bytes, from, at))
  }
  if (!frame || !scan) return null
  const details = turned === null ? null : joined(text(EXIF), onlyWayUp(turned))
  return [
    new Uint8Array([0xff, 0xd8]),
    ...(head ? [head] : []),
    ...(details
      ? [new Uint8Array([0xff, 0xe1, 0, details.length + 2]), details]
      : []),
    ...kept,
    // One cut off stays cut off: with an end, browsers draw it differently.
    ...(ended ? [new Uint8Array([0xff, 0xd9])] : []),
  ]
}

// PNG: blocks of a length, a name, the data and a sum over the two.

const DRAWS_PNG = new Set([
  ...['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND', 'bKGD', 'pHYs'],
  // Its colours.
  ...['iCCP', 'sRGB', 'gAMA', 'cHRM', 'sBIT', 'cICP', 'mDCV', 'cLLI'],
  // An animation.
  ...['acTL', 'fcTL', 'fdAT'],
])

function png(bytes: Bytes): Bytes[] | null {
  const view = viewOf(bytes)
  const kept: Bytes[] = [cut(bytes, 0, 8)]
  let looked = false
  let data = false
  let at = 8
  while (true) {
    // Its end is missing, and nothing else.
    if (data && at + 12 > bytes.length) {
      kept.push(pngBlock('IEND', new Uint8Array(0)))
      break
    }
    const length = view.getUint32(at)
    const name = ascii(bytes, at + 4, at + 8)
    const end = at + 12 + length
    const whole = cut(bytes, at, end)
    if (name === 'IDAT') data = true
    if (DRAWS_PNG.has(name)) kept.push(whole)
    else if (name === 'eXIf' && !looked) {
      looked = true
      const turned = wayUp(cut(bytes, at + 8, end - 4))
      if (turned !== null) kept.push(pngBlock('eXIf', onlyWayUp(turned)))
    }
    // A capital first letter: the picture cannot be drawn without it.
    else if (/^[A-Z]/.test(name)) return null
    if (name === 'IEND') break
    at = end
  }
  return data ? kept : null
}

function pngBlock(name: string, data: Bytes): Bytes {
  const named = joined(text(name), data)
  let sum = 0xffffffff
  for (const byte of named) {
    sum ^= byte
    for (let bit = 0; bit < 8; bit++)
      sum = (sum >>> 1) ^ (sum & 1 ? 0xedb88320 : 0)
  }
  const block = joined(new Uint8Array(4), named, new Uint8Array(4))
  viewOf(block).setUint32(0, data.length)
  viewOf(block).setUint32(block.length - 4, ~sum >>> 0)
  return block
}

// GIF: a header, then frames and extensions in small numbered pieces.

function gif(bytes: Bytes): Bytes[] | null {
  const table = (flags: number) => (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0)
  /** After the pieces that begin at `from`: each has its length first. */
  const pieces = (from: number) => {
    let at = from
    while (cut(bytes, at, at + 1)[0] !== 0) at += 1 + bytes[at]!
    return at + 1
  }
  const head = 13 + table(cut(bytes, 10, 11)[0]!)
  const kept = [cut(bytes, 0, head)]
  let frames = 0
  let at = head
  try {
    while (true) {
      const kind = bytes[at]
      if (kind === 0x2c) {
        const flags = cut(bytes, at + 9, at + 10)[0]!
        const end = pieces(at + 10 + table(flags) + 1)
        kept.push(cut(bytes, at, end))
        frames++
        at = end
      } else if (kind === 0x21) {
        const label = cut(bytes, at + 1, at + 2)[0]
        const end = pieces(at + 2)
        // How long a frame stays, and how often the animation runs.
        if (label === 0xf9 && end === at + 8) kept.push(cut(bytes, at, end))
        else if (label === 0xff && loops(bytes, at))
          kept.push(cut(bytes, at, at + 18), new Uint8Array(1))
        at = end
      } else break
    }
  } catch (error) {
    // A file cut off in a later frame shows the frames before it.
    if (!(error instanceof RangeError)) throw error
  }
  return frames === 0 ? null : [...kept, new Uint8Array([0x3b])]
}

const loops = (bytes: Bytes, at: number) =>
  bytes[at + 2] === 11 &&
  bytes[at + 14] === 3 &&
  bytes[at + 15] === 1 &&
  ['NETSCAPE2.0', 'ANIMEXTS1.0'].includes(ascii(bytes, at + 3, at + 14))

// WebP: blocks of a name, a length and the data, padded to an even length.

const DRAWS_WEBP = new Set(['VP8 ', 'VP8L', 'ALPH', 'ICCP', 'ANIM', 'ANMF'])
const DRAWS_FRAME = new Set(['VP8 ', 'VP8L', 'ALPH'])

function webp(bytes: Bytes): Bytes[] | null {
  let turned: number | null = null
  let extended: Bytes | null = null
  let picture = false
  /** The blocks from `from` to `to` that pass `keep`. */
  const blocks = (
    from: number,
    to: number,
    keep: (name: string, whole: Bytes) => Bytes | null
  ) => {
    const kept: Bytes[] = []
    // A last odd byte is padding.
    for (let at = from; at + 1 < to; ) {
      const length = viewOf(cut(bytes, at, at + 8)).getUint32(4, true)
      const end = at + 8 + length
      const block = keep(ascii(bytes, at, at + 4), cut(bytes, at, end))
      if (block)
        kept.push(block, ...(block.length % 2 ? [new Uint8Array(1)] : []))
      at = end + (length % 2)
    }
    return kept
  }
  const size = viewOf(bytes).getUint32(4, true) + 8
  const kept = blocks(12, Math.min(size, bytes.length), (name, whole) => {
    if (name === 'VP8X') {
      extended ??= whole.length === 18 ? whole.slice() : null
      return null
    }
    if (name === 'EXIF') turned ??= wayUp(cut(whole, 8, whole.length))
    if (!DRAWS_WEBP.has(name)) return null
    if (name !== 'ANMF') {
      if (name === 'VP8 ' || name === 'VP8L') picture = true
      return whole
    }
    // A frame holds blocks of its own.
    const start = whole.byteOffset - bytes.byteOffset
    const inside = blocks(start + 24, start + whole.length, (part, all) =>
      DRAWS_FRAME.has(part) ? all : null
    )
    if (inside.length > 0) picture = true
    const frame = joined(cut(whole, 0, 24), ...inside)
    viewOf(frame).setUint32(4, frame.length - 8, true)
    return frame
  })
  if (!picture) return null
  const parts: Bytes[] = []
  // Only a file with this block can say the way up.
  const header = extended as Bytes | null
  if (header) {
    // Colours, transparency and animation stay said; the details do not.
    header[8] = (header[8]! & 0x32) | (turned === null ? 0 : 0x08)
    header.fill(0, 9, 12)
    parts.push(header)
  }
  parts.push(...kept)
  if (header && turned !== null) {
    const details = onlyWayUp(turned)
    const block = joined(text('EXIF'), new Uint8Array(4), details)
    viewOf(block).setUint32(4, details.length, true)
    parts.push(block)
  }
  const start = joined(text('RIFF'), new Uint8Array(4), text('WEBP'))
  viewOf(start).setUint32(
    4,
    4 + parts.reduce((sum, { length }) => sum + length, 0),
    true
  )
  return [start, ...parts]
}
