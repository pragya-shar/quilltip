// The operator's script for the small photo copies (#405): the picture it
// makes, what it leaves alone, and that its words hold no address, name or id.
import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'

import { main, smallCopyOf } from './small-photo-copies'
import type { ConvexCli } from '../chain/backfill-events'

/** A picture that does not compress to nothing: a wash of noise. */
async function picture(width: number, height: number, alpha = 1) {
  const pixels = Buffer.alloc(width * height * 4)
  let seed = 7
  for (let i = 0; i < pixels.length; i += 4) {
    seed = (seed * 1103515245 + 12345) % 2147483648
    pixels[i] = 60 + (seed % 90)
    pixels[i + 1] = 40 + ((i / 4) % width) / 4
    pixels[i + 2] = 120
    pixels[i + 3] = 255
  }
  pixels[3] = Math.round(alpha * 255)
  return sharp(pixels, { raw: { width, height, channels: 4 } })
    .png()
    .toBuffer()
}

describe('the small copy', () => {
  it('is the centre square of the photo, at most 256 px, as JPEG', async () => {
    const copy = await smallCopyOf(await picture(800, 512))
    expect(copy).toBeInstanceOf(Buffer)
    const { format, width, height } = await sharp(copy as Buffer).metadata()
    expect({ format, width, height }).toEqual({
      format: 'jpeg',
      width: 256,
      height: 256,
    })
  })

  it('is never larger than the photo and stands the right way up', async () => {
    // Red above blue once turned: stored on its side, as phones do.
    const side = await sharp({
      create: { width: 200, height: 200, channels: 3, background: '#00f' },
    })
      .composite([
        {
          input: {
            create: {
              width: 100,
              height: 200,
              channels: 3,
              background: '#f00',
            },
          },
          left: 0,
          top: 0,
        },
      ])
      .withMetadata({ orientation: 6 })
      .tiff({ compression: 'none' })
      .toBuffer()
    const copy = (await smallCopyOf(side)) as Buffer
    const { data, info } = await sharp(copy)
      .raw()
      .toBuffer({ resolveWithObject: true })
    expect([info.width, info.height]).toEqual([200, 200])
    const red = (x: number, y: number) =>
      data[(y * info.width + x) * info.channels]!
    expect(red(100, 10)).toBeGreaterThan(200)
    expect(red(100, 190)).toBeLessThan(60)
  })

  it('is not made for a photo it would change or barely shrink', async () => {
    expect(await smallCopyOf(await picture(512, 512, 0.5))).toBe('transparent')
    const frames = await Promise.all(
      ['#f00', '#00f'].map((background) =>
        sharp({ create: { width: 64, height: 64, channels: 3, background } })
          .png()
          .toBuffer()
      )
    )
    const moving = await sharp(frames, { join: { animated: true } })
      .gif({ delay: [100, 100] })
      .toBuffer()
    expect(await smallCopyOf(moving)).toBe('moving')
    const small = await sharp(await picture(256, 256))
      .jpeg({ quality: 85 })
      .toBuffer()
    expect(await smallCopyOf(small)).toBe('notSmaller')
    expect(await smallCopyOf(Buffer.from('<html>'))).toBe('unreadable')
  })
})

describe('the script', () => {
  const env = {
    NEXT_PUBLIC_STELLAR_NETWORK: 'TESTNET',
    QUILLTIP_NETWORK_GUARD_OPT_IN: 'testnet',
    CONVEX_SELF_HOSTED_URL: 'http://127.0.0.1:4631',
    CONVEX_SELF_HOSTED_ADMIN_KEY: 'local-key',
  }
  const address = (n: number) => `http://127.0.0.1:4631/api/storage/file-${n}`

  /** A deployment of `count` photos, two to a page, and its writes. */
  function deployment(count: number, store: (userId: string) => string) {
    const copies = new Set<string>()
    const calls: string[] = []
    const cli: ConvexCli = (args) => {
      const [, name, json] = args
      calls.push(name!)
      const input = JSON.parse(json!)
      if (name === 'photoCopies:page') {
        const start = Number(input.cursor ?? 0)
        const all = Array.from({ length: count }, (_, n) => n)
        const rows = all.slice(start, start + 2)
        return {
          status: 0,
          stderr: '',
          stdout: JSON.stringify({
            photos: rows.length,
            copied: rows.filter((n) => copies.has(`user-${n}`)).length,
            elsewhere: 0,
            todo: rows
              .filter((n) => !copies.has(`user-${n}`))
              .map((n) => ({ userId: `user-${n}`, photo: address(n) })),
            cursor: String(start + 2),
            done: start + 2 >= count,
          }),
        }
      }
      const result = store(input.userId)
      if (result === 'saved') copies.add(input.userId)
      return result === 'broken'
        ? { status: 1, stdout: '', stderr: `Uncaught ${json}` }
        : { status: 0, stdout: JSON.stringify(result), stderr: '' }
    }
    return { cli, calls, copies }
  }

  async function run(argv: string[], cli: ConvexCli, target: object = env) {
    const photo = await picture(512, 512)
    const clear = await picture(512, 512, 0)
    const lines: string[] = []
    const read = vi.fn(async (from: string) => {
      if (from === address(1)) return clear
      if (from === address(2)) throw new Error(`HTTP 404 ${from}`)
      return photo
    })
    let failure = ''
    const code = await main(
      argv,
      target as Record<string, string>,
      cli,
      read,
      (line) => lines.push(line)
    ).catch((error: Error) => {
      failure = error.message
      return 1
    })
    const words = [...lines, failure].join('\n')
    expect(words).not.toMatch(/user-|file-|storage\//)
    return { code, words, read }
  }

  it('writes nothing in a dry run, and counts what it would do', async () => {
    const { cli, calls } = deployment(5, () => 'saved')
    const { code, words } = await run([], cli)
    expect(code).toBe(0)
    expect(new Set(calls)).toEqual(new Set(['photoCopies:page']))
    expect(words).toContain('DRY RUN, nothing is written: local backend')
    expect(words).toContain('Photos: 5. With a copy: 0.')
    expect(words).toMatch(/Copies to make: 3 \(\d+ KB of photos, \d+ KB/)
    expect(words).toContain('Skipped: 1 with a transparent part.')
    expect(words).toContain('Skipped: 1 that could not be read.')
  })

  it('makes each copy once, and a second run leaves them alone', async () => {
    const { cli, calls, copies } = deployment(5, () => 'saved')
    const first = await run(['--apply'], cli)
    expect(first.words).toContain('Copies made: 3 ')
    expect(first.words).toContain('Now: 5 photos, 3 with a copy, 2 without.')
    expect(copies.size).toBe(3)
    const stores = () => calls.filter((c) => c === 'photoCopies:store').length
    expect(stores()).toBe(3)
    const second = await run(['--apply'], cli)
    expect(second.words).toContain('With a copy: 3.')
    expect(second.words).toContain('Copies made: 0 ')
    expect(stores()).toBe(3)
  })

  it('counts a photo that changed meanwhile, and goes on', async () => {
    const { cli } = deployment(5, (id) =>
      id === 'user-0' ? 'changed' : 'saved'
    )
    const { words } = await run(['--apply'], cli)
    expect(words).toContain('Copies made: 2 ')
    expect(words).toContain('Skipped: 1 changed while the copy was made.')
  })

  it('does not count a copy that another run made meanwhile', async () => {
    const { cli } = deployment(5, (id) =>
      id === 'user-0' ? 'present' : 'saved'
    )
    const { words } = await run(['--apply'], cli)
    expect(words).toContain('Copies made: 2 ')
    expect(words).toContain('Skipped: 1 that got their copy from another run.')
  })

  it('stops at a failed step and does not repeat what the CLI said', async () => {
    const { cli } = deployment(5, () => 'broken')
    const { code, words } = await run(['--apply'], cli)
    expect(code).toBe(1)
    expect(words).toContain('photoCopies:store failed (exit 1)')
  })

  it("refuses the site's backend without its approval, before any read", async () => {
    const { cli, calls } = deployment(5, () => 'saved')
    const site = {
      NEXT_PUBLIC_STELLAR_NETWORK: 'TESTNET',
      QUILLTIP_NETWORK_GUARD_OPT_IN: 'testnet',
      CONVEX_DEPLOYMENT: 'dev:tacit-salmon-216',
    }
    const refused = await run(['--apply'], cli, site)
    expect(refused.code).toBe(1)
    expect(calls).toEqual([])
    const approved = await run([], cli, {
      ...site,
      QUILLTIP_LIVE_BACKEND_OPERATIONAL_APPROVAL: 'tacit-salmon-216',
    })
    expect(approved.code).toBe(0)
    expect(approved.words).toContain('tacit-salmon-216')
  })

  it('refuses an option it does not know', async () => {
    const { cli, calls } = deployment(1, () => 'saved')
    expect((await run(['--aply'], cli)).code).toBe(2)
    expect(calls).toEqual([])
  })
})
