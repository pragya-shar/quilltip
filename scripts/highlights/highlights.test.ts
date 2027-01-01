/// <reference types="vite/client" />
import { getFunctionName } from 'convex/server'
import { testReader } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { expect, test } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import { tablesRead } from '../chain/fixtures/tablesRead'

const modules = import.meta.glob('../../convex/**/*.ts')

async function setup() {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const now = Date.now()
    const owner = await ctx.db.insert('users', {
      email: 'reader@example.test',
      username: 'reader',
      createdAt: now,
      updatedAt: now,
    })
    const other = await ctx.db.insert('users', {
      email: 'other@example.test',
      username: 'other',
      createdAt: now,
      updatedAt: now,
    })
    const article = await ctx.db.insert('articles', {
      slug: 'exact-passage',
      title: 'Words',
      content: {},
      published: true,
      authorId: other,
      authorUsername: 'other',
      createdAt: now,
      updatedAt: now,
    })
    return { owner, other, article }
  })
  const wrap = (userId: typeof ids.owner) => {
    const client = testReader(t, userId)
    const mutate = client.mutation as (
      fn: unknown,
      args: unknown
    ) => Promise<unknown>
    return {
      ...client,
      mutation: ((fn: unknown, args: Record<string, unknown>) =>
        mutate(
          fn,
          getFunctionName(fn as never) === 'highlights:createHighlight'
            ? { forAccount: userId, ...args }
            : args
        )) as typeof client.mutation,
    }
  }
  const owner = wrap(ids.owner)
  const other = wrap(ids.other)
  const selection = {
    articleId: ids.article,
    text: 'The words we keep',
    startOffset: 0,
    endOffset: 17,
    startContainerPath: 'text.1',
    endContainerPath: 'text.18',
  }
  return { t, ids, owner, other, selection }
}

test('removing a tipped personal save preserves its ID, metadata and financial records; undo is idempotent', async () => {
  const { t, owner, other, ids, selection } = await setup()
  const id = await owner.mutation(api.highlights.createHighlight, {
    ...selection,
    note: 'A private thought',
    color: '#10B981',
    isPublic: false,
  })
  const before = await t.run((ctx) => ctx.db.get(id))
  const tipId = await t.run((ctx) =>
    ctx.db.insert('highlightTips', {
      highlightId: before!.highlightId,
      articleId: ids.article,
      tipperId: ids.owner,
      authorId: ids.other,
      highlightText: selection.text,
      articleTitle: 'Words',
      articleSlug: 'exact-passage',
      amountUsd: 1,
      amountCents: 100,
      stellarTxId: 'fixture-confirmed-receipt',
      stellarNetwork: 'TESTNET',
      stellarMemo: before!.highlightId,
      startOffset: 0,
      endOffset: 17,
      status: 'CONFIRMED',
      createdAt: 1,
      processedAt: 1,
      updatedAt: 1,
    })
  )
  const receipt = await t.run((ctx) => ctx.db.get(tipId))
  await expect(
    other.mutation(api.highlights.deleteHighlight, { id })
  ).rejects.toThrow('Not authorized')
  const kept = () =>
    owner.query(api.highlights.getMyKeptLines, { articleId: ids.article })
  expect(await kept()).toHaveLength(1)
  await owner.mutation(api.highlights.deleteHighlight, { id })
  await owner.mutation(api.highlights.deleteHighlight, { id })
  expect(await kept()).toEqual([])
  expect(await t.run((ctx) => ctx.db.get(tipId))).toEqual(receipt)
  await owner.mutation(api.highlights.restoreHighlight, { id })
  await owner.mutation(api.highlights.restoreHighlight, { id })
  expect((await kept()).map((line) => line._id)).toEqual([id])
  expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({
    note: 'A private thought',
    color: '#10B981',
    isPublic: false,
  })
  expect(await t.run((ctx) => ctx.db.get(ids.owner))).toMatchObject({
    highlightCount: 1,
  })
})

test.each(['note', 'visibility', 'restore', 'repeat selection'] as const)(
  'rewriting a legacy highlight through %s bounds its stored presentation',
  async (change) => {
    const { t, owner, ids, selection } = await setup()
    const id = await owner.mutation(api.highlights.createHighlight, {
      ...selection,
      isPublic: true,
    })
    const userName = 'n'.repeat(49) + '🪶'
    const userAvatar = 'https://images.example.test/'.padEnd(513, 'x')
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.owner, { name: 'Changed profile name' })
      await ctx.db.patch(id, { userName, userAvatar })
    })

    if (change === 'note') {
      await owner.mutation(api.highlights.updateHighlight, {
        id,
        note: 'A note',
      })
    } else if (change === 'visibility') {
      await owner.mutation(api.highlights.updateHighlight, {
        id,
        isPublic: false,
      })
    } else {
      await owner.mutation(api.highlights.deleteHighlight, { id })
      if (change === 'restore')
        await owner.mutation(api.highlights.restoreHighlight, { id })
      else
        expect(
          await owner.mutation(api.highlights.createHighlight, selection)
        ).toBe(id)
    }

    const row = await t.run((ctx) => ctx.db.get(id))
    expect(row).toMatchObject({
      userName: 'n'.repeat(49),
      articleAuthor: 'other',
      isPublic: change !== 'visibility',
    })
    if (change === 'note') expect(row?.note).toBe('A note')
    expect(row?.userAvatar).toBeUndefined()
    expect(row?.removedAt).toBeUndefined()
    expect((await t.run((ctx) => ctx.db.get(ids.owner)))?.name).toBe(
      'Changed profile name'
    )
    expect((await t.run((ctx) => ctx.db.get(ids.owner)))?.highlightCount).toBe(
      1
    )
  }
)

test('public reader counts deduplicate saves, exclude private saves and isolate appreciation by account', async () => {
  const { t, owner, other, selection } = await setup()
  const id = await owner.mutation(api.highlights.createHighlight, {
    ...selection,
    isPublic: true,
  })
  expect(await owner.mutation(api.highlights.createHighlight, selection)).toBe(
    id
  )
  const otherId = await other.mutation(api.highlights.createHighlight, {
    ...selection,
    isPublic: false,
  })
  expect(
    await owner.query(api.highlights.getPassageContext, { id })
  ).toMatchObject({ otherReaderCount: 0, appreciated: false, personalId: id })
  await other.mutation(api.highlights.updateHighlight, {
    id: otherId,
    isPublic: true,
  })
  expect(
    await owner.query(api.highlights.getPassageContext, { id })
  ).toMatchObject({ otherReaderCount: 1 })
  await owner.mutation(api.highlights.setPassageAppreciation, {
    id,
    appreciated: true,
  })
  await owner.mutation(api.highlights.setPassageAppreciation, {
    id,
    appreciated: true,
  })
  expect(
    await owner.query(api.highlights.getPassageContext, { id })
  ).toMatchObject({ appreciated: true })
  expect(
    await other.query(api.highlights.getPassageContext, { id })
  ).toMatchObject({ appreciated: false, personalId: otherId })
  await owner.mutation(api.highlights.setPassageAppreciation, {
    id,
    appreciated: false,
  })
  expect(
    await owner.query(api.highlights.getPassageContext, { id })
  ).toMatchObject({ appreciated: false })
  await expect(
    t.mutation(api.highlights.setPassageAppreciation, { id, appreciated: true })
  ).rejects.toThrow('Not authenticated')
  await owner.mutation(api.highlights.deleteHighlight, { id })
  expect(
    await other.query(api.highlights.getPassageContext, { id: otherId })
  ).toMatchObject({ otherReaderCount: 0, personalId: otherId })
  await expect(
    other.mutation(api.highlights.restoreHighlight, { id })
  ).rejects.toThrow('Not authorized')
  expect(await owner.mutation(api.highlights.createHighlight, selection)).toBe(
    id
  )
})

test('private highlights and unpublished articles cannot be accessed by another reader', async () => {
  const { t, ids, owner, other, selection } = await setup()
  const id = await owner.mutation(api.highlights.createHighlight, {
    ...selection,
    isPublic: false,
  })
  await expect(
    other.query(api.highlights.getPassageContext, { id })
  ).rejects.toThrow('Highlight not found')
  await expect(
    other.mutation(api.highlights.setPassageAppreciation, {
      id,
      appreciated: true,
    })
  ).rejects.toThrow('Highlight not found')
  await t.run((ctx) => ctx.db.patch(ids.article, { published: false }))
  expect(
    await owner.query(api.highlights.getMyKeptLines, { articleId: ids.article })
  ).toEqual([])
  await expect(
    owner.mutation(api.highlights.createHighlight, selection)
  ).rejects.toThrow('Article not found')
})

test('the writer cannot highlight their own unpublished article; highlights kept before stay', async () => {
  const { t, ids, other: writer, selection } = await setup()
  const kept = await writer.mutation(api.highlights.createHighlight, selection)
  await t.run((ctx) => ctx.db.patch(ids.article, { published: false }))
  const before = await t.run(async (ctx) => ({
    rows: await ctx.db.query('highlights').collect(),
    article: await ctx.db.get(ids.article),
    writer: await ctx.db.get(ids.other),
  }))
  for (const attempt of [
    { ...selection, text: 'The words', endOffset: 9 },
    { ...selection, text: 'The words', endOffset: 9, isPublic: false },
    { ...selection, text: 'The words', endOffset: 9, isPublic: true },
    selection,
  ])
    await expect(
      writer.mutation(api.highlights.createHighlight, attempt)
    ).rejects.toThrow('Article not found')
  const after = await t.run(async (ctx) => ({
    rows: await ctx.db.query('highlights').collect(),
    article: await ctx.db.get(ids.article),
    writer: await ctx.db.get(ids.other),
  }))
  expect(after).toEqual(before)
  expect(after.rows.map((row) => row._id)).toEqual([kept])
  // The writer still reads the highlight kept while the article was public.
  expect(
    (
      await writer.query(api.highlights.getMyKeptLines, {
        articleId: ids.article,
      })
    ).map((row) => row._id)
  ).toEqual([kept])
  // Published again, the writer highlights as before.
  await t.run((ctx) => ctx.db.patch(ids.article, { published: true }))
  await writer.mutation(api.highlights.createHighlight, {
    ...selection,
    text: 'The words',
    endOffset: 9,
  })
})

test('long passages sharing the legacy tip-hash prefix keep independent saves and appreciations', async () => {
  const { owner, other, selection } = await setup()
  const a = {
    ...selection,
    text: 'A'.repeat(50) + ' first ending',
    endOffset: 100,
  }
  const b = { ...a, text: 'A'.repeat(50) + ' other ending' }
  const first = await owner.mutation(api.highlights.createHighlight, a)
  const second = await owner.mutation(api.highlights.createHighlight, b)
  expect(second).not.toBe(first)
  await other.mutation(api.highlights.createHighlight, { ...b, isPublic: true })
  await owner.mutation(api.highlights.setPassageAppreciation, {
    id: first,
    appreciated: true,
  })
  expect(
    await owner.query(api.highlights.getPassageContext, { id: first })
  ).toMatchObject({ otherReaderCount: 0, appreciated: true, personalId: first })
  expect(
    await owner.query(api.highlights.getPassageContext, { id: second })
  ).toMatchObject({
    otherReaderCount: 1,
    appreciated: false,
    personalId: second,
  })
})

test('a kept line is private unless the reader asks for a public one', async () => {
  const { t, ids, owner, other, selection } = await setup()
  // No visibility field, as an older page or another caller sends it.
  const absent = await owner.mutation(api.highlights.createHighlight, selection)
  expect((await t.run((ctx) => ctx.db.get(absent)))!.isPublic).toBe(false)
  // Asked for, it is public. Neither stands in the list of another account.
  const asked = await owner.mutation(api.highlights.createHighlight, {
    ...selection,
    text: 'The words',
    endOffset: 9,
    isPublic: true,
  })
  expect((await t.run((ctx) => ctx.db.get(asked)))!.isPublic).toBe(true)
  const linesOf = async (reader: typeof owner) =>
    (
      await reader.query(api.highlights.getMyKeptLines, {
        articleId: ids.article,
      })
    ).map((row) => row._id)
  expect((await linesOf(owner)).sort()).toEqual([absent, asked].sort())
  expect(await linesOf(other)).toEqual([])
})

test('the two lists without a page take the arguments of an open tab, answer an empty list and read nothing', async () => {
  const { t, ids, owner, other, selection } = await setup()
  await owner.mutation(api.highlights.createHighlight, {
    ...selection,
    isPublic: true,
  })
  const { article: articleId } = ids
  for (const caller of [t, other, owner]) {
    const tables = await tablesRead(async () => {
      for (const isPublic of [undefined, true, false])
        expect(
          await caller.query(api.highlights.getArticleHighlights, {
            articleId,
            isPublic,
          })
        ).toEqual([])
      for (const userId of [undefined, ids.owner])
        expect(
          await caller.query(api.highlights.getUserHighlights, { userId })
        ).toEqual([])
    })
    expect(tables).toEqual([])
  }
  // The control: the line is there, and its reader's own read finds it.
  const read = await tablesRead(async () =>
    expect(
      await owner.query(api.highlights.getMyKeptLines, { articleId })
    ).toHaveLength(1)
  )
  expect(read).toContain('highlights')
})
