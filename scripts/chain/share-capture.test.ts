/// <reference types="vite/client" />
/**
 * The return trip of a shared line (`tabs.submitTip`'s `shareCode`,
 * `convex/lib/counts/shareSource.ts`): an accepted balance tip opened from
 * another person's personal link to the article records that link, in the
 * mutation that accepts it, and counts once for the sharer's line. A forged,
 * foreign, signed-out or own code records nothing and never fails the tip;
 * a retry counts nothing more; the sharer reads a count from two tips, from
 * the daily copy, with no amounts, times or names.
 */
import { convexTest } from 'convex-test'
import { describe, expect, it } from 'vitest'
import schema from '../../convex/schema'
import { shareCodeOf } from '../../convex/shares'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import {
  as,
  modules,
  prepare,
  seed,
  sign,
  withTabEnv,
  type Seeded,
  type T,
} from './tab-kit'

withTabEnv()

type World = { t: T; s: Seeded; sharer: Id<'users'> }

async function world(): Promise<World> {
  const t = convexTest(schema, modules)
  const s = await seed(t)
  const sharer = await t.run((ctx) =>
    ctx.db.insert('users', {
      username: 'sharer',
      email: 'sharer@example.test',
      createdAt: 1,
      updatedAt: 1,
    })
  )
  return { t, s, sharer }
}

async function share(
  w: World,
  code: string,
  o: {
    kind?: 'personal' | 'canonical'
    by?: Id<'users'> | null
    articleId?: Id<'articles'>
    passageId?: string | null
  } = {}
) {
  await w.t.run((ctx) =>
    ctx.db.insert('shares', {
      code,
      kind: o.kind ?? 'personal',
      articleId: o.articleId ?? w.s.articleId,
      passageId: o.passageId === undefined ? 'p-shared-line' : o.passageId,
      sentenceStart: 0,
      sentenceEnd: 0,
      quote: 'A shared line.',
      contentVersion: 1,
      ...(o.by === null ? {} : { createdBy: o.by ?? w.sharer }),
      createdAt: 1,
      checkedAt: 1,
    })
  )
}

async function tipFrom(w: World, shareCode?: string, cents = 10) {
  const p = await prepare(w.t, w.s, { cents })
  const accepted = await as(w.t, w.s.readerId).mutation(api.tabs.submitTip, {
    prepareId: p.prepareId,
    receipt: p.receipt,
    signature: sign(p),
    ...(shareCode === undefined ? {} : { shareCode }),
  })
  return { p, accepted }
}

const tables = (w: World) =>
  w.t.run(async (ctx) => ({
    lines: await ctx.db.query('shareLineStats').collect(),
    entries: await ctx.db.query('tipCountEntries').collect(),
    tips: await ctx.db.query('tips').collect(),
  }))

/** Runs today's daily copy to its end, one step at a time. */
async function publish(w: World) {
  await w.t.mutation(internal.counts.startSnapshot, {})
  for (;;) {
    const step = await w.t.mutation(internal.counts.snapshotStep, {})
    if (step.done) return
  }
}

describe('a tip opened from a share link', () => {
  it("records another person's personal link and counts it for their line", async () => {
    const w = await world()
    await share(w, 'abcdefgh')
    // Read as the share page reads a code: trimmed and lowercased.
    const { p } = await tipFrom(w, ' ABCDEFGH ')
    const after = await tables(w)
    expect(
      after.tips.find((r) => r._id === p.prepareId)!.sourceShareId
    ).toBeDefined()
    expect(after.entries[0]).toMatchObject({
      sharerId: w.sharer,
      sharedPassageId: 'p-shared-line',
      live: true,
    })
    expect(after.lines).toEqual([
      expect.objectContaining({
        sharerId: w.sharer,
        articleId: w.s.articleId,
        passageId: 'p-shared-line',
        readers: 1,
      }),
    ])
  })

  // Codes of the share alphabet, so each case passes the shape check and
  // reaches its own guard.
  it.each([
    ['an unknown code', 'nsuchcde', {}],
    [
      'a signed-out (canonical) link',
      'canxnica',
      { kind: 'canonical', by: null },
    ],
    [
      'a canonical link that names a creator',
      'canxnicz',
      { kind: 'canonical' },
    ],
    ['a link to another article', 'thrartzz', { other: true }],
    ["the tipper's own link", 'mynxwnzz', { self: true }],
    ['a cleared link with no line', 'cxearedz', { passageId: null }],
  ] as const)(
    '%s records nothing and the tip is accepted',
    async (_, code, o) => {
      expect(shareCodeOf(code)).toBe(code)
      const w = await world()
      const opts = o as {
        kind?: 'canonical'
        by?: null
        other?: boolean
        self?: boolean
        passageId?: null
      }
      if (code !== 'nsuchcde')
        await share(w, code, {
          ...(opts.kind ? { kind: opts.kind } : {}),
          ...(opts.by === null ? { by: null } : {}),
          ...(opts.other ? { articleId: w.s.otherArticleId } : {}),
          ...(opts.self ? { by: w.s.readerId } : {}),
          ...(opts.passageId === null ? { passageId: null } : {}),
        })
      const { accepted } = await tipFrom(w, code)
      expect(accepted).toMatchObject({ status: 'ACCEPTED' })
      const after = await tables(w)
      expect(after.lines).toEqual([])
      expect(after.entries[0]).not.toHaveProperty('sharerId')
      // A cleared link is still recorded on the tip, but counts no line.
      if (opts.passageId !== null)
        expect(after.tips[0]!.sourceShareId).toBeUndefined()
    }
  )

  it('a malformed or very long code never fails the tip, and is never looked up', async () => {
    const w = await world()
    await share(w, 'abcdefgh')
    for (const code of [
      '',
      '   ',
      'not a code!',
      'x'.repeat(10_000),
      // 63 letters and an emoji: a cut at 64 units would split the emoji.
      'a'.repeat(63) + '\u{1F600}',
      'abcdefg\u{1F600}',
      'abcdefgh0',
      'abcdefg1',
    ]) {
      const { accepted } = await tipFrom(w, code)
      expect(accepted).toMatchObject({ status: 'ACCEPTED' })
    }
    expect((await tables(w)).lines).toEqual([])
  })

  it('a retry of an accepted submit counts nothing more, with any code', async () => {
    const w = await world()
    await share(w, 'abcdefgh')
    await share(w, 'secxndcd', { passageId: 'p-another-line' })
    const { p } = await tipFrom(w, 'abcdefgh')
    for (const code of ['abcdefgh', 'secxndcd', undefined]) {
      const again = await as(w.t, w.s.readerId).mutation(api.tabs.submitTip, {
        prepareId: p.prepareId,
        receipt: p.receipt,
        signature: sign(p),
        ...(code === undefined ? {} : { shareCode: code }),
      })
      expect(again).toMatchObject({ alreadyAccepted: true })
    }
    const after = await tables(w)
    expect(after.lines).toEqual([
      expect.objectContaining({ passageId: 'p-shared-line', readers: 1 }),
    ])
  })

  it('the sharer reads distinct readers from two, from the daily copy only', async () => {
    const w = await world()
    await share(w, 'abcdefgh')
    const sharer = as(w.t, w.sharer)
    // One reader, twice through the link: one reader, nothing said.
    await tipFrom(w, 'abcdefgh')
    await tipFrom(w, 'abcdefgh')
    await publish(w)
    expect(await sharer.query(api.counts.mySharedLines, {})).toEqual([])
    expect((await tables(w)).lines).toEqual([
      expect.objectContaining({ readers: 1 }),
    ])
    // A second reader's counted tip through the same link.
    const friend = await w.t.run((ctx) =>
      ctx.db.insert('users', {
        username: 'friend',
        email: 'friend@example.test',
        createdAt: 1,
        updatedAt: 1,
      })
    )
    const shareId = await w.t.run(
      async (ctx) =>
        (await ctx.db.query('shares').collect()).find(
          (r) => r.code === 'abcdefgh'
        )!._id
    )
    const rowId = await w.t.run((ctx) =>
      ctx.db.insert('tips', {
        articleId: w.s.articleId,
        tipperId: friend,
        authorId: w.s.authorId,
        articleTitle: 'An article',
        articleSlug: 'an-article',
        amountUsd: 0.5,
        amountCents: 50,
        status: 'CONFIRMED',
        verifiedAt: 5,
        contractVersion: 'v2',
        channel: 'direct',
        grossBaseUnits: '5000000',
        sourceShareId: shareId,
        createdAt: 1,
        updatedAt: 1,
      } as never)
    )
    await w.t.mutation(internal.counts.syncRow, {
      source: 'tips',
      rowId: String(rowId),
    })
    // Not before the daily copy runs.
    expect(await sharer.query(api.counts.mySharedLines, {})).toEqual([])
    await w.t.run(async (ctx) => {
      const run = await ctx.db.query('countsSnapshotRuns').unique()
      await ctx.db.patch(run!._id, { day: '2000-01-01' })
    })
    await publish(w)
    const lines = await sharer.query(api.counts.mySharedLines, {})
    expect(lines).toEqual([
      expect.objectContaining({
        articleId: w.s.articleId,
        passageId: 'p-shared-line',
        readers: 2,
        code: 'abcdefgh',
      }),
    ])
    expect(Object.keys(lines[0]!).sort()).toEqual([
      'articleId',
      'articleTitle',
      'code',
      'href',
      'line',
      'passageId',
      'readers',
      'writerName',
    ])
    // Nobody else reads it, and it carries no amount, time or name.
    expect(
      await as(w.t, w.s.readerId).query(api.counts.mySharedLines, {})
    ).toEqual([])
    expect(await w.t.query(api.counts.mySharedLines, {})).toEqual([])
    expect(JSON.stringify(lines)).not.toMatch(/cents|At"|tipper|friend/i)
  })
})

describe('a refused tip', () => {
  it('records nothing: the source rolls back with the refusal', async () => {
    const w = await world()
    await share(w, 'abcdefgh')
    const p = await prepare(w.t, w.s)
    await expect(
      as(w.t, w.s.readerId).mutation(api.tabs.submitTip, {
        prepareId: p.prepareId,
        receipt: p.receipt,
        signature: '00'.repeat(64),
        shareCode: 'abcdefgh',
      })
    ).rejects.toThrow()
    const after = await tables(w)
    expect(after.tips[0]!.sourceShareId).toBeUndefined()
    expect(after.lines).toEqual([])
  })
})
