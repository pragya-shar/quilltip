/**
 * The writer's payout address travels from the server read to the
 * browser's islands unchanged: the balance signer signs a tip to this
 * address only (lib/payments/signBounds.ts).
 */
import { describe, expect, it } from 'vitest'
import { islandArticle, toReadArticle } from '@/components/read/readModel'

const READ = {
  _id: 'jh7777s11fpgcd26ntb8fzy45s8k1jkb',
  slug: 'twenty-grams',
  title: 'Twenty grams',
  author: { name: 'Mara Lind', username: 'mara', stellarAddress: 'GPAYTO' },
}

describe('the payout address the page is rendered with', () => {
  it('reaches the islands from the server read', () => {
    const article = toReadArticle(READ, Date.UTC(2026, 10, 28))
    expect(article.writer.payTo).toBe('GPAYTO')
    expect(islandArticle(article).writer.payTo).toBe('GPAYTO')
  })

  it('carries the account id the public read gave, and null without one', () => {
    const article = toReadArticle(
      { ...READ, author: { ...READ.author, id: 'w1' } },
      Date.UTC(2026, 10, 28)
    )
    expect(islandArticle(article).writer.id).toBe('w1')
    expect(
      islandArticle(toReadArticle(READ, Date.UTC(2026, 10, 28))).writer.id
    ).toBeNull()
  })

  it('is null for a writer with no verified address, never made up', () => {
    const article = toReadArticle(
      { ...READ, author: { ...READ.author, stellarAddress: null } },
      Date.UTC(2026, 10, 28)
    )
    expect(islandArticle(article).writer.payTo).toBeNull()
  })
})
