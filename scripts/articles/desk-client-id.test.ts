/// <reference types="vite/client" />
/**
 * The desk's drafts carry the id the making device gave each draft
 * (`write.deskDrafts`' `clientId`), so the desk joins the account's row to
 * that device's own copy from the first moment. Only the caller's own id
 * comes back, and it is written in the same mutation as the desk row.
 */
import { testReader } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'

vi.mock('../../lib/arweave/client', () => ({
  parseWalletKey: () => ({}),
  uploadArticle: async () => {
    throw new Error('the uploader must not run in these tests')
  },
  getTransactionStatus: async () => ({ confirmed: false, confirmations: 0 }),
}))

const modules = import.meta.glob('../../convex/**/*.ts')
const doc = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
})
const CLIENT = 'l-0b8a2c4e-5f61-4a7b-9c3d-2e1f0a9b8c7d'
const OTHER_CLIENT = 'l-1c9b3d5f-6a72-4b8c-8d4e-3f2a1b0c9d8e'
const PAGE = { paginationOpts: { numItems: 20, cursor: null } }

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

async function setup() {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const user = (username: string) =>
      ctx.db.insert('users', {
        email: `${username}@example.test`,
        username,
        name: username,
        createdAt: 1,
        updatedAt: 1,
      })
    return { writer: await user('ines'), other: await user('omar') }
  })
  return {
    t,
    ids,
    writer: testReader(t, ids.writer),
    other: testReader(t, ids.other),
  }
}

test("a draft made with a device's id lists it, from the mutation that made it", async () => {
  const { ids, writer } = await setup()
  const made = await writer.mutation(api.write.saveDraft, {
    title: 'Morning crossing',
    content: doc('The ferry leaves at seven.'),
    clientId: CLIENT,
    forAccount: ids.writer,
  })
  // The first read after the mutation: the row and its id together.
  const page = await writer.query(api.write.deskDrafts, PAGE)
  expect(page.page).toEqual([
    expect.objectContaining({ _id: made.id, clientId: CLIENT }),
  ])
})

test('a draft made with no device id lists none', async () => {
  const { ids, writer } = await setup()
  await writer.mutation(api.write.saveDraft, {
    title: 'Morning crossing',
    content: doc('The ferry leaves at seven.'),
    forAccount: ids.writer,
  })
  const page = await writer.query(api.write.deskDrafts, PAGE)
  expect(page.page).toHaveLength(1)
  expect(page.page[0]).not.toHaveProperty('clientId')
})

test("no other writer's device id ever comes back", async () => {
  const { t, ids, writer, other } = await setup()
  const mine = await writer.mutation(api.write.saveDraft, {
    title: 'Mine',
    content: doc('My words.'),
    forAccount: ids.writer,
  })
  await other.mutation(api.write.saveDraft, {
    title: 'Theirs',
    content: doc('Their words.'),
    clientId: OTHER_CLIENT,
    forAccount: ids.other,
  })
  // A device id another writer holds for this writer's article.
  await t.run((ctx) =>
    ctx.db.insert('draftClientIds', {
      authorId: ids.other,
      clientId: OTHER_CLIENT,
      articleId: mine.id as Id<'articles'>,
      createdAt: 1,
    })
  )
  const page = await writer.query(api.write.deskDrafts, PAGE)
  expect(page.page.map((row) => row._id)).toEqual([mine.id])
  expect(page.page[0]).not.toHaveProperty('clientId')
  expect(JSON.stringify(page)).not.toContain(OTHER_CLIENT)
})

test('signed out: an empty page, with no ids', async () => {
  const { t, ids, writer } = await setup()
  await writer.mutation(api.write.saveDraft, {
    title: 'Morning crossing',
    content: doc('The ferry leaves at seven.'),
    clientId: CLIENT,
    forAccount: ids.writer,
  })
  const page = await t.query(api.write.deskDrafts, PAGE)
  expect(page.page).toEqual([])
})
