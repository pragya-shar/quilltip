import { describe, expect, it } from 'vitest'
import {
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

  it('only announces stored after verification', () => {
    const pending = 'Your permanent copy is being stored.'
    expect(permanentCopyWords('pending')).toBe(pending)
    expect(permanentCopyWords('uploaded')).toBe(pending)
    expect(permanentCopyWords('verified')).toBe(
      'Your permanent copy is stored.'
    )
    expect(permanentCopyWords('failed')).toBe(
      'We couldn’t confirm your permanent copy.'
    )
    expect(permanentCopyWords(undefined)).toBeNull()
    expect(permanentCopyWords('unknown')).toBeNull()
  })
})
