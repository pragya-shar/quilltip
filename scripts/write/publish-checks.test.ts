import { describe, expect, it } from 'vitest'
import type { JSONContent } from '@tiptap/core'
import { publishCheck, type PublishInput } from '../../lib/drafts/publishChecks'

const sources = { storageOrigin: 'https://quiet-river-123.convex.cloud' }
const doc = (...paragraphs: string[]): JSONContent => ({
  type: 'doc',
  content: paragraphs.map((text) => ({
    type: 'paragraph',
    content: [{ type: 'text', text }],
  })),
})

const ready: PublishInput = {
  title: 'The year I stopped buying books',
  doc: doc('I stopped buying books.'),
  sources,
  user: { name: 'Kim Moreau', username: 'kim' },
  addressConfirmed: true,
  permanentStorage: false,
  saved: true,
  held: false,
}
const reasons = (input: Partial<PublishInput>) =>
  publishCheck({ ...ready, ...input }).refusals.map((r) => r.reason)

describe('the checks before Publish mirror the account’s', () => {
  it('lets a ready article publish', () => {
    expect(publishCheck(ready)).toEqual({
      refusals: [],
      needsNameAndLink: false,
      waiting: false,
    })
  })

  it('needs a real title, as the account does', () => {
    expect(reasons({ title: '' })).toEqual(['title'])
    expect(reasons({ title: '  ' })).toEqual(['title'])
    expect(reasons({ title: 'Untitled' })).toEqual(['title'])
    expect(reasons({ title: 'untitled ' })).toEqual(['title'])
  })

  it('needs words in the body', () => {
    expect(reasons({ doc: doc() })).toEqual(['body'])
    expect(reasons({ doc: doc('   ') })).toEqual(['body'])
    expect(
      reasons({
        doc: {
          type: 'doc',
          content: [
            {
              type: 'resizableImage',
              attrs: { src: `${sources.storageOrigin}/api/storage/a` },
            },
          ],
        },
      })
    ).toEqual(['body'])
  })

  it('needs a receiving address the writer confirmed', () => {
    expect(reasons({ addressConfirmed: false })).toEqual(['no-address'])
  })

  it('refuses while the deployment would store a permanent copy', () => {
    const check = publishCheck({ ...ready, permanentStorage: true })
    expect(check.refusals.map((r) => r.reason)).toEqual(['permanent-copy'])
    expect(check.refusals[0]!.words).toMatch(/can never be deleted/)
    expect(
      publishCheck({ ...ready, permanentStorage: undefined }).waiting
    ).toBe(true)
  })

  it('refuses a document the reader would change or refuse', () => {
    const styled: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { class: 'x' },
          content: [{ type: 'text', text: 'Words.' }],
        },
      ],
    }
    expect(reasons({ doc: styled })).toEqual(['not-readable'])
    expect(reasons({ doc: doc('x'.repeat(60_000)) })).toEqual(['too-large'])
  })

  it('waits for the account to hold the latest words', () => {
    expect(reasons({ saved: false })).toEqual(['not-saved'])
  })

  it('asks a writer with no name or a generated link for both, and never an existing writer', () => {
    expect(publishCheck(ready).needsNameAndLink).toBe(false)
    expect(
      publishCheck({ ...ready, user: { name: '', username: 'kim' } })
        .needsNameAndLink
    ).toBe(true)
    expect(
      publishCheck({
        ...ready,
        user: { name: 'Kim', username: 'q0123456789abcdef012' },
      }).needsNameAndLink
    ).toBe(true)
  })
})
