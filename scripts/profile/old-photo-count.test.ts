// The count of old photo files: each file once, in the right group, and no
// address, name or id in the script's words.
import { describe, expect, it } from 'vitest'

import type { ConvexCli } from '../chain/backfill-events'
import { main } from './old-photo-count'

const ENV = {
  NEXT_PUBLIC_STELLAR_NETWORK: 'TESTNET',
  QUILLTIP_NETWORK_GUARD_OPT_IN: 'testnet',
  CONVEX_SELF_HOSTED_URL: 'http://127.0.0.1:4640',
  CONVEX_SELF_HOSTED_ADMIN_KEY: 'local-only',
}
const at = (name: string) => `https://store.test/api/storage/${name}`
const file = (name: string, more: object = {}) => ({
  file: `id-${name}`,
  address: at(name) as string | null,
  bytes: 1024,
  used: false,
  recorded: true,
  ...more,
})

function backend(pages: Record<string, object[]>) {
  const calls: string[] = []
  const convex: ConvexCli = ([, name = '', args = '{}']) => {
    const read = name.replace('photoFiles:', '')
    const { cursor } = JSON.parse(args) as { cursor: string | null }
    calls.push(read)
    const all = pages[read] ?? []
    const index = Number(cursor ?? 0)
    const body = {
      ...all[index],
      cursor: String(index + 1),
      done: index >= all.length - 1,
    }
    return { status: 0, stdout: JSON.stringify(body), stderr: '' }
  }
  return { convex, calls }
}

describe('the count of old photo files', () => {
  it('puts each file in one group, over every page, and names none', async () => {
    const { convex, calls } = backend({
      files: [
        {
          files: [
            file('now', { used: true }),
            file('in-article', { used: true }),
            file('removed', { bytes: 2048 }),
            // A second record of the same file counts once.
            file('removed', { bytes: 2048 }),
          ],
        },
        {
          files: [
            file('before', { recorded: false, bytes: 250 * 1024 }),
            file('before-in-article', { recorded: false }),
            file('odd', { used: true }),
            file('gone', { address: null, bytes: 0 }),
          ],
        },
      ],
      accounts: [{ addresses: [at('now')] }, { addresses: [] }],
      articles: [
        { addresses: [at('in-article')] },
        { addresses: [`${at('before-in-article')}?v=2#top`] },
      ],
    })
    const lines: string[] = []
    expect(await main([], ENV, convex, (line) => lines.push(line))).toBe(0)
    expect(lines).toEqual([
      'COUNT ONLY, nothing is written: local backend',
      'Files recorded as profile photos: 7.',
      'Shown by an account now: 1 (1 KB).',
      'Not a profile photo now, but used by an article: 2 (2 KB).',
      'Recorded as used, with no page that shows it: 1 (1 KB).',
      'Used by nothing, and every use since the upload is recorded: 1 (2 KB).',
      'Used by nothing today, from before uses were recorded: 1 (250 KB).',
      'Already deleted: 1 (0 KB).',
    ])
    // It calls the three reads and nothing else.
    expect([...new Set(calls)].sort()).toEqual([
      'accounts',
      'articles',
      'files',
    ])
  })

  it('has no option, and a failed step names the function only', async () => {
    const lines: string[] = []
    const print = (line: string) => lines.push(line)
    const { convex } = backend({})
    expect(await main(['--apply'], ENV, convex, print)).toBe(2)
    expect(lines).toEqual(['Usage: bun scripts/profile/old-photo-count.ts'])
    const failing: ConvexCli = () => ({
      status: 1,
      stdout: '',
      stderr: at('secret'),
    })
    await expect(main([], ENV, failing, print)).rejects.toThrow(
      /^photoFiles:files failed \(exit 1\)\. [^/]*$/
    )
  })

  it('does not start on a target the guard refuses', async () => {
    const { convex, calls } = backend({})
    await expect(
      main([], { ...ENV, NEXT_PUBLIC_STELLAR_NETWORK: 'PUBLIC' }, convex)
    ).rejects.toThrow()
    expect(calls).toEqual([])
  })
})
