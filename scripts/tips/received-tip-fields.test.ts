/// <reference types="vite/client" />
/**
 * What a writer gets of the tips they received (`tips.getUserReceivedTips`,
 * `tips.listMyReceivedTips`, `highlightTips.getByAuthor`,
 * `highlightTips.listMyReceived`): the money, the words and the time, and
 * nothing that says who tipped. Every stored field of a row is filled here,
 * from the schema itself, so a field added later is checked too.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { convexTest } from 'convex-test'
import type { GenericValidator } from 'convex/values'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { WalletTipHistory } from '../../components/account/WalletTipHistory'
import { TipReceiptDialog } from '../../components/account/TipReceiptDialog'
import { api } from '../../convex/_generated/api'
import type { Doc, Id } from '../../convex/_generated/dataModel'
import schema from '../../convex/schema'
import {
  normalizeTipActivity,
  type TipActivitySources,
} from '../../lib/account/tipActivity'
import { AUTHOR, TIPPER } from '../chain/fixtures'
import { testReader } from '../chain/fixtures/liveCaller'
import { readsByTable } from '../chain/fixtures/tablesRead'

vi.mock('@/components/payments/payments.css', () => ({}))
vi.mock('@/components/payments/testnet-label.css', () => ({}))
// The dialog draws in a portal; its words are what is read here.
vi.mock('@/components/ui/dialog', async () => {
  const { createElement: h } = await import('react')
  const part = ({ children }: { children?: unknown }) =>
    h('div', null, children as never)
  return {
    Dialog: part,
    DialogContent: part,
    DialogDescription: part,
    DialogTitle: part,
  }
})

const modules = import.meta.glob('../../convex/**/*.ts')
const NOW = Date.UTC(2026, 11, 29, 12, 0, 0)
const DAY = 24 * 60 * 60 * 1000
const READER = {
  username: 'grace_reads',
  name: 'Grace Hopper',
  email: 'grace@example.test',
  avatar: 'https://example.test/grace.png',
  stellarAddress: TIPPER,
}
/** Each private text field holds its own name behind this. */
const PRIVATE = 'private-'

type Table = 'tips' | 'highlightTips'
const TABLES = ['tips', 'highlightTips'] as const

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  vi.stubEnv('STELLAR_NETWORK', 'TESTNET')
  return () => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  }
})

async function world() {
  const t = convexTest(schema, modules)
  const ids = await t.run(async ({ db }) => {
    const base = { createdAt: 1, updatedAt: 1 }
    const verified = {
      stellarAddressVerifiedAt: 1,
      stellarAddressVerifiedNetwork: 'Test SDF Network ; September 2015',
    }
    const writer = await db.insert('users', {
      username: 'tomas',
      name: 'Tomás Reyes',
      email: 'tomas@example.test',
      stellarAddress: AUTHOR,
      ...verified,
      ...base,
    })
    const reader = await db.insert('users', { ...READER, ...verified, ...base })
    const article = await db.insert('articles', {
      slug: 'the-ferry',
      title: 'The Ferry',
      content: { type: 'doc', content: [] },
      published: true,
      authorId: writer,
      authorUsername: 'tomas',
      ...base,
    })
    return { writer, reader, article }
  })
  return { t, ...ids }
}
type World = Awaited<ReturnType<typeof world>>

/** A value for any stored field: a marked text, or the simplest of its kind. */
function filled(name: string, kind: GenericValidator): unknown {
  switch (kind.kind) {
    case 'string':
      return `${PRIVATE}${name}`
    case 'float64':
      return 987_654_321
    case 'boolean':
      return false
    case 'null':
      return null
    case 'literal':
      return kind.value
    case 'union':
      return filled(name, kind.members[0]!)
    case 'object':
      return Object.fromEntries(
        Object.entries(kind.fields).flatMap(([key, field]) => {
          const value = filled(`${name}.${key}`, field as GenericValidator)
          return value === undefined ? [] : [[key, value]]
        })
      )
    case 'array':
      return []
    // Rows of other tables are not made here; see `linked` for the ids.
    case 'id':
      return undefined
    default:
      throw new Error(`Say how to fill ${name} (${kind.kind}).`)
  }
}

/** Every field of a table, but for the ids of other rows. */
function allFields(table: Table | 'tabAccounts') {
  const fields = schema.tables[table].validator.fields as Record<
    string,
    GenericValidator
  >
  return Object.fromEntries(
    Object.entries(fields)
      .map(([name, kind]) => [name, filled(name, kind)])
      .filter(([, value]) => value !== undefined)
  ) as Record<string, unknown>
}

/** Rows that a tip points at, so that no id of theirs can go out either. */
async function linked(w: World) {
  return w.t.run(async ({ db }) => ({
    tabAccountId: await db.insert('tabAccounts', {
      ...allFields('tabAccounts'),
      readerAddress: TIPPER,
      userId: w.reader,
    } as never),
    sourceShareId: await db.insert('shares', {
      code: 'abcd2345',
      kind: 'canonical',
      articleId: w.article,
      passageId: null,
      sentenceStart: null,
      sentenceEnd: null,
      quote: null,
      contentVersion: 1,
      createdAt: 1,
      checkedAt: 1,
    }),
  }))
}

type Kind = {
  name: string
  row: Record<string, unknown>
  /** Fields the row does not have. */
  without?: string[]
  as: { contractVersion: 'v1' | 'v2'; channel?: string; status: string }
}
const v2 = { contractVersion: 'v2', needsReview: false }
const KINDS: Kind[] = [
  {
    name: 'a direct tip of the first contract',
    row: { status: 'CONFIRMED', verifiedAt: 5 },
    without: ['contractVersion', 'channel', 'grossBaseUnits'],
    as: { contractVersion: 'v1', status: 'CONFIRMED' },
  },
  {
    name: 'a direct tip',
    row: { ...v2, channel: 'direct', status: 'CONFIRMED', verifiedAt: 5 },
    as: { contractVersion: 'v2', channel: 'direct', status: 'CONFIRMED' },
  },
  {
    name: 'a tip in a batch',
    row: { ...v2, channel: 'batch', status: 'CONFIRMED', verifiedAt: 5 },
    as: { contractVersion: 'v2', channel: 'batch', status: 'CONFIRMED' },
  },
  {
    name: 'a balance tip',
    row: { ...v2, channel: 'tab', status: 'SETTLED', earningsAppliedAt: 5 },
    as: { contractVersion: 'v2', channel: 'tab', status: 'SETTLED' },
  },
  {
    name: 'a tip from a wallet with no account',
    row: { ...v2, channel: 'direct', status: 'CONFIRMED', verifiedAt: 5 },
    without: ['tipperId', 'tipperName', 'tipperAvatar'],
    as: { contractVersion: 'v2', channel: 'direct', status: 'CONFIRMED' },
  },
  {
    name: 'a tip paid to the address the article was registered with',
    row: {
      ...v2,
      channel: 'direct',
      status: 'MISMATCH',
      mismatchReason: 'author',
      onChainAuthorAddress: AUTHOR,
      verifiedAt: 5,
    },
    as: { contractVersion: 'v2', channel: 'direct', status: 'MISMATCH' },
  },
]

async function insert(
  w: World,
  table: Table,
  { row, without = [] }: Pick<Kind, 'row' | 'without'>,
  createdAt = NOW - DAY
) {
  const refs = await linked(w)
  const all = allFields(table)
  Object.assign(all, {
    articleId: w.article,
    authorId: w.writer,
    tipperId: w.reader,
    tipperName: READER.name,
    tipperAvatar: READER.avatar,
    sourceShareId: refs.sourceShareId,
    tabPrepare: {
      ...(all.tabPrepare as object),
      tabAccountId: refs.tabAccountId,
    },
    articleTitle: 'The Ferry',
    message: 'I read this on the crossing.',
    amountCents: 25,
    amountUsd: 0.25,
    stellarNetwork: 'TESTNET',
    stellarAmountXlm: '2.5',
    grossBaseUnits: '25000000',
    ...(table === 'highlightTips'
      ? { highlightText: 'The tide decides.', amountUsdSuspicious: true }
      : {}),
    createdAt,
    ...row,
  })
  for (const name of without) delete all[name]
  const id = await w.t.run(({ db }) => db.insert(table, all as never))
  return { id, stored: all, refs }
}

const page = { paginationOpts: { numItems: 50, cursor: null } }
const received = (w: World, table: Table, who = w.writer) => {
  const me = testReader(w.t, who)
  return table === 'tips'
    ? {
        list: () => me.query(api.tips.getUserReceivedTips, {}),
        page: async () =>
          (await me.query(api.tips.listMyReceivedTips, page)).page,
      }
    : {
        list: () => me.query(api.highlightTips.getByAuthor, {}),
        page: async () =>
          (await me.query(api.highlightTips.listMyReceived, page)).page,
      }
}
/** The keys that hold a value: the ones that go over the wire. */
const keysOf = (row: object) =>
  Object.entries(row)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key)
    .sort()

const ALWAYS = [
  '_id',
  'amountCents',
  'articleId',
  'articleTitle',
  'authorId',
  'contractVersion',
  'createdAt',
  'fromSelf',
  'message',
  'sourceArticle',
  'status',
  'stellarAmountXlm',
  'stellarNetwork',
]

for (const table of TABLES)
  for (const read of ['list', 'page'] as const)
    describe(`${table}, ${read === 'list' ? 'the list' : 'a page'}`, () => {
      test.each(KINDS)('$name: these fields and no other', async (kind) => {
        const w = await world()
        const { id } = await insert(w, table, kind)
        const rows = await received(w, table)[read]()
        expect(rows).toHaveLength(1)
        expect(keysOf(rows[0]!)).toEqual(
          [
            ...ALWAYS,
            ...(kind.as.channel ? ['channel', 'grossBaseUnits'] : []),
            ...(kind.as.status === 'MISMATCH' ? ['mismatchReason'] : []),
            ...(table === 'highlightTips'
              ? ['amountUsdSuspicious', 'highlightText']
              : []),
          ].sort()
        )
        expect(rows[0]).toMatchObject({
          ...kind.as,
          _id: id,
          authorId: w.writer,
          fromSelf: false,
          amountCents: 25,
          createdAt: NOW - DAY,
          message: 'I read this on the crossing.',
          sourceArticle: {
            title: 'The Ferry',
            slug: 'the-ferry',
            authorUsername: 'tomas',
          },
        })
      })

      test.each(KINDS)('$name: nothing says who tipped', async (kind) => {
        const w = await world()
        const { stored, refs } = await insert(w, table, kind)
        // The row does hold what is looked for.
        expect(JSON.stringify(stored)).toContain(PRIVATE)
        const answer = JSON.stringify(await received(w, table)[read]())
        for (const word of [
          PRIVATE,
          '987654321',
          w.reader,
          ...Object.values(READER),
          ...Object.values(refs),
        ])
          expect(answer).not.toContain(word)
      })

      test('a tip to oneself says so, by a yes and no name', async () => {
        const w = await world()
        await insert(w, table, {
          row: {
            ...KINDS[1]!.row,
            tipperId: w.writer,
            tipperName: 'Tomás Reyes',
          },
        })
        const rows = await received(w, table)[read]()
        expect(rows).toMatchObject([{ fromSelf: true }])
        expect(JSON.stringify(rows)).not.toContain('Tomás Reyes')
      })

      test('another reason for a difference is not told', async () => {
        const w = await world()
        await insert(w, table, {
          row: {
            ...KINDS[5]!.row,
            mismatchReason: 'field:tipper',
            reviewResolution: 'credit_decoded',
          },
        })
        const rows = await received(w, table)[read]()
        expect(rows).toHaveLength(1)
        expect(rows[0]!.mismatchReason).toBeUndefined()
      })

      test('only paid tips are listed, the newest first', async () => {
        const w = await world()
        const row = (each: Record<string, unknown>) => ({ ...v2, ...each })
        const tab = { channel: 'tab' as const }
        // Accepted and not paid; paid and not yet indexed; no longer paid.
        await insert(
          w,
          table,
          {
            row: row({ ...tab, status: 'ACCEPTED' }),
            without: ['earningsAppliedAt'],
          },
          1
        )
        await insert(
          w,
          table,
          {
            row: row({
              ...tab,
              status: 'SETTLED',
              earningsAppliedAt: NOW - 1000,
            }),
          },
          2
        )
        await insert(
          w,
          table,
          {
            row: row({ ...tab, status: 'SHORTFALL' }),
            without: ['earningsAppliedAt', 'verifiedAt'],
          },
          3
        )
        await insert(
          w,
          table,
          { row: row({ channel: 'direct', status: 'FAILED' }) },
          4
        )
        const older = await insert(w, table, KINDS[3]!, 5)
        const newer = await insert(w, table, KINDS[1]!, 6)
        const rows = await received(w, table)[read]()
        expect(rows.map((each) => each._id)).toEqual([newer.id, older.id])
      })

      test('nobody else gets them', async () => {
        const w = await world()
        await insert(w, table, KINDS[1]!)
        expect(await received(w, table, w.reader)[read]()).toEqual([])
      })
    })

/** The reader's own list of sent tips, newest first. */
const sent = (w: World, table: Table) => {
  const me = testReader(w.t, w.reader)
  return table === 'tips'
    ? me.query(api.tips.getUserSentTips, {})
    : me.query(api.highlightTips.getByTipper, {})
}

test.each(TABLES)(
  '%s: the reader’s own list has the whole row but the operator’s note and the share it came from',
  async (table) => {
    const w = await world()
    const { id, stored } = await insert(w, table, KINDS[1]!)
    expect(stored).toMatchObject({
      reviewNote: `${PRIVATE}reviewNote`,
      sourceShareId: expect.any(String),
    })
    const [mine] = await sent(w, table)
    const row = (await w.t.run(({ db }) => db.get(id))) as Doc<Table>
    const { reviewNote: _note, sourceShareId: _share, ...own } = row
    expect(mine).toEqual({
      ...own,
      // The writer's own, as the account has them: here a name and no photo.
      authorName: 'Tomás Reyes',
      authorAvatar: undefined,
      sourceArticle: {
        title: 'The Ferry',
        slug: 'the-ferry',
        authorUsername: 'tomas',
      },
    })
  }
)

test.each(TABLES)(
  '%s: the reader’s own list names the writer as the account does now, and nobody without an account',
  async (table) => {
    const w = await world()
    const { id, stored } = await insert(w, table, KINDS[1]!)
    const copies = {
      authorName: `${PRIVATE}authorName`,
      authorAvatar: `${PRIVATE}authorAvatar`,
    }
    expect(stored).toMatchObject(copies)
    const shown = async () => {
      const [mine] = await sent(w, table)
      for (const copy of Object.values(copies))
        expect(JSON.stringify(mine)).not.toContain(copy)
      return [mine!.authorName, mine!.authorAvatar]
    }
    const change = (fields: { name?: string; avatar?: string }) =>
      w.t.run(({ db }) => db.patch(w.writer, fields))

    const avatar = 'https://example.test/tomas.png'
    await change({ name: 'Tomás Now', avatar })
    expect(await shown()).toEqual(['Tomás Now', avatar])
    await change({ name: undefined, avatar: undefined })
    expect(await shown()).toEqual(['tomas', undefined])
    await w.t.run(({ db }) => db.delete(w.writer))
    expect(await shown()).toEqual([undefined, undefined])
    // Only what is told changed, and no stored tip.
    expect(await w.t.run(({ db }) => db.get(id))).toMatchObject(copies)
  }
)

test.each(TABLES)(
  '%s: the reader’s own list reads the account of a writer once',
  async (table) => {
    const w = await world()
    const reads = async () => {
      const { users } = await readsByTable(() => sent(w, table))
      return users
    }
    await insert(w, table, KINDS[1]!)
    expect(await sent(w, table)).toHaveLength(1)
    const one = await reads()
    expect(one).toBeGreaterThan(0)
    await insert(w, table, KINDS[1]!, 2)
    await insert(w, table, KINDS[3]!, 3)
    expect(await sent(w, table)).toHaveLength(3)
    expect(await reads()).toBe(one)
  }
)

describe('the old wallet page', () => {
  const show = (sources: Partial<TipActivitySources>) => {
    const items = normalizeTipActivity({
      sentArticles: [],
      sentPassages: [],
      receivedArticles: [],
      receivedPassages: [],
      ...sources,
    })
    return {
      items,
      html: [
        renderToStaticMarkup(createElement(WalletTipHistory, { items })),
        ...items.map((item) =>
          renderToStaticMarkup(
            createElement(TipReceiptDialog, { item, onClose: () => {} })
          )
        ),
      ].join('\n'),
    }
  }

  test('says "A reader" for a tip received, and "yourself" for one’s own', async () => {
    const w = await world()
    await insert(w, 'tips', KINDS[1]!)
    await insert(w, 'highlightTips', KINDS[3]!)
    await insert(w, 'highlightTips', {
      row: { ...KINDS[1]!.row, tipperId: w.writer },
    })
    const { items, html } = show({
      receivedArticles: await received(w, 'tips').list(),
      receivedPassages: await received(w, 'highlightTips').list(),
    } as Partial<TipActivitySources>)
    expect(items.map((item) => item.counterpart).sort()).toEqual([
      'A reader',
      'A reader',
      'yourself',
    ])
    expect(html).toContain('From a reader</h3>')
    expect(html).toContain('aria-label="Receipt for The Ferry, from a reader"')
    // In the receipt the words stand alone.
    expect(html).toContain('<dd>A reader</dd>')
    expect(html).toContain('The tide decides.')
    expect(html).not.toContain('View transaction')
  })

  test('reads no name and no transaction from an answer of before', () => {
    const before = {
      _id: 'tip' as Id<'tips'>,
      status: 'CONFIRMED',
      createdAt: NOW,
      amountCents: 25,
      articleTitle: 'The Ferry',
      authorId: 'writer',
      tipperId: 'reader',
      tipperName: READER.name,
      tipper: { id: 'reader', name: READER.name, username: READER.username },
      sourceArticle: null,
      stellarNetwork: 'TESTNET',
      stellarTxId: 'ab'.repeat(32),
      failureReason: 'Paid from GABC.',
    } as unknown as Doc<'tips'>
    const { items, html } = show({
      receivedArticles: [before],
      receivedPassages: [{ ...before, highlightText: 'The tide decides.' }],
    } as unknown as Partial<TipActivitySources>)
    expect(items).toHaveLength(2)
    const all = JSON.stringify(items) + html
    for (const word of [READER.name, READER.username, 'abab', 'GABC'])
      expect(all).not.toContain(word)
    expect(items.map((item) => item.counterpart)).toEqual([
      'A reader',
      'A reader',
    ])
  })
})
