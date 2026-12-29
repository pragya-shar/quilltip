/// <reference types="vite/client" />
/**
 * A picture is stored without the details hidden in its file, such as where a
 * photo was taken, and looks as it did (`lib/security/pictureDetails.ts`).
 * Made-up pictures with a made-up place, through the route every upload takes.
 */
import { convexTest } from 'convex-test'
import sharp from 'sharp'
import { expect, test } from 'vitest'
import { internal } from '../../convex/_generated/api'
import schema from '../../convex/schema'
import { UPLOAD_PATH } from '../../lib/security/uploadDestination'
import { withoutDetails } from '../../lib/security/pictureDetails'
import { PICTURE_REFUSED } from '../../lib/security/pictureRefusal'

const modules = import.meta.glob('../../convex/**/*.ts')

const PLACE = 'Made-up Bay'
const EXIF = {
  IFD0: { ImageDescription: PLACE },
  IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '1/1 2/1 3/1' },
}
const XMP = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" photoshop:City="${PLACE}"/></rdf:RDF></x:xmpmeta>`

const bytes = (value: string) => Buffer.from(value, 'latin1')

/** Two halves in two colours, so that a turn shows. */
const halves = () =>
  sharp({
    create: { width: 48, height: 32, channels: 3, background: '#c22' },
  }).composite([
    {
      input: {
        create: { width: 24, height: 32, channels: 3, background: '#22c' },
      },
      left: 0,
      top: 0,
    },
  ])

/** A photo as a phone writes it, on its side, with all it says of itself. */
const photo = async (type: 'jpeg' | 'png' | 'webp') =>
  sharp(await halves().png().toBuffer())
    .withIccProfile('p3')
    .withMetadata({ orientation: 6, exif: EXIF })
    .withXmp(XMP)
    [type]()
    .toBuffer()

const FRAMES = ['#c22', '#2c2', '#22c'].map((colour) =>
  Buffer.from(
    Array.from({ length: 16 * 16 }, () =>
      [1, 2, 3].map((at) => parseInt(colour[at]!, 16) * 17)
    ).flat()
  )
)
const moving = () =>
  sharp(Buffer.concat(FRAMES), {
    raw: { width: 16, height: 48, channels: 3, pageHeight: 16 },
  })
const PLAY = { loop: 3, delay: [100, 200, 300] }

/** A GIF with a comment and an XMP block between its header and its frames. */
async function gifWithNotes() {
  const gif = await moving().gif(PLAY).toBuffer()
  const at = 13 + (gif[10]! & 0x80 ? 3 << ((gif[10]! & 7) + 1) : 0)
  const piece = (value: string) =>
    Buffer.concat([Buffer.from([value.length]), bytes(value)])
  return Buffer.concat([
    gif.subarray(0, at),
    bytes('\x21\xfe'),
    piece(PLACE),
    bytes('\0\x21\xff'),
    piece('XMP DataXMP'),
    piece(PLACE),
    bytes('\0'),
    gif.subarray(at),
  ])
}

const clean = (file: Uint8Array, type: string) => {
  const parts = withoutDetails(new Uint8Array(file), type)
  return parts && Buffer.concat(parts)
}

/** What a picture looks like: its size, its colours, its way up, its play. */
async function look(file: Buffer) {
  const picture = sharp(file, { animated: true })
  const { width, height, orientation, icc, pages, loop, delay } =
    await picture.metadata()
  const pixels = (await picture.raw().toBuffer()).toString('base64')
  return {
    ...{ width, height, pages, loop, delay, pixels },
    way: orientation ?? 1,
    colours: icc?.toString('base64'),
  }
}

async function route() {
  const t = convexTest(schema, modules)
  const now = Date.now()
  const { userId, sessionId } = await t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', {
      username: 'noor',
      usernameLower: 'noor',
      createdAt: now,
      updatedAt: now,
    })
    const sessionId = await ctx.db.insert('authSessions', {
      userId,
      expirationTime: now + 60_000,
    })
    return { userId, sessionId }
  })
  const token = 'a'.repeat(64)
  const digest = await crypto.subtle.digest('SHA-256', bytes(token))
  await t
    .withIdentity({ subject: `${userId}|${sessionId}` })
    .mutation(internal.uploadTickets.create, {
      tokenHash: Buffer.from(digest).toString('hex'),
    })
  const send = (file: Buffer, type: string, length = file.length) =>
    t.fetch(UPLOAD_PATH, {
      method: 'POST',
      headers: {
        'X-Upload-Token': token,
        'Content-Type': type,
        'Content-Length': `${length}`,
      },
      body: new Uint8Array(file),
    })
  const stored = async () => {
    const file = await t.run(async (ctx) => {
      const [row] = await ctx.db.system.query('_storage').collect()
      const blob = row && (await ctx.storage.get(row._id))
      return blob ? await blob.arrayBuffer() : null
    })
    return file && Buffer.from(file)
  }
  return { send, stored }
}

for (const [type, make] of [
  ['image/jpeg', () => photo('jpeg')],
  ['image/png', () => photo('png')],
  ['image/webp', () => photo('webp')],
  ['image/gif', gifWithNotes],
] as const)
  test(`${type}: what is stored says no place, and the picture is the same`, async () => {
    const file = await make()
    expect(file.toString('latin1')).toContain(PLACE)
    const { send, stored } = await route()
    expect((await send(file, type)).status).toBe(200)
    const kept = (await stored())!
    expect(kept.toString('latin1')).not.toContain(PLACE)
    expect((await sharp(kept).metadata()).xmp).toBeUndefined()
    expect(await look(kept)).toEqual(await look(file))
    // Nothing left to take: the same file again.
    expect(clean(kept, type)!.equals(kept)).toBe(true)
  })

test('a file whose blocks cannot be followed is refused, and nothing of it is stored', async () => {
  const file = await photo('png')
  const { send, stored } = await route()
  const answer = await send(file.subarray(0, 60), 'image/png')
  expect(answer.status).toBe(400)
  // The page asks for another picture: it reads the code and no text.
  expect(await answer.json()).toEqual({ code: PICTURE_REFUSED })
  expect(answer.headers.get('Access-Control-Allow-Origin')).toBe('*')
  expect(await stored()).toBeNull()
})

test('a whole picture that did not arrive whole is not called a bad picture', async () => {
  const file = await photo('png')
  const { send, stored } = await route()
  const answer = await send(file.subarray(0, 60), 'image/png', file.length)
  expect(answer.status).toBe(400)
  expect(await answer.text()).not.toContain(PICTURE_REFUSED)
  expect(await stored()).toBeNull()
})

for (const type of ['jpeg', 'png', 'webp'] as const)
  test(`${type}: of the details only the way up is left, whichever it is`, async () => {
    for (let way = 1; way <= 8; way++) {
      const file = await sharp(await halves().png().toBuffer())
        .withMetadata({ orientation: way, exif: EXIF })
        [type]()
        .toBuffer()
      const kept = clean(file, `image/${type}`)!
      const { exif, orientation } = await sharp(kept).metadata()
      expect(orientation ?? 1, `way ${way}`).toBe(way)
      // The byte order, one entry and the end of the list.
      expect(
        exif?.toString('latin1').replace(/^Exif\0\0/, '').length ?? 0,
        `way ${way}`
      ).toBe(way === 1 ? 0 : 26)
    }
  })

test('a moving WebP still moves, and its frames carry no block of their own', async () => {
  const file = await moving().withExif(EXIF).webp(PLAY).toBuffer()
  const at = file.indexOf('ANMF')
  const length = file.readUInt32LE(at + 4)
  const note = Buffer.concat([bytes('NOTE\x0c\0\0\0'), bytes(`${PLACE}\0`)])
  const noted = Buffer.concat([
    file.subarray(0, at + 8 + length),
    note,
    file.subarray(at + 8 + length),
  ])
  noted.writeUInt32LE(length + note.length, at + 4)
  noted.writeUInt32LE(noted.length - 8, 4)
  const kept = clean(noted, 'image/webp')!
  expect(kept.toString('latin1')).not.toContain(PLACE)
  expect(await look(kept)).toEqual(await look(file))
})

test('a second picture behind the end of a JPEG goes, with the block that names it', async () => {
  const first = await halves().jpeg().toBuffer()
  const second = await photo('jpeg')
  const names = Buffer.concat([bytes(`\xff\xe2\0\x11MPF\0${PLACE}`)])
  const kept = clean(
    Buffer.concat([first.subarray(0, 2), names, first.subarray(2), second]),
    'image/jpeg'
  )!
  expect(kept.toString('latin1')).not.toContain(PLACE)
  expect(kept.toString('latin1')).not.toContain('MPF')
  expect(kept.length).toBeLessThanOrEqual(first.length)
  expect(await look(kept)).toEqual(await look(first))
})

test('the small picture in a JPEG header goes, and the header stays', async () => {
  const file = await halves().jpeg().toBuffer()
  const header = (across: number, small: Buffer) =>
    Buffer.concat([
      file.subarray(0, 2),
      Buffer.from([0xff, 0xe0, 0, 16 + small.length]),
      bytes('JFIF\0\x01\x01\0\0\x48\0\x48'),
      Buffer.from([across, across && 1]),
      small,
      file.subarray(2),
    ])
  const small = bytes(`${PLACE}.`)
  const kept = clean(header(small.length / 3, small), 'image/jpeg')!
  expect(kept.toString('latin1')).not.toContain(PLACE)
  expect(kept.equals(header(0, Buffer.alloc(0)))).toBe(true)
})

test('a GIF cut off in a later frame keeps the frames before it, and how often it runs', async () => {
  const file = await moving().gif(PLAY).toBuffer()
  const kept = clean(file.subarray(0, file.length - 6), 'image/gif')!
  expect(kept.at(-1)).toBe(0x3b)
  expect(await sharp(kept, { animated: true }).metadata()).toMatchObject({
    pages: 2,
    loop: 3,
  })
})

test('a PNG that lacks only its end is stored whole; one cut in its picture is refused', async () => {
  const file = await photo('png')
  for (const missing of [1, 11, 12])
    expect(
      clean(file.subarray(0, -missing), 'image/png'),
      `${missing}`
    ).toEqual(clean(file, 'image/png'))
  expect(clean(file.subarray(0, -13), 'image/png')).toBeNull()
})

test('a JPEG that was cut off stays as it was, with no end of its own', async () => {
  const file = await halves().jpeg().toBuffer()
  const cut = file.subarray(0, -6)
  expect(clean(cut, 'image/jpeg')!.equals(cut)).toBe(true)
})

test('a JPEG cut off in a table between two scans is drawn as before', async () => {
  const file = await halves().jpeg({ progressive: true }).toBuffer()
  const scan = file.indexOf(Buffer.from([0xff, 0xda]))
  const table = file.indexOf(Buffer.from([0xff, 0xc4]), scan)
  expect(table).toBeGreaterThan(scan)
  for (const more of [1, 2, 3, 4, 12]) {
    const cut = file.subarray(0, table + more)
    expect(clean(cut, 'image/jpeg')!.equals(cut), `${more}`).toBe(true)
  }
})

test('a file with no picture in it is refused', async () => {
  const cut = async (file: Promise<Buffer>, to: number) =>
    (await file).subarray(0, to)
  expect(clean(bytes('GIF89a'), 'image/gif')).toBeNull()
  expect(clean(await cut(gifWithNotes(), 60), 'image/gif')).toBeNull()
  expect(clean(await cut(photo('jpeg'), 200), 'image/jpeg')).toBeNull()
  expect(clean(await cut(photo('png'), 200), 'image/png')).toBeNull()
  expect(clean(await cut(photo('webp'), 60), 'image/webp')).toBeNull()
  expect(clean(await photo('png'), 'image/svg+xml')).toBeNull()
})
