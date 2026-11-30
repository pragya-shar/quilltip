import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'

import { compare818, parseCompareArgs, VARIANTS } from './compare-818'

const T0 = Date.UTC(2026, 11, 1)
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

// Personal data the files hold and the output must never show.
const SECRET = {
  email: 'reader-private@example.test',
  address: 'GPRIVATEADDRESSPRIVATEADDRESSPRIVATEADDRESSPRIVATEADDR',
  message: 'a private note from the reader',
  title: 'Private Working Title',
}

function files(tables: Record<string, object[]>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-818-'))
  dirs.push(dir)
  const out: Record<string, string> = {}
  for (const [name, rows] of Object.entries(tables)) {
    out[name] = path.join(dir, `${name}.jsonl`)
    fs.writeFileSync(out[name], rows.map((r) => JSON.stringify(r)).join('\n'))
  }
  return { dir, paths: out }
}

const user = (id: string, more = {}) => ({
  _id: id,
  _creationTime: T0,
  username: id,
  email: SECRET.email,
  ...more,
})
const article = (id: string, at: number, more = {}) => ({
  _id: id,
  _creationTime: at,
  slug: `slug-${id}`,
  title: SECRET.title,
  excerpt: 'A short preview of the words.',
  authorUsername: 'writer',
  authorId: 'writer',
  published: true,
  publishedAt: at,
  createdAt: at,
  ...more,
})
let n = 0
const tip = (articleId: string, tipperId: string, more = {}) => ({
  _id: `tip${n++}`,
  _creationTime: T0 + n,
  articleId,
  tipperId,
  status: 'CONFIRMED',
  contractVersion: 'v2',
  channel: 'direct',
  verifiedAt: T0,
  message: SECRET.message,
  stellarSourceAccount: SECRET.address,
  amountCents: 100,
  ...more,
})

function liveShape() {
  return files({
    users: [
      user('writer'),
      user('reader'),
      user('qa', { isTestAccount: true }),
    ],
    articles: [
      article('test', 14, { authorId: 'qa', tipCount: 0 }),
      article('e1', 2, { tipCount: 17 }),
      article('e2', 3, { tipCount: 5 }),
      article('e3', 4, { tipCount: 13 }),
      article('draft', 5, { published: false, tipCount: 50 }),
      // Older than the newest 20, with the most highlights.
      article('old', 0, { highlightCount: 9 }),
      // 16 more make exactly 20 newer than 'old', so only 'old' is outside.
      ...Array.from({ length: 16 }, (_, i) => article(`n${i}`, 5 + i)),
    ],
    tips: [
      ...Array.from({ length: 5 }, () => tip('test', 'qa')),
      tip('e1', 'reader', { contractVersion: undefined, channel: undefined }),
      tip('e3', 'reader', { verifiedAt: undefined }),
    ],
    highlightTips: [tip('e2', 'reader')],
  })
}

function run(paths: Record<string, string>) {
  return compare818({
    articles: paths.articles!,
    tips: paths.tips!,
    highlightTips: paths.highlightTips!,
    users: paths.users!,
  })
}

describe('the #818 comparison script', () => {
  it('prints four variants of three views, with the moves and reasons', () => {
    const { paths } = liveShape()
    const out = run(paths).join('\n')
    expect(VARIANTS.map(([name]) => name)).toEqual(['base', 'T', 'P', 'T+P'])
    for (const view of ['Featured', 'Most tipped', 'Trending']) {
      for (const [variant] of VARIANTS) {
        expect(out).toContain(`== ${view}, ${variant}:`)
      }
    }
    // As shipped: the two earlier articles with a counted tip are Featured,
    // the test article is not.
    const shipped = out.split('== Featured, T+P:')[1]!.split('==')[0]!
    const lines = shipped.trim().split('\n').slice(2)
    expect(lines[0]).toMatch(/^ {2}1 +\S+ +slug-e2 \|/)
    expect(lines[1]).toMatch(/^ {2}2 +\S+ +slug-e1 \|/)
    expect(shipped).not.toContain('slug-test')
    const tipped = out.split('== Most tipped, T+P:')[1]!.split('==')[0]!
    expect(tipped).toMatch(/slug-test \| .*written by a test account/)
    expect(shipped).toMatch(/slug-e3 .*1 not counted by the paid rule/)
    expect(shipped).toContain('stored count 13 not read')
    expect(shipped).toContain('1 of them passage tips')
    // Base: the test article leads with its five tips.
    const base = out.split('== Featured, base:')[1]!.split('==')[0]!
    expect(base.trim().split('\n')[2]).toMatch(/slug-test/)
    // An unpublished article is never listed.
    expect(out).not.toContain('slug-draft')
    // Trending: the old article ranked on highlights before; it now
    // follows the window, and the reason says why.
    const trending = out.split('== Trending, T+P:')[1]!.split('==')[0]!
    const oldLine = trending.split('\n').find((l) => l.includes(' slug-old |'))!
    // Old rank 4 (behind three stored counts), new rank 21: last.
    expect(oldLine).toMatch(/^ +21 +4 +slug-old \|/)
    expect(oldLine).toContain('outside the window of the newest articles')
  })

  it('reads the newest rows first above the bound, as the server does (#923)', () => {
    const { paths } = files({
      users: [user('writer'), user('reader')],
      articles: [article('busy', 1)],
      tips: [
        // 51 older rows that do not count, then four newer paid tips.
        ...Array.from({ length: 51 }, () =>
          tip('busy', 'reader', { verifiedAt: undefined })
        ),
        ...Array.from({ length: 4 }, () => tip('busy', 'reader')),
      ],
      highlightTips: [],
    })
    const featured = run(paths)
      .join('\n')
      .split('== Featured, T+P:')[1]!
      .split('==')[0]!
    expect(featured).toMatch(/slug-busy \| +0 +4 +51 \|/)
  })

  it('leaves test accounts out at any number of them (#923)', () => {
    const { paths } = files({
      users: [
        user('writer'),
        user('qa', { isTestAccount: true }),
        ...Array.from({ length: 250 }, (_, i) =>
          user(`qa${i}`, { isTestAccount: true })
        ),
      ],
      articles: [article('qa-tipped', 1)],
      tips: [tip('qa-tipped', 'qa'), tip('qa-tipped', 'qa')],
      highlightTips: [],
    })
    const out = run(paths).join('\n')
    expect(out).toContain('Test accounts: 251.')
    const featured = out.split('== Featured, T+P:')[1]!.split('==')[0]!
    expect(featured).toContain('(fallback: newest first)')
    expect(featured).toMatch(/slug-qa-tipped \| +0 +0 +2 \|/)
  })

  it('ties on creation time, as the server does (#923)', () => {
    const { paths } = files({
      users: [user('writer'), user('reader')],
      articles: [
        // Same publishedAt; the stored createdAt runs against creation.
        article('first', 1, { publishedAt: 5, createdAt: 9 }),
        article('second', 2, { publishedAt: 5, createdAt: 1 }),
      ],
      tips: [tip('first', 'reader'), tip('second', 'reader')],
      highlightTips: [],
    })
    const featured = run(paths)
      .join('\n')
      .split('== Featured, T+P:')[1]!
      .split('==')[0]!
    const lines = featured.trim().split('\n').slice(2)
    expect(lines[0]).toMatch(/^ {2}1 .* slug-second \|/)
    expect(lines[1]).toMatch(/^ {2}2 .* slug-first \|/)
  })

  it('prints no personal data and writes nothing', () => {
    const { dir, paths } = liveShape()
    const before = fs.readdirSync(dir).sort()
    const out = run(paths).join('\n')
    for (const value of [
      SECRET.email,
      SECRET.address,
      SECRET.message,
      SECRET.title,
      'reader',
      'qa ',
    ]) {
      expect(out).not.toContain(value)
    }
    expect(fs.readdirSync(dir).sort()).toEqual(before)
  })

  it('takes exactly the four files as arguments', () => {
    const ok = parseCompareArgs([
      '--articles',
      'a',
      '--tips',
      't',
      '--highlight-tips',
      'h',
      '--users',
      'u',
    ])
    expect(ok).toEqual({
      articles: 'a',
      tips: 't',
      highlightTips: 'h',
      users: 'u',
    })
    expect(() => parseCompareArgs(['--articles', 'a'])).toThrow('Missing')
    expect(() => parseCompareArgs(['--out', 'x'])).toThrow('Usage')
    expect(() =>
      parseCompareArgs(['--articles', 'a', '--articles', 'b'])
    ).toThrow('Usage')
  })

  it('refuses a file of the wrong table', () => {
    const { paths } = liveShape()
    expect(() => run({ ...paths, users: paths.tips! })).toThrow(
      'users: line 1 has no username; wrong file?'
    )
  })
})
