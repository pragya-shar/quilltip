// An image is shrunk in the browser before it is uploaded (#405). A profile
// photo becomes a square JPEG of at most 256 px: the centre square, a GIF's
// first frame. Only a small square JPEG is kept as it is, and a file the
// browser cannot read, draw or encode as a JPEG is refused. Other uploads
// (article images) keep their own type and shape, at most their width; a GIF
// uploads as it is, and the original is kept when the result is not smaller,
// has another type, or the canvas fails. The browser's canvas is replaced
// here by a fake codec, except where the real encoder runs on a fake canvas.
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AVATAR_UPLOAD,
  FLATTEN_COLOR,
  UnreadableImageError,
  UnusableImageError,
  browserCodec,
  fitWithin,
  profilePhotoFile,
  resultName,
  shrinkImage,
  type Area,
  type ImageCodec,
  type ShrinkTarget,
} from '@/lib/imageShrink'

const BODY: ShrinkTarget = {
  maxWidth: 1600,
  maxHeight: Number.POSITIVE_INFINITY,
  type: 'same',
  quality: 0.82,
  keepAtMostBytes: 0,
  square: false,
}

function file(name: string, type: string, bytes: number) {
  return new File([new Uint8Array(bytes)], name, { type })
}

/** A codec that decodes to the given size and encodes to the given blob. */
function codec(
  width: number,
  height: number,
  encoded: (type: string) => Blob | null
) {
  const calls: {
    area: Area
    size: { width: number; height: number }
    type: string
    quality: number
    background: string | null
  }[] = []
  const decode = vi.fn(async () => ({ width, height, source: {} as never }))
  const fake: ImageCodec = {
    decode,
    async encode(_image, area, size, type, quality, background) {
      calls.push({ area, size, type, quality, background })
      return encoded(type)
    },
  }
  return { fake, calls, decode }
}

const blob = (type: string, bytes: number) =>
  new Blob([new Uint8Array(bytes)], { type })

const unreadable: ImageCodec = {
  decode: async () => {
    throw new UnreadableImageError()
  },
  encode: async () => null,
}

describe('a profile photo', () => {
  it('a 512 px PNG becomes a 256 px JPEG on white', async () => {
    const source = file('me.png', 'image/png', 250_000)
    const { fake, calls } = codec(512, 512, (type) => blob(type, 14_000))
    const out = await shrinkImage(source, AVATAR_UPLOAD, { codec: fake })
    expect(calls).toEqual([
      {
        area: { x: 0, y: 0, width: 512, height: 512 },
        size: { width: 256, height: 256 },
        type: 'image/jpeg',
        quality: 0.85,
        background: FLATTEN_COLOR,
      },
    ])
    expect(out.type).toBe('image/jpeg')
    expect(out.name).toBe('me.jpg')
    expect(out.size).toBe(14_000)
  })

  it('a 16:9 and a 9:16 photo give the 256 px centre square', async () => {
    const wide = codec(1920, 1080, (type) => blob(type, 20_000))
    await shrinkImage(file('w.jpg', 'image/jpeg', 3_000_000), AVATAR_UPLOAD, {
      codec: wide.fake,
    })
    expect(wide.calls[0]).toMatchObject({
      area: { x: 420, y: 0, width: 1080, height: 1080 },
      size: { width: 256, height: 256 },
    })

    const tall = codec(1080, 1920, (type) => blob(type, 20_000))
    await shrinkImage(file('t.jpg', 'image/jpeg', 3_000_000), AVATAR_UPLOAD, {
      codec: tall.fake,
    })
    expect(tall.calls[0]).toMatchObject({
      area: { x: 0, y: 420, width: 1080, height: 1080 },
      size: { width: 256, height: 256 },
    })
  })

  it('a 100 x 60 photo gives its 60 x 60 centre, never made larger', async () => {
    const small = codec(100, 60, (type) => blob(type, 3_000))
    const out = await shrinkImage(
      file('s.jpg', 'image/jpeg', 4_000),
      AVATAR_UPLOAD,
      { codec: small.fake }
    )
    expect(small.calls[0]).toMatchObject({
      area: { x: 20, y: 0, width: 60, height: 60 },
      size: { width: 60, height: 60 },
    })
    expect(out.type).toBe('image/jpeg')
  })

  it('a small square JPEG of 32 KB or less is kept as it is', async () => {
    const source = file('me.jpg', 'image/jpeg', 32 * 1024)
    const { fake, calls } = codec(200, 200, (type) => blob(type, 9_000))
    expect(await shrinkImage(source, AVATAR_UPLOAD, { codec: fake })).toBe(
      source
    )
    expect(calls).toEqual([])
  })

  it('a square JPEG within 256 px but over 32 KB is encoded again', async () => {
    const { fake, calls } = codec(200, 200, (type) => blob(type, 12_000))
    const out = await shrinkImage(
      file('me.jpg', 'image/jpeg', 40 * 1024),
      AVATAR_UPLOAD,
      { codec: fake }
    )
    expect(calls).toHaveLength(1)
    expect(out.size).toBe(12_000)
  })

  it('a small WebP or PNG becomes a JPEG, even when the JPEG is larger', async () => {
    const webp = codec(200, 200, (type) => blob(type, 9_000))
    const fromWebp = await shrinkImage(
      file('me.webp', 'image/webp', 20_000),
      AVATAR_UPLOAD,
      { codec: webp.fake }
    )
    expect(fromWebp.type).toBe('image/jpeg')
    expect(fromWebp.name).toBe('me.jpg')

    const png = codec(64, 64, (type) => blob(type, 3_000))
    const fromPng = await shrinkImage(
      file('dot.png', 'image/png', 900),
      AVATAR_UPLOAD,
      { codec: png.fake }
    )
    expect(fromPng.type).toBe('image/jpeg')
    expect(fromPng.size).toBe(3_000)
  })

  it('a GIF becomes a JPEG of its first frame', async () => {
    const source = file('me.gif', 'image/gif', 900_000)
    const { fake, calls, decode } = codec(800, 600, (type) =>
      blob(type, 10_000)
    )
    const out = await shrinkImage(source, AVATAR_UPLOAD, { codec: fake })
    expect(decode).toHaveBeenCalledTimes(1)
    expect(calls[0]).toMatchObject({
      area: { x: 100, y: 0, width: 600, height: 600 },
      size: { width: 256, height: 256 },
      type: 'image/jpeg',
    })
    expect(out.type).toBe('image/jpeg')
    expect(out.name).toBe('me.jpg')
  })

  it('only a file that cannot be read is called so, not a slow browser or one with no JPEG', async () => {
    const photo = file('me.png', 'image/png', 900_000)
    const refusal = (codec: ImageCodec) =>
      profilePhotoFile(photo, { codec }).then(
        () => null,
        (error: unknown) => error
      )
    expect(await refusal(unreadable)).toBeInstanceOf(UnreadableImageError)
    const slow: ImageCodec = {
      ...unreadable,
      decode: () => Promise.reject(new Error('timed out')),
    }
    const noJpeg = codec(400, 400, () => blob('image/png', 5_000)).fake
    for (const healthy of [slow, noJpeg]) {
      const error = await refusal(healthy)
      expect(error).toBeInstanceOf(UnusableImageError)
      expect(error).not.toBeInstanceOf(UnreadableImageError)
    }
  })

  it('a GIF that cannot be read or encoded is refused, never uploaded as it is', async () => {
    const gif = file('me.gif', 'image/gif', 900_000)
    await expect(profilePhotoFile(gif, { codec: unreadable })).rejects.toThrow(
      UnusableImageError
    )
    const noJpeg = codec(400, 400, () => blob('image/png', 5_000))
    await expect(profilePhotoFile(gif, { codec: noJpeg.fake })).rejects.toThrow(
      UnusableImageError
    )
    const noResult = codec(400, 400, () => null)
    await expect(
      profilePhotoFile(gif, { codec: noResult.fake })
    ).rejects.toThrow(UnusableImageError)
  })

  it('a PNG, WebP or JPEG that cannot be read is refused, never uploaded as it is', async () => {
    for (const source of [
      file('me.png', 'image/png', 250_000),
      file('me.webp', 'image/webp', 250_000),
      file('me.jpg', 'image/jpeg', 250_000),
    ]) {
      await expect(
        profilePhotoFile(source, { codec: unreadable })
      ).rejects.toThrow(UnusableImageError)
    }
  })

  it('a browser that returns another type refuses the photo', async () => {
    // A canvas that cannot encode the type asked for returns a PNG.
    const source = file('me.png', 'image/png', 250_000)
    const { fake } = codec(512, 512, () => blob('image/png', 40_000))
    await expect(
      shrinkImage(source, AVATAR_UPLOAD, { codec: fake })
    ).rejects.toThrow(UnusableImageError)
  })

  it('no result refuses the photo', async () => {
    const source = file('me.png', 'image/png', 250_000)
    const { fake } = codec(512, 512, () => null)
    await expect(
      shrinkImage(source, AVATAR_UPLOAD, { codec: fake })
    ).rejects.toThrow(UnusableImageError)
  })

  it('an aborted read stays an abort', async () => {
    const aborting: ImageCodec = {
      decode: async () => {
        throw new DOMException('Upload canceled', 'AbortError')
      },
      encode: async () => null,
    }
    await expect(
      shrinkImage(file('x.png', 'image/png', 10), AVATAR_UPLOAD, {
        codec: aborting,
      })
    ).rejects.toThrow('Upload canceled')
  })
})

describe('other uploads (article images)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('keep their type, are capped in width only, and get no background', async () => {
    const { fake, calls } = codec(3200, 6400, (type) => blob(type, 300_000))
    const out = await shrinkImage(
      file('shot.png', 'image/png', 2_000_000),
      BODY,
      { codec: fake }
    )
    expect(calls).toEqual([
      {
        area: { x: 0, y: 0, width: 3200, height: 6400 },
        size: { width: 1600, height: 3200 },
        type: 'image/png',
        quality: 0.82,
        background: null,
      },
    ])
    expect(out.type).toBe('image/png')
    expect(out.name).toBe('shot.png')
  })

  it('a wide picture keeps its shape and is never made larger', async () => {
    const wide = codec(4032, 3024, (type) => blob(type, 20_000))
    await shrinkImage(file('p.jpg', 'image/jpeg', 3_000_000), BODY, {
      codec: wide.fake,
    })
    expect(wide.calls[0]?.size).toEqual({ width: 1600, height: 1200 })

    const small = codec(120, 80, (type) => blob(type, 5_000))
    await shrinkImage(file('s.png', 'image/png', 60_000), BODY, {
      codec: small.fake,
    })
    expect(small.calls[0]?.size).toEqual({ width: 120, height: 80 })
  })

  it('a result that is not smaller keeps the original', async () => {
    const source = file('me.jpg', 'image/jpeg', 40_000)
    const { fake } = codec(600, 600, (type) => blob(type, 40_000))
    expect(await shrinkImage(source, BODY, { codec: fake })).toBe(source)
  })

  it('a GIF is uploaded as it is, never decoded', async () => {
    const source = file('anim.gif', 'image/gif', 900_000)
    const { fake, decode } = codec(800, 800, (type) => blob(type, 10_000))
    expect(await shrinkImage(source, BODY, { codec: fake })).toBe(source)
    expect(decode).not.toHaveBeenCalled()
  })

  it('a picture that cannot be read rejects, and is not uploaded', async () => {
    await expect(
      shrinkImage(file('x.png', 'image/png', 10), BODY, { codec: unreadable })
    ).rejects.toThrow(UnreadableImageError)
  })

  it('a WebP the browser cannot encode stays the original WebP', async () => {
    const source = file('w.webp', 'image/webp', 500_000)
    const { fake } = codec(2400, 1600, () => blob('image/png', 400_000))
    expect(await shrinkImage(source, BODY, { codec: fake })).toBe(source)
  })

  it('a canvas with no 2D context keeps the original', async () => {
    // The real encoder, on a canvas that gives no context (as a browser
    // does for a canvas over its size limit).
    vi.stubGlobal('document', {
      createElement: () => ({ width: 0, height: 0, getContext: () => null }),
    })
    const source = file('long.png', 'image/png', 4_000_000)
    const { fake } = codec(1200, 15_000, () => null)
    const out = await shrinkImage(source, BODY, {
      codec: { decode: fake.decode, encode: browserCodec.encode },
    })
    expect(out).toBe(source)
  })

  it('a drawImage that throws in the real encoder: an article image keeps the original, a profile photo is refused', async () => {
    // A stand-in canvas whose 2D context throws while drawing.
    const drawImage = vi.fn(() => {
      throw new Error('draw failed')
    })
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ fillRect: () => {}, drawImage }),
      }),
    })
    const { fake } = codec(2000, 1000, () => null)
    const real: ImageCodec = {
      decode: fake.decode,
      encode: browserCodec.encode,
    }
    const picture = file('p.png', 'image/png', 900_000)
    expect(await shrinkImage(picture, BODY, { codec: real })).toBe(picture)
    await expect(
      profilePhotoFile(file('me.png', 'image/png', 900_000), { codec: real })
    ).rejects.toThrow(UnusableImageError)
    expect(drawImage).toHaveBeenCalledTimes(2)
  })

  it('a draw or encode that throws keeps the original', async () => {
    const throwing: ImageCodec = {
      decode: async () => ({ width: 2000, height: 1000, source: {} as never }),
      encode: async () => {
        throw new Error('draw failed')
      },
    }
    const source = file('p.png', 'image/png', 900_000)
    expect(await shrinkImage(source, BODY, { codec: throwing })).toBe(source)
  })
})

describe('fitWithin and resultName', () => {
  it('fits a box, never upscales, never reaches zero', () => {
    expect(fitWithin(512, 512, 256, 256)).toEqual({ width: 256, height: 256 })
    expect(fitWithin(300, 1200, 256, 256)).toEqual({ width: 64, height: 256 })
    expect(fitWithin(100, 50, 256, 256)).toEqual({ width: 100, height: 50 })
    expect(fitWithin(5000, 1, 256, 256)).toEqual({ width: 256, height: 1 })
  })

  it('names the result by its type', () => {
    expect(resultName('me.png', 'image/jpeg')).toBe('me.jpg')
    expect(resultName('photo', 'image/jpeg')).toBe('photo.jpg')
    expect(resultName('.hidden', 'image/jpeg')).toBe('.hidden.jpg')
    expect(resultName('a.b.webp', 'image/webp')).toBe('a.b.webp')
  })
})
