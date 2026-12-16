// @vitest-environment happy-dom
// The collectible row in Article details (CollectibleRow) over the three
// reads it makes, each answered by the test: which element says a change,
// when the holder's profile is read, and whose name may stand there.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getFunctionName, type FunctionReference } from 'convex/server'
import type { Id } from '@/convex/_generated/dataModel'
import { CollectibleRow } from '@/components/write/sheets/CollectibleRow'
import { desk, index, record } from '../../e2e/fixtures/write/collectible'

const OWN = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'
const OTHER = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4'
const SHORT = 'Held by CAAA…BSC4'

const answers = vi.hoisted(() => new Map<string, unknown>())
const asked = vi.hoisted(() => new Map<string, unknown>())
vi.mock('@/lib/convex/useQueryState', () => ({
  useQueryState: (query: FunctionReference<'query'>, args: unknown) => {
    const name = getFunctionName(query)
    asked.set(name, args)
    return args === 'skip' || !answers.has(name)
      ? { status: 'pending' }
      : answers.get(name)
  },
}))

const ok = (data: unknown) => ({ status: 'success', data })
const refused = { status: 'error', error: new Error('refused') }
const PROFILE = 'nfts:getNFTByArticle'

let root: Root
let host: HTMLElement
beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  answers.clear()
  asked.clear()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

/** Draws the row with these answers; a read left out has not answered. */
function draw(
  reads: { desk?: unknown; index?: unknown; record?: unknown },
  ownAddress: string | null = OWN
) {
  answers.clear()
  if (reads.desk) answers.set('nftAutoMintStore:deskStatus', reads.desk)
  if (reads.index) answers.set('nftsV2:getMintProgress', reads.index)
  if (reads.record) answers.set(PROFILE, reads.record)
  act(() =>
    root.render(
      createElement(CollectibleRow, {
        articleId: 'article' as Id<'articles'>,
        ownAddress,
      })
    )
  )
}
const live = () => host.querySelector('[role="status"]')
const lines = () =>
  [...host.querySelectorAll('p')].map((line) => line.textContent)

describe('the live region', () => {
  it('is there, empty, before the first answer, and is one element from then on', () => {
    draw({})
    const region = live()
    expect(region).not.toBeNull()
    expect(region!.textContent).toBe('')
    expect(lines()).toEqual([])
    const notMinted = ok(index.notMinted())
    const steps: [Parameters<typeof draw>[0], string][] = [
      [{ desk: refused, index: notMinted }, 'No collectible yet.'],
      [
        { desk: ok(desk.counting('420000000')), index: notMinted },
        'It creates itself at 100%.',
      ],
      [{ desk: ok(desk.held()) }, 'Your tips are not affected.'],
      [{ desk: ok(desk.creating()) }, 'There is nothing for you to do.'],
      [{ desk: ok(desk.created()) }, 'on Stellar testnet'],
      [{ desk: ok(desk.created()), index: ok(index.minted(OTHER)) }, SHORT],
      [{ desk: refused, index: ok(index.minted(OWN)) }, 'Held by you'],
    ]
    for (const [reads, said] of steps) {
      draw(reads)
      expect(live(), said).toBe(region)
      expect(region!.textContent).toContain(said)
    }
  })

  const alone = 'No collectible yet.'
  it.each([
    ['not minted', ok(index.notMinted('420000000')), alone],
    ['not registered', ok(index.none('NOT_REGISTERED')), alone],
    ['switched off', ok(index.none('DISABLED')), null],
    ['not found', ok(index.none('NOT_FOUND')), null],
    ['refused', refused, null],
    ['null', ok(null), null],
  ])('waits for the progress after a record that is %s', (_, found, left) => {
    draw({})
    const region = live()
    draw({ index: found })
    expect(live()).toBe(region)
    expect(region!.textContent).toBe('')
    for (const [progress, said] of [
      [desk.created(), ['Created', 'on Stellar testnet']],
      [
        desk.counting('420000000'),
        ['42% of the tips it needs', 'It creates itself at 100%.'],
      ],
    ] as const) {
      draw({ desk: ok(progress), index: found })
      expect(live()).toBe(region)
      expect(lines()).toEqual(said)
    }
    // Progress that failed or is off leaves what the record says alone.
    for (const progress of [refused, ok(desk.off())]) {
      draw({ desk: progress, index: found })
      expect(live()).toBe(left ? region : null)
      expect(lines()).toEqual(left ? [left] : [])
    }
  })

  it('holds each sentence once: the room kept for the others has no text', () => {
    draw({ desk: ok(desk.held()), index: ok(index.notMinted()) })
    const room = [...host.querySelectorAll('.qt-write-details__room')]
    expect(room.length).toBeGreaterThan(0)
    for (const kept of room) {
      expect(kept.getAttribute('aria-hidden')).toBe('true')
      expect(kept.textContent).toBe('')
    }
  })

  it('does not change with the percentage', () => {
    draw({ desk: ok(desk.counting('420000000')) })
    const before = live()!.innerHTML
    draw({ desk: ok(desk.counting('430000000')) })
    expect(lines()[0]).toBe('43% of the tips it needs')
    expect(live()!.innerHTML).toBe(before)
  })
})

describe('the holder', () => {
  it('has a profile read only once someone else is known to hold it', () => {
    draw({})
    expect(asked.get(PROFILE)).toBe('skip')
    draw({ desk: ok(desk.counting('420000000')), index: ok(index.notMinted()) })
    expect(asked.get(PROFILE)).toBe('skip')
    draw({ desk: ok(desk.created()), index: ok(index.minted(null)) })
    expect(asked.get(PROFILE)).toBe('skip')
    draw({ desk: ok(desk.created()), index: ok(index.minted(OWN)) })
    expect(asked.get(PROFILE)).toBe('skip')
    draw({ desk: ok(desk.created()), index: ok(index.minted(OTHER)) })
    expect(asked.get(PROFILE)).toEqual({ articleId: 'article' })
  })

  it('is the address until the profile answers, then the name', () => {
    const held = { desk: ok(desk.created()), index: ok(index.minted(OTHER)) }
    for (const profile of [undefined, refused, ok(null)]) {
      draw({ ...held, record: profile })
      expect(lines()).toEqual([SHORT, 'on Stellar testnet'])
    }
    draw({ ...held, record: ok(record.minted(OTHER, 'Ama Mensah')) })
    expect(lines()).toEqual(['Held by Ama Mensah', 'on Stellar testnet'])
    expect(host.querySelector('p')!.title).toBe(OTHER)
  })

  it('has their name for a writer with no address of their own', () => {
    draw({ index: ok(index.minted(OTHER)) }, null)
    expect(asked.get(PROFILE)).toEqual({ articleId: 'article' })
    draw(
      {
        index: ok(index.minted(OTHER)),
        record: ok(record.minted(OTHER, 'Ama Mensah')),
      },
      null
    )
    expect(lines()[0]).toBe('Held by Ama Mensah')
  })

  it('never takes the name on the record of another collectible', () => {
    draw({
      index: ok(index.minted(OTHER)),
      record: ok(
        record.minted(OTHER, 'Ama Mensah', 'earlier' as Id<'articleNFTs'>)
      ),
    })
    expect(lines()[0]).toBe(SHORT)
  })

  it('never takes the name of another address', () => {
    draw({
      index: ok(index.minted(OTHER)),
      record: ok(record.minted(OWN, 'Kim Moreau')),
    })
    expect(lines()[0]).toBe(SHORT)
  })

  it('has a name that is text, apart from the words around it', () => {
    for (const name of ['صبا', '<b>Ama</b>']) {
      draw({
        index: ok(index.minted(OTHER)),
        record: ok(record.minted(OTHER, name)),
      })
      expect(host.querySelector('bdi')!.textContent).toBe(name)
      expect(host.querySelector('b')).toBeNull()
    }
  })
})

it('a record that answers with nothing leaves what the progress says', () => {
  draw({ desk: ok(desk.held()), index: ok(null) })
  expect(lines()).toEqual([
    'Waiting on a check.',
    'Your tips are not affected.',
  ])
  draw({ desk: ok(desk.off()), index: ok(null) })
  expect(host.innerHTML).toBe('')
})
