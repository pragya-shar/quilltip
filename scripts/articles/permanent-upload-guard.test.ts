/// <reference types="vite/client" />
/**
 * A permanent copy cannot be taken back, so only an explicit request makes
 * one. Every reference to a function of `convex/arweave.ts` is listed here
 * with the function that holds it; a new one fails until it is listed. The
 * one public holder, `write.publish`, schedules the upload only when the
 * caller sends `permanentCopy: true`, and no other public publish path
 * schedules it at all.
 */
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import { publishDraft } from './publishDraft'

// No network: an upload would only be recorded, and none is expected to run.
const uploads = vi.hoisted(() => [] as unknown[])
vi.mock('../../lib/arweave/client', () => ({
  parseWalletKey: () => ({}),
  uploadArticle: async (upload: unknown) => {
    uploads.push(upload)
    return { success: false, error: 'uploads are not allowed in this test' }
  },
  getTransactionStatus: async () => ({ confirmed: false, confirmations: 0 }),
}))

const modules = import.meta.glob('../../convex/**/*.ts')
const convexSources = import.meta.glob('../../convex/**/*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

const PUBLIC_KINDS = new Set(['query', 'mutation', 'action', 'httpAction'])

/** Every reference to a `convex/arweave.ts` function, with its holder. */
function arweaveReferences() {
  const found: {
    file: string
    holder: string
    kind: string
    target: string
  }[] = []
  for (const [path, source] of Object.entries(convexSources)) {
    if (path.includes('/_generated/')) continue
    const file = path.replace('../../convex/', '')
    const holders = [
      ...source.matchAll(/export const (\w+)\s*=\s*(\w+)\s*\(/g),
    ].map((m) => ({ at: m.index, name: m[1]!, kind: m[2]! }))
    // `internal.arweave.x`, `internal.arweave['x']`, the module itself, or
    // a function name string; `arweaveHelpers` is another module.
    const references = [
      ...source.matchAll(
        /\b(?:internal|api)\.arweave(?:\.(\w+)|\[['"](\w+)['"]\]|(?!\w))/g
      ),
      ...source.matchAll(/['"]arweave:(\w+)['"]/g),
    ]
    for (const reference of references) {
      const holder = holders.filter((h) => h.at < reference.index).at(-1)
      found.push({
        file,
        holder: holder?.name ?? '(module)',
        kind: holder?.kind ?? '(module)',
        target: reference[1] ?? reference[2] ?? '(module)',
      })
    }
  }
  return found.sort((a, b) =>
    `${a.file} ${a.holder}`.localeCompare(`${b.file} ${b.holder}`)
  )
}

test('every reference to a convex/arweave.ts function is listed with its holder', () => {
  expect(arweaveReferences()).toEqual([
    // The verification retries itself while the upload is unconfirmed.
    {
      file: 'arweave.ts',
      holder: 'verifyArweaveUpload',
      kind: 'internalAction',
      target: 'verifyArweaveUpload',
    },
    // A recorded upload schedules its verification; it uploads nothing.
    {
      file: 'arweaveHelpers.ts',
      holder: 'recordArweaveUpload',
      kind: 'internalMutation',
      target: 'verifyArweaveUpload',
    },
    // Publishing, only with `permanentCopy: true` (tested below).
    {
      file: 'write.ts',
      holder: 'publish',
      kind: 'mutation',
      target: 'uploadArticleToArweave',
    },
  ])
})

test('the only public function that can schedule the upload is write.publish', () => {
  const publicUploaders = arweaveReferences()
    .filter((r) => r.target !== 'verifyArweaveUpload')
    .filter((r) => PUBLIC_KINDS.has(r.kind) || r.kind === '(module)')
    .map((r) => `${r.file} ${r.holder}`)
  expect(publicUploaders).toEqual(['write.ts publish'])
})

const content = {
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Words.' }] }],
}

async function setup() {
  const t = convexTest(schema, modules)
  const authorId = await t.run((ctx) =>
    ctx.db.insert('users', {
      email: 'guard@example.test',
      username: 'guard-writer',
      name: 'Guard Writer',
      stellarAddress: 'G' + 'A'.repeat(55),
      stellarAddressVerifiedAt: 1,
      stellarAddressVerifiedNetwork: 'Test SDF Network ; September 2015',
      createdAt: 1,
      updatedAt: 1,
    })
  )
  const author = t.withIdentity({ subject: `${authorId}|session` })
  const scheduledArweaveJobs = () =>
    t.run(async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect()).filter(
        (job) => job.name.includes('arweave')
      )
    )
  const statuses = () =>
    t.run(async (ctx) =>
      (await ctx.db.query('articles').collect()).map(
        (a) => a.arweaveStatus ?? null
      )
    )
  return { t, author, scheduledArweaveJobs, statuses }
}

// Storage on, as a deployment that stores articles permanently.
beforeEach(() => {
  uploads.length = 0
  vi.useFakeTimers()
  vi.stubEnv('ARWEAVE_ENABLED', 'true')
  vi.stubEnv('ARWEAVE_WALLET_KEY', '{"kty":"placeholder"}')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

test.each([
  ['write.publish without permanentCopy', {}],
  ['write.publish with permanentCopy false', { permanentCopy: false }],
])('with storage on, %s schedules no upload', async (_, options) => {
  const { author, scheduledArweaveJobs, statuses } = await setup()
  const { id } = await author.mutation(api.write.saveDraft, {
    title: 'Guarded words',
    content,
  })
  await publishDraft(author, id, options)

  expect(await scheduledArweaveJobs()).toEqual([])
  expect(await statuses()).toEqual([null])
  expect(uploads).toEqual([])
})

test('with storage on, a failed copy is not retried without permanentCopy', async () => {
  const { t, author, scheduledArweaveJobs, statuses } = await setup()
  const { id } = await author.mutation(api.write.saveDraft, {
    title: 'Guarded words',
    content,
  })
  await t.run((ctx) => ctx.db.patch(id, { arweaveStatus: 'failed' }))
  await publishDraft(author, id)

  expect(await scheduledArweaveJobs()).toEqual([])
  expect(await statuses()).toEqual(['failed'])
})

test('with storage on, articles.createArticle published schedules no upload', async () => {
  const { author, scheduledArweaveJobs, statuses } = await setup()
  await author.mutation(api.articles.createArticle, {
    title: 'Guarded words',
    content,
    published: true,
  })

  expect(await scheduledArweaveJobs()).toEqual([])
  expect(await statuses()).toEqual([null])
})

test('with storage on, write.publish with permanentCopy true schedules one upload', async () => {
  const { author, scheduledArweaveJobs, statuses } = await setup()
  const { id } = await author.mutation(api.write.saveDraft, {
    title: 'Guarded words',
    content,
  })
  await publishDraft(author, id, { permanentCopy: true })

  const jobs = await scheduledArweaveJobs()
  expect(jobs).toHaveLength(1)
  expect(jobs[0]?.name).toContain('uploadArticleToArweave')
  expect(jobs[0]?.args).toEqual([{ articleId: id }])
  expect(await statuses()).toEqual(['pending'])
  // The scheduled upload never ran.
  expect(uploads).toEqual([])
})
