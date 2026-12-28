/// <reference types="vite/client" />
import { testReader } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import {
  ARTICLE_SCHEMA,
  articleContentHashHex,
  bytesToHex,
  canonicalArticleBytes,
  sha256,
} from '../../convex/lib/chain/ids'
import type { ArticleUpload } from '../../lib/arweave/articleUpload'
import vectorsFile from '../../contracts/shared/test-vectors.json'
import { publishDraft } from './publishDraft'

// No network: the Turbo upload is replaced by a recorder.
const uploads = vi.hoisted(() => [] as ArticleUpload[])
/** What the service does with the next attempts; after them each one lands. */
const answers = vi.hoisted(() => [] as (() => Promise<'lands' | 'fails'>)[])
vi.mock('../../lib/arweave/client', () => ({
  parseWalletKey: () => ({}),
  uploadArticle: async (upload: ArticleUpload) => {
    uploads.push(upload)
    if ((await answers.shift()?.()) === 'fails')
      return { success: false, error: 'Service busy' }
    return {
      success: true,
      txId: 'bNbA3TEQVL60xlgCcqdz4ZPHFZ711cZ3hmkpGttDt_U',
      url: 'https://arweave.net/bNbA3TEQVL60xlgCcqdz4ZPHFZ711cZ3hmkpGttDt_U',
      contentHash: upload.contentHash,
    }
  },
  getTransactionStatus: async () => ({ confirmed: false, confirmations: 0 }),
}))

const modules = import.meta.glob('../../convex/**/*.ts')

function exampleArticle(lineEnding: '\n' | '\r\n') {
  return {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Ünïcödé ', marks: [{ type: 'bold' }] },
          { type: 'text', text: `and plain text, kept${lineEnding}as typed.` },
        ],
      },
    ],
  }
}

const draftContent = exampleArticle('\r\n')
// A newly published article stores the line endings readers see. The shared
// canonical byte vectors above that layer still distinguish LF from CRLF.
const content = exampleArticle('\n')

async function setup() {
  const t = convexTest(schema, modules)
  const authorId = await t.run((ctx) =>
    ctx.db.insert('users', {
      email: 'anchor@example.test',
      username: 'anchor-writer',
      name: 'Anchor Writer',
      stellarAddress: 'G' + 'A'.repeat(55),
      // The writer proved control of this address on testnet.
      stellarAddressVerifiedAt: 1,
      stellarAddressVerifiedNetwork: 'Test SDF Network ; September 2015',
      createdAt: 1,
      updatedAt: 1,
    })
  )
  const author = testReader(t, authorId)
  const id = await author.mutation(api.articles.saveDraft, {
    title: 'Anchored words',
    content: draftContent,
  })
  await t.run((ctx) =>
    ctx.db.patch(id, { excerpt: 'A short piece about anchored words.' })
  )
  return { t, author, authorId, id }
}

const expectedHash = (
  id: Id<'articles'>,
  authorId: Id<'users'>,
  contentVersion = 1
) =>
  articleContentHashHex({
    articleId: id,
    authorId,
    title: 'Anchored words',
    content,
    contentVersion,
  })

// Fake timers keep scheduled functions from starting on their own, so a test
// decides when the scheduled upload runs and it never runs twice at once.
beforeEach(() => {
  uploads.length = 0
  answers.length = 0
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

// This suite runs in the edge runtime that Convex tests use; the shared
// vectors must give the same bytes and digests here as in Node.
test.each(vectorsFile.canonical_articles.cases)(
  'shared vector $name matches in the Convex test runtime',
  async (vector) => {
    const bytes = canonicalArticleBytes(vector.input)
    expect(new TextDecoder().decode(bytes)).toBe(vector.canonical)
    expect(bytes.length).toBe(vector.byte_length)
    expect(bytesToHex(await sha256(bytes))).toBe(vector.sha256)
  }
)

test('publish records content_hash over the canonical article bytes', async () => {
  const { t, author, authorId, id } = await setup()
  // Arweave disabled: Convex still computes the same bytes for registration.
  const result = await publishDraft(author, id)

  const hash = await expectedHash(id, authorId)
  expect(result).toMatchObject({ contentHash: hash, contentVersion: 1 })
  const row = await t.run((ctx) => ctx.db.get(id))
  expect(row).toMatchObject({
    content,
    contentHash: hash,
    contentVersion: 1,
    contentHashSchema: ARTICLE_SCHEMA,
  })
  // Recomputing from the stored row, twice, gives the stored hash.
  const fromRow = {
    articleId: row!._id,
    authorId: row!.authorId,
    title: row!.title,
    content: row!.content,
    contentVersion: row!.contentVersion!,
  }
  expect(await articleContentHashHex(fromRow)).toBe(hash)
  expect(await articleContentHashHex(fromRow)).toBe(hash)
})

test('the Arweave body is the canonical bytes and hashes to contentHash', async () => {
  vi.stubEnv('ARWEAVE_ENABLED', 'true')
  vi.stubEnv('ARWEAVE_WALLET_KEY', '{"kty":"RSA"}')
  const { t, author, authorId, id } = await setup()
  await publishDraft(author, id, { permanentCopy: true })
  // Run the upload that publish scheduled, once. The verification it
  // schedules later is not run.
  vi.runOnlyPendingTimers()
  await t.finishInProgressScheduledFunctions()

  expect(uploads).toHaveLength(1)
  const [upload] = uploads
  const hash = await expectedHash(id, authorId)
  expect(bytesToHex(await sha256(upload!.body))).toBe(hash)
  expect(upload!.body).toEqual(
    canonicalArticleBytes({
      articleId: id,
      authorId,
      title: 'Anchored words',
      content,
      contentVersion: 1,
    })
  )
  // The upload time is a tag, not part of the body.
  const body = new TextDecoder().decode(upload!.body)
  expect(body).not.toMatch(/timestamp|publishedAt|anchor-writer/i)
  expect(upload!.tags).toContainEqual({ name: 'Content-Hash', value: hash })
  expect(upload!.tags.map((tag) => tag.name)).toContain('Timestamp')

  const row = await t.run((ctx) => ctx.db.get(id))
  expect(row).toMatchObject({
    arweaveStatus: 'uploaded',
    arweaveTxId: 'bNbA3TEQVL60xlgCcqdz4ZPHFZ711cZ3hmkpGttDt_U',
    contentHash: hash,
    contentVersion: 1,
  })
})

test('a credit written after publishing stops the scheduled upload', async () => {
  vi.stubEnv('ARWEAVE_ENABLED', 'true')
  vi.stubEnv('ARWEAVE_WALLET_KEY', '{"kty":"RSA"}')
  const { t, author, id } = await setup()
  await publishDraft(author, id, { permanentCopy: true })
  await t.run((ctx) =>
    ctx.db.insert('articleCredits', { kind: 'sample', articleId: id })
  )
  vi.runOnlyPendingTimers()
  await t.finishInProgressScheduledFunctions()

  expect(uploads).toHaveLength(0)
  const row = await t.run((ctx) => ctx.db.get(id))
  expect(row?.published).toBe(true)
  expect(row?.arweaveStatus).toBe('failed')
  expect(row?.arweaveTxId).toBeUndefined()
})

describe('a credit written while the copy is on its way', () => {
  /** Published with a copy asked for; its first attempt has begun. */
  const sending = async (first: () => Promise<'lands' | 'fails'>) => {
    vi.stubEnv('ARWEAVE_ENABLED', 'true')
    vi.stubEnv('ARWEAVE_WALLET_KEY', '{"kty":"RSA"}')
    answers.push(first)
    const { t, author, id } = await setup()
    await publishDraft(author, id, { permanentCopy: true })
    vi.runOnlyPendingTimers()
    await vi.waitFor(() => expect(uploads).toHaveLength(1))
    const row = () => t.run((ctx) => ctx.db.get(id))
    return {
      t,
      row,
      credit: () =>
        t.run((ctx) =>
          ctx.db.insert('articleCredits', { kind: 'sample', articleId: id })
        ),
      /** Lets the pauses between attempts pass until the upload has ended. */
      ended: () =>
        vi.waitFor(
          async () => expect((await row())?.arweaveStatus).not.toBe('pending'),
          { interval: 500, timeout: 20_000 }
        ),
      checksToCome: () =>
        t.run(async (ctx) =>
          (await ctx.db.system.query('_scheduled_functions').collect()).filter(
            ({ name }) => name.includes('verifyArweaveUpload')
          )
        ),
    }
  }

  test('between two attempts: there is no second one', async () => {
    const { row, credit, ended } = await sending(async () => 'fails')
    await credit()
    await ended()

    expect(uploads).toHaveLength(1)
    expect(await row()).toMatchObject({
      published: true,
      arweaveStatus: 'failed',
    })
    expect((await row())?.arweaveTxId).toBeUndefined()
  })

  test('no credit: the second attempt is made, and lands', async () => {
    const { row, ended, checksToCome } = await sending(async () => 'fails')
    await ended()

    expect(uploads).toHaveLength(2)
    expect((await row())?.arweaveStatus).toBe('uploaded')
    expect(await checksToCome()).toHaveLength(1)
  })

  test('during an attempt that lands: its id is kept, and no reader sees it', async () => {
    let land = () => {}
    const landed = new Promise<void>((resolve) => (land = resolve))
    const { t, row, credit, ended, checksToCome } = await sending(async () => {
      await landed
      return 'lands'
    })
    await credit()
    land()
    await ended()

    expect(uploads).toHaveLength(1)
    const stored = await row()
    expect(stored).toMatchObject({
      arweaveStatus: 'uploaded',
      arweaveTxId: 'bNbA3TEQVL60xlgCcqdz4ZPHFZ711cZ3hmkpGttDt_U',
    })
    // A checked copy is public, so this one is never marked as checked.
    expect(await checksToCome()).toEqual([])
    const read = await t.query(api.articles.getArticleBySlug, {
      username: 'anchor-writer',
      slug: stored!.slug,
    })
    expect(read).toMatchObject({ credit: { kind: 'sample' } })
    expect(read?.arweaveTxId).toBeUndefined()
    expect(read?.arweaveUrl).toBeUndefined()
  })
})

test('an article published before keeps its stored hash and is not re-uploaded', async () => {
  vi.stubEnv('ARWEAVE_ENABLED', 'true')
  vi.stubEnv('ARWEAVE_WALLET_KEY', '{"kty":"RSA"}')
  const { t, id } = await setup()
  const legacyHash = 'ab'.repeat(32)
  // A row from before canonical bytes: legacy hash, no schema label.
  await t.run((ctx) =>
    ctx.db.patch(id, {
      published: true,
      publishedAt: 1,
      contentHash: legacyHash,
      contentVersion: 1,
      arweaveStatus: 'pending',
    })
  )
  // A retry scheduled before the change was deployed.
  await t.action(internal.arweave.uploadArticleToArweave, { articleId: id })

  expect(uploads).toHaveLength(0)
  const row = await t.run((ctx) => ctx.db.get(id))
  expect(row?.contentHash).toBe(legacyHash)
  expect(row?.content).toEqual(draftContent)
  expect(row?.contentHashSchema).toBeUndefined()
  expect(row?.arweaveStatus).toBe('failed')
})

test('republishing changed content moves to the next content version', async () => {
  const { t, author, authorId, id } = await setup()
  await publishDraft(author, id)

  // Same bytes after a return to draft: same version and hash.
  await t.run((ctx) => ctx.db.patch(id, { published: false }))
  await publishDraft(author, id)
  let row = await t.run((ctx) => ctx.db.get(id))
  expect(row).toMatchObject({
    contentVersion: 1,
    contentHash: await expectedHash(id, authorId),
  })

  // Changed title: version 2, hashed at version 2.
  await t.run((ctx) =>
    ctx.db.patch(id, { published: false, title: 'Anchored words, again' })
  )
  await publishDraft(author, id)
  row = await t.run((ctx) => ctx.db.get(id))
  expect(row?.contentVersion).toBe(2)
  expect(row?.contentHash).toBe(
    await articleContentHashHex({
      articleId: id,
      authorId,
      title: 'Anchored words, again',
      content,
      contentVersion: 2,
    })
  )
})
