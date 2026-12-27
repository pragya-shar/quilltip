import { describe, expect, it } from 'vitest'
import {
  permanentCopyLink,
  permanentCopyOffer,
  permanentCopyWords,
} from '@/lib/drafts/permanentCopy'

const draft = { _id: 'one', authorId: 'writer', published: false }

describe('permanent copy', () => {
  it('offers the saved edition to its writer only when storage is enabled', () => {
    expect(permanentCopyOffer(true, draft, 'writer')).toBe(draft._id)
    expect(permanentCopyOffer(false, draft, 'writer')).toBeNull()
    expect(permanentCopyOffer(undefined, draft, 'writer')).toBeNull()
    expect(permanentCopyOffer(true, null, 'writer')).toBeNull()
    expect(permanentCopyOffer(true, draft, undefined)).toBeNull()
    expect(permanentCopyOffer(true, draft, 'another')).toBeNull()
    expect(
      permanentCopyOffer(true, { ...draft, published: true }, 'writer')
    ).toBeNull()
  })

  it('allows a failed copy and excludes editions with a copy in progress or stored', () => {
    const offerFor = (arweaveStatus: string) =>
      permanentCopyOffer(true, { ...draft, arweaveStatus }, 'writer')
    expect(offerFor('failed')).toBe(draft._id)
    for (const status of ['pending', 'uploaded', 'verified', 'unknown']) {
      expect(offerFor(status)).toBeNull()
    }
  })

  it('says what Quilltip did with a finished copy, never that it is stored', () => {
    const pending = 'Your permanent copy is being stored.'
    expect(permanentCopyWords('pending')).toBe(pending)
    expect(permanentCopyWords('uploaded')).toBe(pending)
    expect(permanentCopyWords('verified')).toBe(
      'We sent your permanent copy to Arweave.'
    )
    expect(permanentCopyWords('failed')).toBe(
      'We couldn’t confirm your permanent copy.'
    )
    expect(permanentCopyWords(undefined)).toBeNull()
    expect(permanentCopyWords('unknown')).toBeNull()
  })

  describe('its link', () => {
    const id = 'aB3_-'.repeat(8) + 'xyz'
    const hash = 'ab'.repeat(32)
    const finished = {
      arweaveStatus: 'verified',
      arweaveTxId: id,
      arweaveContentHash: hash,
      contentHash: hash,
      contentHashSchema: 'quilltip-article-v1',
    }
    const href = `https://arweave.net/${id}`

    it('opens the copy that belongs to the article as it is now', () => {
      expect(permanentCopyLink(finished)).toEqual({ href, current: true })
    })

    it('says when the copy is not known to be of the present edition', () => {
      for (const row of [
        { ...finished, contentHash: 'cd'.repeat(32) },
        { ...finished, arweaveContentHash: undefined },
        { ...finished, contentHashSchema: undefined },
        { arweaveStatus: 'verified', arweaveTxId: id },
      ])
        expect(permanentCopyLink(row)).toEqual({ href, current: false })
    })

    it('is absent until the copy is finished and has a real number', () => {
      for (const arweaveStatus of ['pending', 'uploaded', 'failed', undefined])
        expect(permanentCopyLink({ ...finished, arweaveStatus })).toBeNull()
      for (const arweaveTxId of [
        undefined,
        '',
        id.slice(1),
        `${id}x`,
        `../${id.slice(3)}`,
        `${id.slice(1)}?`,
        ` ${id.slice(1)}`,
      ])
        expect(permanentCopyLink({ ...finished, arweaveTxId })).toBeNull()
    })
  })
})
