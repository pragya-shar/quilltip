import { describe, expect, it } from 'vitest'
import {
  GOAL,
  answerDesk,
  answerIndex,
  answerRecord,
  desk,
  index,
  record,
  seedProblem,
} from '../../e2e/fixtures/write/collectible'
import {
  COLLECTIBLE_ROOM,
  collectiblePercent,
  collectibleWords,
  type CollectibleProgress,
} from '@/lib/drafts/collectible'

const OWN = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'
const OTHER = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4'

type Reads = Parameters<typeof collectibleWords>[0]
const ok = <T>(data: T) => ({ status: 'success' as const, data })
const pending = { status: 'pending' as const }
const error = { status: 'error' as const }
const notMinted = ok(index.notMinted())
const minted = (owner: string | null) => ok(index.minted(owner))

const counting = (counted: unknown, threshold: unknown = GOAL) =>
  ok({ state: 'counting', counted, threshold } as CollectibleProgress)

const row = (
  progress: Reads['progress'],
  record: Reads['record'] = notMinted,
  holderName: string | null = null
) => collectibleWords({ progress, record, ownAddress: OWN, holderName })

const words = (...lines: string[]) => ({ figure: null, holder: null, lines })
const count = (figure: string, line: string) => ({
  figure,
  holder: null,
  lines: [line],
})
const heldBy = (name: string, address: string) => ({
  figure: null,
  holder: { label: 'Held by', name, address },
  lines: ['on Stellar testnet'],
})
const today = words('No collectible yet.')
const zero = words(
  'No collectible yet.',
  'It creates itself when tips reach its goal.'
)
const created = words('Created', 'on Stellar testnet')

describe('the percentage', () => {
  it('rounds down in whole numbers', () => {
    expect(collectiblePercent('420000000', GOAL)).toBe(42)
    expect(collectiblePercent('429999999', GOAL)).toBe(42)
    expect(collectiblePercent('9999999', GOAL)).toBe(0)
    expect(collectiblePercent('10000000', GOAL)).toBe(1)
  })

  it('is 100 only from the threshold up', () => {
    expect(collectiblePercent('999999999', GOAL)).toBe(99)
    expect(collectiblePercent(GOAL, GOAL)).toBe(100)
    expect(collectiblePercent('5000000000', GOAL)).toBe(100)
  })

  it('stays exact where a floating-point number would not', () => {
    // As numbers, both totals equal the goal.
    const goal = '170141183460469231731687303715884105727'
    const oneShort = '170141183460469231731687303715884105726'
    expect(Number(oneShort)).toBe(Number(goal))
    expect(collectiblePercent(oneShort, goal)).toBe(99)
    expect(collectiblePercent(goal, goal)).toBe(100)
  })

  it.each([
    ['0', GOAL],
    [null, GOAL],
    ['420000000', null],
    [null, null],
    ['420000000', '0'],
    ['-5', GOAL],
    ['4.2', GOAL],
    ['1e9', GOAL],
    ['', GOAL],
    [' 42', GOAL],
    ['0x10', GOAL],
    ['420000000', 'NaN'],
    ['420000000', '-1'],
    [42, 100],
    [['42'], ['100']],
    [undefined, GOAL],
  ])('is no number for %j of %j, and the row says the zero words', (c, t) => {
    expect(collectiblePercent(c as string, t as string)).toBeNull()
    expect(row(counting(c, t))).toEqual(zero)
  })
})

describe('the words of the collectible row', () => {
  it('counts', () => {
    expect(row(ok(desk.counting('420000000')))).toEqual(
      count('42% of the tips it needs', 'It creates itself at 100%.')
    )
    expect(row(ok(desk.countingDirect('1')))).toEqual(
      count('Less than 1% of the tips it needs', 'It creates itself at 100%.')
    )
    expect(row(ok(desk.counting(GOAL)))).toEqual(
      count('100% of the tips it needs', 'It will be created soon.')
    )
    expect(row(ok(desk.countingUnknown()))).toEqual(zero)
    expect(row(ok(desk.countingDirect('0')))).toEqual(zero)
  })

  it('is being created, or waits on a check, with no figure', () => {
    expect(row(ok(desk.creating()))).toEqual(
      words(
        'It is being created on Stellar testnet.',
        'There is nothing for you to do.'
      )
    )
    expect(row(ok(desk.held()))).toEqual(
      words('Waiting on a check.', 'Your tips are not affected.')
    )
  })

  it('names the holder, whatever the progress answers', () => {
    for (const progress of [
      ok(desk.created()),
      ok(desk.creating()),
      ok(desk.held()),
      ok(null),
      error,
      pending,
    ]) {
      expect(row(progress, minted(OWN))).toEqual(heldBy('you', OWN))
    }
    const progress = ok(desk.created())
    expect(row(progress, minted(OTHER), ' Ama Mensah ')).toEqual(
      heldBy('Ama Mensah', OTHER)
    )
    expect(row(progress, minted(OTHER), '  ')).toEqual(
      heldBy('CAAA…BSC4', OTHER)
    )
  })

  it('is created without a holder wherever the record names none', () => {
    for (const record of [
      pending,
      error,
      ok(null),
      notMinted,
      ok(index.none('DISABLED')),
      ok(index.none('NOT_REGISTERED')),
      minted(null),
    ]) {
      expect(row(ok(desk.created()), record)).toEqual(created)
    }
    expect(row(pending, minted(null))).toEqual(created)
  })

  const nothing = [
    error,
    ok(null),
    ok(index.none('DISABLED')),
    ok(index.none('NOT_FOUND')),
  ]

  it('keeps its place, with nothing to say, until the progress has answered', () => {
    for (const record of [
      pending,
      notMinted,
      ok(index.none('NOT_REGISTERED')),
      ...nothing,
    ])
      expect(row(pending, record)).toEqual(words())
  })

  it('reads as it does without progress when that is off, refused or not yours', () => {
    for (const progress of [ok(desk.off()), error, ok(null)]) {
      expect(row(progress)).toEqual(today)
      expect(row(progress, ok(index.none('NOT_REGISTERED')))).toEqual(today)
      // Nothing known yet: the row keeps its space and says nothing.
      expect(row(progress, pending)).toEqual(words())
      // Both have answered or failed, and there is nothing to say: no row.
      for (const record of nothing) expect(row(progress, record)).toBeNull()
    }
  })

  it('has room kept for every set of words', () => {
    for (const progress of [
      desk.countingUnknown(),
      desk.countingDirect('1'),
      desk.counting(GOAL),
      desk.creating(),
      desk.held(),
      desk.created(),
    ]) {
      const { figure, lines } = row(ok(progress))!
      expect(COLLECTIBLE_ROOM).toContain(
        [...(figure ? [figure] : []), ...lines].join('\n')
      )
    }
  })
})

describe("the fixture account's answers", () => {
  const on = { chainV2: true, registered: false }
  const article = { published: true }

  it('are whole for an article that was seeded with none', () => {
    expect(answerDesk(article)).toEqual(desk.off())
    expect(answerRecord(article, 'a1')).toEqual(record.notMinted())
    expect(answerRecord(undefined, 'a1')).toBeNull()
    const none = (state: Parameters<typeof index.none>[0]) => ({
      ...index.none(state),
      articleId: 'a1',
    })
    expect(answerIndex(article, 'a1', on)).toEqual(none('NOT_REGISTERED'))
    expect(answerIndex({}, 'a1', on)).toEqual(none('NOT_FOUND'))
    expect(answerIndex(undefined, 'a1', on)).toEqual(none('NOT_FOUND'))
    expect(answerIndex(article, 'a1', { ...on, registered: true })).toEqual({
      ...index.notMinted(),
      articleId: 'a1',
    })
  })

  it('name the article that was asked for, and follow the chain switch', () => {
    const seeded = { ...article, mintProgress: index.minted(OTHER) }
    expect(answerIndex(seeded, 'a1', on)).toEqual({
      ...index.minted(OTHER),
      articleId: 'a1',
    })
    expect(answerIndex(seeded, 'a1', { ...on, chainV2: false })).toMatchObject({
      state: 'DISABLED',
      ownerAddress: null,
    })
    expect(answerRecord(seeded, 'a1')).toMatchObject({
      isMinted: true,
      articleId: 'a1',
    })
  })

  it('are refused as a seed when a field is missing', () => {
    const whole = {
      deskStatus: desk.created(),
      mintProgress: index.minted(OTHER),
      nftRecord: record.minted(OTHER, 'Ama Mensah'),
    }
    const sent = (seed: object) => JSON.parse(JSON.stringify(seed))
    expect(seedProblem(sent({}))).toBeNull()
    expect(seedProblem(sent(whole))).toBeNull()
    expect(seedProblem(sent({ nftRecord: record.notMinted() }))).toBeNull()
    for (const name of ['deskStatus', 'mintProgress', 'nftRecord'] as const) {
      expect(seedProblem({ [name]: null })).toBe(`${name} is not an object`)
      const { [Object.keys(sent(whole[name]))[0]!]: _, ...rest } = sent(
        whole[name]
      )
      expect(seedProblem({ [name]: rest })).toMatch(`${name} lacks `)
    }
    const { ownerInfo, ...nft } = sent(whole.nftRecord)
    delete ownerInfo.username
    expect(seedProblem({ nftRecord: { ...nft, ownerInfo } })).toBe(
      'nftRecord.ownerInfo lacks username'
    )
  })
})
