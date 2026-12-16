/**
 * The article a passkey writer's approval registers
 * (lib/passkey/tipsArticle.ts): built only from an answer for this block's
 * article, by the signed-in writer, with the title the approval names; the
 * version and the Arweave id as the server's own anchor has them.
 */
import { describe, expect, it } from 'vitest'
import { ARTICLE_SCHEMA } from '@/convex/lib/chain/ids'
import {
  CANONICAL_ARTICLE_SCHEMA,
  checkTipsArticle,
  type TipsArticleRow,
} from '@/lib/passkey/tipsArticle'

const TX = 'A'.repeat(42) + 'E'
const HASH = 'ab'.repeat(32)
const row: TipsArticleRow = {
  _id: 'a1',
  authorId: 'u1',
  title: 'The shelf',
  content: { type: 'doc', content: [] },
  contentVersion: 3,
  published: true,
}
const expected = { articleId: 'a1', userId: 'u1', title: 'The shelf' }

describe('checkTipsArticle', () => {
  it('builds the article from an answer for this article, author and title', () => {
    expect(checkTipsArticle(row, expected)).toEqual({
      kind: 'ok',
      article: {
        id: 'a1',
        authorId: 'u1',
        title: 'The shelf',
        content: row.content,
        contentVersion: 3,
        arweaveTxId: null,
      },
    })
  })

  it('fails closed for another article, another author or another title', () => {
    for (const other of [
      { ...row, _id: 'b2' },
      { ...row, authorId: 'u2' },
      { ...row, title: 'Another title' },
    ])
      expect(checkTipsArticle(other, expected)).toEqual({ kind: 'mismatch' })
    expect(checkTipsArticle(row, { ...expected, userId: null })).toEqual({
      kind: 'mismatch',
    })
  })

  it('waits for the answer and for who is signed in', () => {
    expect(checkTipsArticle(undefined, expected).kind).toBe('loading')
    expect(checkTipsArticle(row, { ...expected, userId: undefined }).kind).toBe(
      'loading'
    )
  })

  it('no article, or not published: not available', () => {
    expect(checkTipsArticle(null, expected).kind).toBe('unavailable')
    expect(checkTipsArticle({ ...row, published: false }, expected).kind).toBe(
      'unavailable'
    )
  })

  it('a row with no version is version 1, as the server reads it', () => {
    const { contentVersion: _, ...legacy } = row
    const check = checkTipsArticle(legacy, expected)
    expect(check.kind === 'ok' && check.article.contentVersion).toBe(1)
  })

  it('sends the Arweave id only where the server anchors it', () => {
    const anchored: TipsArticleRow = {
      ...row,
      contentHashSchema: ARTICLE_SCHEMA,
      contentHash: HASH,
      arweaveStatus: 'verified',
      arweaveTxId: TX,
      arweaveContentHash: HASH,
    }
    const tx = (r: TipsArticleRow) => {
      const check = checkTipsArticle(r, expected)
      return check.kind === 'ok' ? check.article.arweaveTxId : 'not ok'
    }
    expect(tx(anchored)).toBe(TX)
    expect(tx({ ...anchored, arweaveStatus: 'uploaded' })).toBe(TX)
    // Not uploaded, another body, an older schema or no hash: none.
    expect(tx({ ...anchored, arweaveStatus: 'pending' })).toBeNull()
    expect(tx({ ...anchored, arweaveContentHash: 'cd'.repeat(32) })).toBeNull()
    expect(tx({ ...anchored, contentHashSchema: undefined })).toBeNull()
    expect(tx({ ...anchored, contentHash: undefined })).toBeNull()
  })

  it('names the server’s canonical schema', () => {
    expect(CANONICAL_ARTICLE_SCHEMA).toBe(ARTICLE_SCHEMA)
  })
})
