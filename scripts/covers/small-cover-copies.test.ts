// The operator's script for the smaller cover copies: the picture it makes,
// what it leaves alone, and that its words hold no address, title or id. The
// steps it shares with the photo script are tested there
// (scripts/profile/small-photo-copies.test.ts).
import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'

import type { ConvexCli } from '../chain/backfill-events'
import { main, smallCopyOf } from './small-cover-copies'

/** A picture that does not compress to nothing: a wash of noise. */
async function picture(width: number, height: number, alpha = 255, noise = 90) {
  const pixels = Buffer.alloc(width * height * 4)
  let seed = 7
  for (let i = 0; i < pixels.length; i += 4) {
    seed = (seed * 1103515245 + 12345) % 2147483648
    pixels[i] = 60 + (seed % noise)
    pixels[i + 1] = 40 + ((i / 4) % width) / 8
    pixels[i + 2] = 120
    pixels[i + 3] = 255
  }
  pixels[3] = alpha
  return sharp(pixels, { raw: { width, height, channels: 4 } })
    .png()
    .toBuffer()
}
const sizeOf = async (copy: unknown) => {
  expect(copy).toBeInstanceOf(Buffer)
  const { format, width, height } = await sharp(copy as Buffer).metadata()
  return { format, width, height }
}

describe('the smaller cover', () => {
  it('is the whole cover, 1,100 px wide, as JPEG', async () => {
    expect(await sizeOf(await smallCopyOf(await picture(1600, 900)))).toEqual({
      format: 'jpeg',
      width: 1100,
      height: 619,
    })
  })

  it('is never larger than the cover', async () => {
    expect(await sizeOf(await smallCopyOf(await picture(800, 1000)))).toEqual({
      format: 'jpeg',
      width: 800,
      height: 1000,
    })
  })

  it('stands the right way up', async () => {
    const side = await sharp(await picture(1600, 900))
      .withMetadata({ orientation: 6 })
      .tiff({ compression: 'none' })
      .toBuffer()
    expect(await sizeOf(await smallCopyOf(side))).toMatchObject({
      width: 900,
      height: 1600,
    })
  })

  it('is not made for a cover it would change or barely shrink', async () => {
    expect(await smallCopyOf(await picture(1600, 900, 128))).toBe('transparent')
    const small = await sharp(await picture(1100, 619))
      .jpeg({ quality: 85, mozjpeg: true })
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
  const address = 'http://127.0.0.1:4631/api/storage/file-0'
  /** A deployment with one cover, on this machine. It has its own thread:
   * the script waits for each command it starts. */
  const deployment = async () => {
    const thread = new Worker(
      `
      const { parentPort, workerData } = require('node:worker_threads')
      let copied = 0
      const server = require('node:http').createServer(async (request, response) => {
        let body = ''
        for await (const part of request.setEncoding('utf8')) body += part
        const { path, args } = JSON.parse(body)
        parentPort.postMessage({ path, args })
        if (path === 'coverCopies:store') copied = 1
        const value = path === 'coverCopies:store' ? 'saved' : {
          covers: 1, copied, elsewhere: 0, cursor: '', done: true,
          todo: copied ? [] : [{ articleId: 'article-0', cover: workerData }],
        }
        response.setHeader('Content-Type', 'application/json')
        response.end(JSON.stringify({ status: 'success', value, logLines: [] }))
      })
      server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port))
      `,
      { eval: true, workerData: address }
    )
    const [port] = (await once(thread, 'message')) as [number]
    const asked: { path: string; args: Record<string, string> }[] = []
    thread.on('message', (call) => asked.push(call))
    return { port, asked, close: () => thread.terminate() }
  }
  const run = async (argv: string[]) => {
    const calls: { name: string; input: Record<string, string> }[] = []
    const cli: ConvexCli = ([, name, json]) => {
      calls.push({ name: name!, input: JSON.parse(json!) })
      const copied = calls.some((call) => call.name === 'coverCopies:store')
      return {
        status: 0,
        stderr: '',
        stdout: JSON.stringify(
          name === 'coverCopies:page'
            ? {
                covers: 1,
                copied: copied ? 1 : 0,
                elsewhere: 0,
                todo: copied
                  ? []
                  : [{ articleId: 'article-0', cover: address }],
                cursor: '',
                done: true,
              }
            : 'saved'
        ),
      }
    }
    const cover = await picture(1600, 900)
    const lines: string[] = []
    const code = await main(
      argv,
      env,
      cli,
      async (from) => {
        expect(from).toBe(address)
        return cover
      },
      (line) => lines.push(line)
    )
    const words = lines.join('\n')
    expect(words).not.toMatch(/article-|file-|storage\//)
    return { code, words, calls }
  }

  it('writes nothing without --apply, and counts what it would do', async () => {
    const { code, words, calls } = await run([])
    expect(code).toBe(0)
    expect(calls.map(({ name }) => name)).toEqual(['coverCopies:page'])
    expect(words).toContain('DRY RUN, nothing is written: local backend')
    expect(words).toContain('Covers: 1. With a copy: 0.')
    expect(words).toMatch(/Copies to make: 1 \(\d+ KB of covers, \d+ KB/)
  })

  it('hands each copy over with the article and the cover it was made from', async () => {
    const { words, calls } = await run(['--apply'])
    const { jpeg, ...rest } = calls.find(
      ({ name }) => name === 'coverCopies:store'
    )!.input
    expect(rest).toEqual({ articleId: 'article-0', cover: address })
    expect(await sizeOf(Buffer.from(jpeg!, 'base64'))).toMatchObject({
      format: 'jpeg',
      width: 1100,
    })
    expect(words).toContain('Copies made: 1 ')
    expect(words).toContain('Now: 1 covers, 1 with a copy, 0 without.')
  })

  it('hands over a copy too long for a command line, through the real Convex command', async () => {
    const { port, asked, close } = await deployment()
    const cover = await picture(1600, 900, 255, 190)
    const lines: string[] = []
    try {
      const code = await main(
        ['--apply'],
        {
          ...env,
          PATH: process.env.PATH,
          CONVEX_SELF_HOSTED_URL: `http://127.0.0.1:${port}`,
        },
        undefined,
        async () => cover,
        (line) => lines.push(line)
      )
      expect(code).toBe(0)
    } finally {
      await close()
    }
    expect(asked.map(({ path }) => path)).toEqual([
      'coverCopies:page',
      'coverCopies:store',
      'coverCopies:page',
    ])
    const { jpeg, ...rest } = asked[1]!.args
    expect(rest).toEqual({ articleId: 'article-0', cover: address })
    // Linux stops at 128 KiB for one argument.
    expect(jpeg!.length).toBeGreaterThan(128 * 1024)
    expect(Buffer.from(jpeg!, 'base64')).toEqual(await smallCopyOf(cover))
    expect(lines.at(-1)).toBe('Now: 1 covers, 1 with a copy, 0 without.')
  }, 60_000)
})
