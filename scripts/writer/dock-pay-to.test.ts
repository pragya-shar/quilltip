/**
 * The writer's payout address travels from the writer page's server read
 * to the dock's island unchanged: the balance signer signs a tip to this
 * address only (lib/payments/signBounds.ts). The dock version of
 * scripts/read/pay-to.test.ts.
 */
import { describe, expect, it } from 'vitest'
import {
  dockArticle,
  toWriterArticle,
  toWriterPage,
  type PageRead,
} from '@/components/writer/writerModel'

const READ: PageRead = {
  writer: {
    userId: 'jh7777s11fpgcd26ntb8fzy45s8k1jkc' as never,
    username: 'mara',
    name: 'Mara Lind',
    bio: null,
    avatar: null,
    payTo: 'GPAYTO',
  },
  articles: [
    {
      articleId: 'jh7777s11fpgcd26ntb8fzy45s8k1jkb' as never,
      slug: 'twenty-grams',
      title: 'Twenty grams',
      href: '/mara/twenty-grams',
      first: 'The scale read twenty grams.',
      readMinutes: 4,
      publishedAt: Date.UTC(2026, 10, 20),
      updatedAt: Date.UTC(2026, 10, 20),
    },
  ],
  more: false,
}

const dock = (read: PageRead) =>
  dockArticle(
    toWriterPage(read.writer),
    toWriterArticle(read.articles[0]!, Date.UTC(2026, 10, 28))
  )

describe('the payout address the dock is rendered with', () => {
  it('reaches the dock’s island from the server read', () => {
    const article = dock(READ)
    expect(article.writer.payTo).toBe('GPAYTO')
    expect(article.tippable).toBe(true)
  })

  it('is null for a writer with no verified address, never made up, and the dock offers no tip', () => {
    const article = dock({ ...READ, writer: { ...READ.writer, payTo: null } })
    expect(article.writer.payTo).toBeNull()
    expect(article.tippable).toBe(false)
  })
})
