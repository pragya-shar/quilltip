/**
 * The reader's tips with no outcome yet, per article (`pendingByArticle`,
 * lib/payments/views.ts): what the engine publishes to the payments store.
 */
import { describe, expect, it } from 'vitest'
import { pendingByArticle } from '../../lib/payments/views'
import type { OutboxEntry } from '../../lib/payments/outbox'

const entry = (o: Partial<OutboxEntry>): OutboxEntry => ({
  requestId: 'r-1',
  userId: 'u',
  articleId: 'a-1',
  passage: null,
  amountCents: 100,
  estimate: '1',
  createdAt: 1,
  meta: { articleTitle: 'A', writerName: 'W', href: null },
  ...o,
})
const none = () => false

describe('the tips with no outcome yet', () => {
  it('keeps unresolved tips from another device and counts a renamed local tip once', () => {
    expect(
      pendingByArticle([entry({ originId: 'first' })], [], none, [
        { articleId: 'a-1', requestId: 'first', state: 'pending' },
        { articleId: 'a-2', requestId: 'other', state: 'uncertain' },
        { articleId: 'a-3', requestId: 'done', state: 'settled' },
      ])
    ).toEqual({ 'a-1': [['first', 'r-1']], 'a-2': [['other']] })
  })

  it('lists an entry by its article, and drops it at an outcome', () => {
    expect(pendingByArticle([entry({})], [], none)).toEqual({
      'a-1': [['r-1']],
    })
    // Accepted by the server, or ended here: no longer pending.
    expect(pendingByArticle([entry({})], ['r-1'], none)).toEqual({})
    expect(pendingByArticle([entry({})], [], (id) => id === 'r-1')).toEqual({})
  })

  it('lists a renamed tip as one entry, with its first id and its current one', () => {
    const renamed = entry({
      requestId: 'r-3',
      originId: 'r-1',
      pastIds: ['r-2'],
    })
    expect(pendingByArticle([renamed], [], none)).toEqual({
      'a-1': [['r-1', 'r-2', 'r-3']],
    })
    // An outcome under any of its ids ends it.
    expect(pendingByArticle([renamed], ['r-2'], none)).toEqual({})
  })

  it('keeps articles apart, and leaves out a tip waiting for its reader’s press', () => {
    expect(
      pendingByArticle(
        [
          entry({ requestId: 'r-1' }),
          entry({ requestId: 'r-2', articleId: 'a-2' }),
          entry({ requestId: 'r-3', waiting: true }),
        ],
        [],
        none
      )
    ).toEqual({ 'a-1': [['r-1']], 'a-2': [['r-2']] })
  })

  it('lists two tips on one article as two entries', () => {
    expect(
      pendingByArticle(
        [
          entry({ requestId: 'r-1' }),
          entry({ requestId: 'r-3', originId: 'r-2' }),
        ],
        [],
        none
      )
    ).toEqual({ 'a-1': [['r-1'], ['r-2', 'r-3']] })
  })
})
