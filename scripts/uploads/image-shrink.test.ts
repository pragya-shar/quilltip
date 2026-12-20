// An image is shrunk in the browser before it is uploaded (#405): a profile
// photo to at most 256 px as JPEG; other uploads at most their width in their
// own type. The original is kept when it is small enough, when the browser
// cannot encode the type asked for, and when the result is not smaller. A GIF
// is never decoded. The browser's canvas is replaced here by a fake codec.
import { describe, expect, it, vi } from 'vitest'
import {
  AVATAR_UPLOAD,
  FLATTEN_COLOR,
  fitWithin,
  resultName,
  shrinkImage,
  type ImageCodec,
  type ShrinkTarget,
} from '@/lib/imageShrink'

const BODY: ShrinkTarget = {
  maxWidth: 1600,
  maxHeight: Number.POSITIVE_INFINITY,
  type: 'same',
  quality: 0.82,
  keepAtMostBytes: 0,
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
    size: { width: number; height: number }
    type: string
    quality: number
    background: string | null
  }[] = []
  const decode = vi.fn(async () => ({ width, height, source: {} as never }))
  const fake: ImageCodec = {
    decode,
    async encode(_image, size, type, quality, background) {
      calls.push({ size, type, quality, background })
      return encoded(type)
    },
  }
  return { fake, calls, decode }
}

const blob = (type: string, bytes: number) =>
  new Blob([new Uint8Array(bytes)], { type })

describe('a profile photo', () => {
  it('a 512 px PNG becomes a 256 px JPEG on white', async () => {
    const source = file('me.png', 'image/png', 250_000)
    const { fake, calls } = codec(512, 512, (type) => blob(type, 14_000))
    const out = await shrinkImage(source, AVATAR_UPLOAD, { codec: fake })
    expect(calls).toEqual([
      {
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

  it('a wide photo keeps its shape and is never made larger', async () => {
    const { fake, calls } = codec(4032, 3024, (type) => blob(type, 20_000))
    await shrinkImage(file('p.jpg', 'image/jpeg', 3_000_000), AVATAR_UPLOAD, {
      codec: fake,
    })
    expect(calls[0]?.size).toEqual({ width: 256, height: 192 })

    const small = codec(120, 80, (type) => blob(type, 5_000))
    await shrinkImage(file('s.png', 'image/png', 60_000), AVATAR_UPLOAD, {
      codec: small.fake,
    })
    expect(small.calls[0]?.size).toEqual({ width: 120, height: 80 })
  })

  it('a small JPEG within 256 px is kept as it is', async () => {
    const source = file('me.jpg', 'image/jpeg', 18_000)
    const { fake, calls } = codec(200, 200, (type) => blob(type, 9_000))
    expect(await shrinkImage(source, AVATAR_UPLOAD, { codec: fake })).toBe(
      source
    )
    expect(calls).toEqual([])
  })

  it('a browser that returns another type keeps the original', async () => {
    // A canvas that cannot encode the type asked for returns a PNG.
    const source = file('me.png', 'image/png', 250_000)
    const { fake } = codec(512, 512, () => blob('image/png', 40_000))
    expect(await shrinkImage(source, AVATAR_UPLOAD, { codec: fake })).toBe(
      source
    )
  })

  it('a result that is not smaller keeps the original', async () => {
    const source = file('me.jpg', 'image/jpeg', 40_000)
    const { fake } = codec(600, 600, (type) => blob(type, 40_000))
    expect(await shrinkImage(source, AVATAR_UPLOAD, { codec: fake })).toBe(
      source
    )
  })

  it('no result keeps the original', async () => {
    const source = file('me.png', 'image/png', 250_000)
    const { fake } = codec(512, 512, () => null)
    expect(await shrinkImage(source, AVATAR_UPLOAD, { codec: fake })).toBe(
      source
    )
  })

  it('a GIF is uploaded as it is, never decoded', async () => {
    const source = file('me.gif', 'image/gif', 900_000)
    const { fake, decode } = codec(800, 800, (type) => blob(type, 10_000))
    expect(await shrinkImage(source, AVATAR_UPLOAD, { codec: fake })).toBe(
      source
    )
    expect(decode).not.toHaveBeenCalled()
  })

  it('a file that cannot be read rejects', async () => {
    const failing: ImageCodec = {
      decode: async () => {
        throw new Error('Could not read image.')
      },
      encode: async () => null,
    }
    await expect(
      shrinkImage(file('x.png', 'image/png', 10), AVATAR_UPLOAD, {
        codec: failing,
      })
    ).rejects.toThrow('Could not read image.')
  })
})

describe('other uploads (article images)', () => {
  it('keep their type, are capped in width only, and get no background', async () => {
    const { fake, calls } = codec(3200, 6400, (type) => blob(type, 300_000))
    const out = await shrinkImage(
      file('shot.png', 'image/png', 2_000_000),
      BODY,
      { codec: fake }
    )
    expect(calls).toEqual([
      {
        size: { width: 1600, height: 3200 },
        type: 'image/png',
        quality: 0.82,
        background: null,
      },
    ])
    expect(out.type).toBe('image/png')
    expect(out.name).toBe('shot.png')
  })

  it('a WebP the browser cannot encode stays the original WebP', async () => {
    const source = file('w.webp', 'image/webp', 500_000)
    const { fake } = codec(2400, 1600, () => blob('image/png', 400_000))
    expect(await shrinkImage(source, BODY, { codec: fake })).toBe(source)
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
