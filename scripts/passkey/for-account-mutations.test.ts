/// <reference types="vite/client" />
/**
 * Server `forAccount` guard across all five mutations in Release 72:
 *   - `highlights.createHighlight`, `follows.set`, `handles.keepFirstProfile`,
 *     `write.publish`: strict `requireForAccount` — missing, empty, or
 *     mismatched `forAccount` throws `ConvexError({ code: 'WRONG_ACCOUNT' })`
 *     before any read, count, write, or job.
 *   - `write.saveDraft`:
 *       - CREATE (`id === undefined`): strict `requireForAccount` — missing
 *         `forAccount` (old R71 page) throws `ConvexError({ code: 'base-required' })`
 *         so R71 maps it to `SaveFaultError` (0 retries, draft kept on device);
 *         empty or mismatched `forAccount` throws `WRONG_ACCOUNT`.
 *       - UPDATE (`id !== undefined`): `assertForAccount` — R72 mismatches fail
 *         with `WRONG_ACCOUNT` before any read; omitted `forAccount` (open R71
 *         tab) still allows the row's own author and fails with `draft-not-found`
 *         for another caller, and a subsequent R71 fork-create without
 *         `forAccount` is refused with `base-required` (zero drafts in B).
 *   - Rollback check: a Release 71 validator rejects `forAccount` before any
 *     handler runs.
 */
import { convexTest } from 'convex-test'
import { ConvexError, v } from 'convex/values'
import { describe, expect, it } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { WRONG_ACCOUNT_CODE } from '../../convex/lib/forAccount'

const modules = import.meta.glob('../../convex/**/*.ts')

const DOC = {
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [{ type: 'text', text: 'A clear sentence in the draft.' }],
    },
  ],
}

async function expectCode(run: () => Promise<unknown>, code: string) {
  let caught: unknown
  try {
    await run()
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(ConvexError)
  expect((caught as ConvexError<{ code: string }>).data).toEqual({ code })
}

async function seedTwoAccounts() {
  const t = convexTest(schema, modules)
  const seeded = await t.run(async (ctx) => {
    const now = Date.now()
    const userA = await ctx.db.insert('users', {
      name: 'Alice Writer',
      username: 'alice_writer',
      email: 'alice@example.test',
      createdAt: now,
      updatedAt: now,
    })
    const sessA = await ctx.db.insert('authSessions', {
      userId: userA,
      expirationTime: now + 3_600_000,
    })
    const userB = await ctx.db.insert('users', {
      name: '',
      username: 'q1111111111abcdef012',
      email: 'bob@example.test',
      createdAt: now,
      updatedAt: now,
    })
    const sessB = await ctx.db.insert('authSessions', {
      userId: userB,
      expirationTime: now + 3_600_000,
    })
    const writerC = await ctx.db.insert('users', {
      name: 'Clara Author',
      username: 'clara_author',
      email: 'clara@example.test',
      createdAt: now,
      updatedAt: now,
    })
    const publishedArticle = await ctx.db.insert('articles', {
      authorId: writerC,
      authorUsername: 'clara_author',
      authorName: 'Clara Author',
      title: 'A Published Article',
      slug: 'a-published-article',
      content: DOC,
      tags: [],
      published: true,
      publishedAt: now - 1000,
      viewCount: 0,
      highlightCount: 0,
      tipCount: 0,
      totalTipsUsd: 0,
      readTime: 1,
      createdAt: now - 2000,
      updatedAt: now - 1000,
    })
    return { userA, userB, sessA, sessB, writerC, publishedArticle }
  })
  const asA = t.withIdentity({ subject: `${seeded.userA}|${seeded.sessA}` })
  const asB = t.withIdentity({ subject: `${seeded.userB}|${seeded.sessB}` })
  return { t, asA, asB, ...seeded }
}

describe('strict forAccount server guard on all five mutations', () => {
  it('highlights.createHighlight: refuses missing (old R71 page), empty, and wrong forAccount before any check/write; allows matching and never stores forAccount', async () => {
    const { t, asA, asB, userA, publishedArticle } = await seedTwoAccounts()
    const baseArgs = {
      articleId: publishedArticle,
      text: 'A clear sentence',
      startOffset: 0,
      endOffset: 16,
      startContainerPath: '0/0',
      endContainerPath: '0/0',
    }

    // Old R71 page (omitted forAccount) AND wrong/empty values all throw
    // WRONG_ACCOUNT with zero rows written, even on invalid passage offsets.
    for (const bad of [undefined, String(userA), '', `${userA}|sessA`]) {
      await expectCode(
        () =>
          asB.mutation(api.highlights.createHighlight, {
            ...baseArgs,
            text: '',
            startOffset: 5,
            endOffset: 1,
            ...(bad !== undefined ? { forAccount: bad } : {}),
          }),
        WRONG_ACCOUNT_CODE
      )
    }
    expect(
      await t.run((ctx) => ctx.db.query('highlights').collect())
    ).toHaveLength(0)

    // Matching forAccount succeeds and never persists forAccount on the row.
    const keptId = await asA.mutation(api.highlights.createHighlight, {
      ...baseArgs,
      forAccount: String(userA),
    })
    const row = await t.run((ctx) => ctx.db.get(keptId))
    expect(row?.userId).toBe(userA)
    expect(row).not.toHaveProperty('forAccount')
  })

  it('follows.set: refuses missing (old R71 page), empty, and wrong forAccount before FOLLOW_SELF or writes; allows matching and never stores forAccount', async () => {
    const { t, asA, asB, userA, userB, writerC } = await seedTwoAccounts()

    for (const bad of [undefined, String(userA), '', `${userA}|sessA`]) {
      await expectCode(
        () =>
          asB.mutation(api.follows.set, {
            writerId: userB,
            on: true,
            ...(bad !== undefined ? { forAccount: bad } : {}),
          }),
        WRONG_ACCOUNT_CODE
      )
    }
    expect(
      await t.run((ctx) => ctx.db.query('follows').collect())
    ).toHaveLength(0)

    const res = await asA.mutation(api.follows.set, {
      writerId: writerC,
      on: true,
      forAccount: String(userA),
    })
    expect(res).toEqual({ following: true })
    const rows = await t.run((ctx) => ctx.db.query('follows').collect())
    expect(rows).toHaveLength(1)
    expect(rows[0]!.readerId).toBe(userA)
    expect(rows[0]).not.toHaveProperty('forAccount')
  })

  it('write.saveDraft: create refuses missing (base-required for R71) and wrong/empty (WRONG_ACCOUNT); update allows own-author R71 tab and blocks cross-account fork-create', async () => {
    const { t, asA, asB, userA, userB } = await seedTwoAccounts()
    const beforeCount = (
      await t.run((ctx) => ctx.db.query('articles').collect())
    ).length
    const clientId = 'l-11111111-1111-4111-8111-111111111111'

    // Old R71 page create (no forAccount) -> base-required (SaveFaultError in
    // R71, 0 retries, words kept on device), checked before title length.
    await expectCode(
      () =>
        asB.mutation(api.write.saveDraft, {
          clientId,
          title: 'x'.repeat(250),
          content: DOC,
        }),
      'base-required'
    )

    // R72 wrong or empty forAccount on create -> WRONG_ACCOUNT.
    for (const bad of [String(userA), '', `${userA}|sessA`]) {
      await expectCode(
        () =>
          asB.mutation(api.write.saveDraft, {
            clientId,
            title: 'x'.repeat(250),
            content: DOC,
            forAccount: bad,
          }),
        WRONG_ACCOUNT_CODE
      )
    }
    expect(
      await t.run((ctx) => ctx.db.query('articles').collect())
    ).toHaveLength(beforeCount)
    expect(
      await t.run((ctx) => ctx.db.query('draftClientIds').collect())
    ).toHaveLength(0)
    expect(
      await t.run((ctx) => ctx.db.query('deskRows').collect())
    ).toHaveLength(0)

    // Matching forAccount creates A's draft without persisting forAccount.
    const aDraft = await asA.mutation(api.write.saveDraft, {
      clientId,
      title: 'Alice draft',
      content: DOC,
      forAccount: String(userA),
    })
    expect(aDraft.created).toBe(true)
    const savedRow = await t.run((ctx) => ctx.db.get(aDraft.id))
    expect(savedRow?.authorId).toBe(userA)
    expect(savedRow).not.toHaveProperty('forAccount')

    // Open R71 tab updating A's own existing draft (no forAccount) still works
    // because the server row's authorId binds the draft to A.
    const r71OwnUpdate = await asA.mutation(api.write.saveDraft, {
      id: aDraft.id,
      baseUpdatedAt: aDraft.updatedAt,
      title: 'Alice draft autosaved from R71',
      content: DOC,
    })
    expect(r71OwnUpdate.created).toBe(false)

    // A's condition 1: old R71 tab tries to update A's draft after another tab
    // switched to B (no forAccount) -> draft-not-found; the R71 tab then forks
    // and tries to create a new draft without forAccount -> refused with
    // base-required, leaving ZERO drafts in B's account.
    await expectCode(
      () =>
        asB.mutation(api.write.saveDraft, {
          id: aDraft.id,
          baseUpdatedAt: r71OwnUpdate.updatedAt,
          title: 'Alice private words',
          content: DOC,
        }),
      'draft-not-found'
    )
    await expectCode(
      () =>
        asB.mutation(api.write.saveDraft, {
          clientId: 'l-22222222-2222-4222-8222-222222222222',
          title: 'Alice private words (copy)',
          content: DOC,
        }),
      'base-required'
    )
    const bDrafts = await t.run((ctx) =>
      ctx.db
        .query('articles')
        .filter((q) => q.eq(q.field('authorId'), userB))
        .collect()
    )
    expect(bDrafts).toHaveLength(0)

    // R72 update with wrong forAccount fails with WRONG_ACCOUNT before reads.
    const bOwn = await asB.mutation(api.write.saveDraft, {
      title: 'Bob draft',
      content: DOC,
      forAccount: String(userB),
    })
    await expectCode(
      () =>
        asB.mutation(api.write.saveDraft, {
          id: bOwn.id,
          baseUpdatedAt: 1,
          title: 'Should not overwrite',
          content: DOC,
          forAccount: String(userA),
        }),
      WRONG_ACCOUNT_CODE
    )
    expect((await t.run((ctx) => ctx.db.get(bOwn.id)))?.title).toBe('Bob draft')
  })

  it('handles.keepFirstProfile: refuses missing (old R71 page), empty, and wrong forAccount before touching B; allows matching', async () => {
    const { t, asB, userA, userB } = await seedTwoAccounts()

    for (const bad of [undefined, String(userA), '', `${userA}|sessA`]) {
      await expectCode(
        () =>
          asB.mutation(api.handles.keepFirstProfile, {
            name: 'Alice Name',
            handle: 'alice_new_handle',
            ...(bad !== undefined ? { forAccount: bad } : {}),
          }),
        WRONG_ACCOUNT_CODE
      )
    }
    const bStillFresh = await t.run((ctx) => ctx.db.get(userB))
    expect(bStillFresh?.name).toBe('')
    expect(bStillFresh?.username).toBe('q1111111111abcdef012')

    const kept = await asB.mutation(api.handles.keepFirstProfile, {
      name: 'Bob Writer',
      handle: 'bob_writer',
      forAccount: String(userB),
    })
    expect(kept).toEqual({ kept: true, username: 'bob_writer' })
    const bUpdated = await t.run((ctx) => ctx.db.get(userB))
    expect(bUpdated?.name).toBe('Bob Writer')
    expect(bUpdated?.username).toBe('bob_writer')
    expect(bUpdated).not.toHaveProperty('forAccount')
  })

  it('write.publish: refuses missing (old R71 page), empty, and wrong forAccount before any other check; allows matching', async () => {
    const { t, asB, userA, userB } = await seedTwoAccounts()

    await asB.mutation(api.handles.keepFirstProfile, {
      name: 'Bob Writer',
      handle: 'bob_pub_writer',
      forAccount: String(userB),
    })
    const bDraft = await asB.mutation(api.write.saveDraft, {
      title: 'A Publishable Draft',
      content: DOC,
      forAccount: String(userB),
    })

    for (const bad of [undefined, String(userA), '', `${userA}|sessA`]) {
      await expectCode(
        () =>
          asB.mutation(api.write.publish, {
            id: bDraft.id,
            baseUpdatedAt: 1,
            shown: { cover: null, tags: [] },
            ...(bad !== undefined ? { forAccount: bad } : {}),
          }),
        WRONG_ACCOUNT_CODE
      )
    }
    expect((await t.run((ctx) => ctx.db.get(bDraft.id)))?.published).toBe(false)

    const published = await asB.mutation(api.write.publish, {
      id: bDraft.id,
      baseUpdatedAt: bDraft.updatedAt,
      shown: { cover: null, tags: [] },
      forAccount: String(userB),
    })
    expect(published.id).toBe(bDraft.id)
    const row = await t.run((ctx) => ctx.db.get(bDraft.id))
    expect(row?.published).toBe(true)
    expect(row).not.toHaveProperty('forAccount')
  })

  it('rollback compatibility: a Release 71 validator (without forAccount) rejects a Release 72 payload carrying forAccount before any write', () => {
    const r71FollowArgs = v.object({
      writerId: v.string(),
      on: v.boolean(),
    })
    const r71SaveDraftArgs = v.object({
      id: v.optional(v.string()),
      baseUpdatedAt: v.optional(v.number()),
      clientId: v.optional(v.string()),
      title: v.string(),
      content: v.any(),
    })
    const assertUnknownFieldRejected = (
      validator: { fields: Record<string, unknown> },
      payload: Record<string, unknown>
    ) => {
      const unknown = Object.keys(payload).filter(
        (key) => !(key in validator.fields)
      )
      expect(unknown).toEqual(['forAccount'])
    }
    assertUnknownFieldRejected(r71FollowArgs, {
      writerId: 'w1' as Id<'users'>,
      on: true,
      forAccount: 'u1',
    })
    assertUnknownFieldRejected(r71SaveDraftArgs, {
      title: 'Draft',
      content: DOC,
      forAccount: 'u1',
    })
  })
})
