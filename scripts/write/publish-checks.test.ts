import { describe, expect, it } from 'vitest'
import { ConvexError } from 'convex/values'
import { accountRefusal, refusalCode } from '../../hooks/write/accountPort'
import type { JSONContent } from '@tiptap/core'
import { DraftRefusedError } from '../../lib/drafts/accountErrors'
import { limitReason } from '../../lib/drafts/limits'
import {
  publishCheck,
  publishRefusalWords,
  realTitle,
  type PublishInput,
} from '../../lib/drafts/publishChecks'
import { isPublishBlockedArticleTitle } from '../../convex/lib/articleTitle'
import { tiptapJsonHasNonEmptyText } from '../../convex/lib/tiptapContent'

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
  saved: true,
  held: false,
}
const reasons = (input: Partial<PublishInput>) =>
  publishCheck({ ...ready, ...input }).refusals.map((r) => r.reason)

it('keeps a draft on the device when the writer needs a new handle', () => {
  const refusal = accountRefusal(
    new ConvexError({ code: 'legacy-handle-too-long' })
  )
  expect(refusal).toBeInstanceOf(DraftRefusedError)
  expect(refusal).toMatchObject({ limit: 'handle' })
  expect(limitReason('handle')).toBe(
    'Choose a new handle on You to save this draft to your account.'
  )
})

describe('the checks before Publish mirror the account’s', () => {
  it('lets a ready article publish', () => {
    expect(publishCheck(ready)).toEqual({
      refusals: [],
      needsNameAndLink: false,
    })
  })

  it('needs a real title, as the account does', () => {
    expect(reasons({ title: '' })).toEqual(['title'])
    expect(reasons({ title: '  ' })).toEqual(['title'])
    expect(reasons({ title: 'Untitled' })).toEqual(['title'])
    expect(reasons({ title: 'untitled ' })).toEqual(['title'])
  })

  it('takes the title rule from the account, and says the real reason', () => {
    for (const title of [
      '',
      'Hi',
      'It',
      '故乡',
      '  a  ',
      'abc',
      'Untitled',
      'The shelf',
      '   Oak   ',
    ])
      expect(realTitle(title), title).toBe(!isPublishBlockedArticleTitle(title))
    const short = publishCheck({ ...ready, title: 'Hi' }).refusals[0]!
    expect(short.words).toBe(
      'Make the title at least 3 characters long. It is the first thing readers see.'
    )
    const none = publishCheck({ ...ready, title: 'Untitled' }).refusals[0]!
    expect(none.words).toBe('Add a title. It is the first thing readers see.')
  })

  it('a kept cover the article page would not draw holds Publish back, with words', () => {
    expect(reasons({ cover: '/images/shelf.png' })).toEqual([])
    expect(
      reasons({ cover: 'https://images.unsplash.com/photo-1?w=800' })
    ).toEqual([])
    expect(reasons({ cover: null })).toEqual([])
    for (const cover of [
      'https://elsewhere.example/cover.png',
      `https://images.unsplash.com/photo-1?q=${'a'.repeat(2_100)}`,
      'javascript:alert(1)',
    ])
      expect(reasons({ cover }), cover).toEqual(['cover'])
    expect(
      publishCheck({ ...ready, cover: 'https://elsewhere.example/c.png' })
        .refusals[0]!.words
    ).toBe(
      'The cover image cannot be shown on Quilltip. Remove it, then publish.'
    )
  })

  it('takes the body rule from the account', () => {
    const bodies: JSONContent[] = [
      doc('…'),
      doc('42'),
      doc('🙂'),
      doc('故乡'),
      doc('   '),
      doc(),
      {
        type: 'doc',
        content: [
          {
            type: 'resizableImage',
            attrs: {
              src: `${sources.storageOrigin}/api/storage/a`,
              alt: 'A shelf',
              title: 'Caption words',
            },
          },
        ],
      },
    ]
    for (const body of bodies)
      expect(
        reasons({ doc: body }).includes('body'),
        JSON.stringify(body)
      ).toBe(!tiptapJsonHasNonEmptyText(body))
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

  it('never holds publishing back for tips: no receiving address is no refusal', () => {
    expect(reasons({ user: { name: 'Noor', username: 'noor' } })).toEqual([])
  })

  it('refuses a document readers would see less of, and names the part', () => {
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
    // An attribute the reader drops is normalising, not a loss.
    expect(reasons({ doc: styled })).toEqual([])
    const lossy: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Bright', marks: [{ type: 'highlight' }] },
          ],
        },
      ],
    }
    expect(reasons({ doc: lossy })).toEqual(['not-readable'])
    expect(publishCheck({ ...ready, doc: lossy }).refusals[0]!.words).toBe(
      'Readers would not see the highlight on “Bright”. Remove it, then publish. Open Read it to see what they would get.'
    )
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

describe('a refusal from the account, through the editor', () => {
  it('keeps the part and the problem the account names, and says them', () => {
    const part = refusalCode(
      new ConvexError({ code: 'document-not-readable', part: 'a table' })
    )
    expect(part).toEqual({ code: 'document-not-readable', part: 'a table' })
    expect(publishRefusalWords(part)).toBe(
      'Readers would not see a table. Remove it, then publish. Open Read it to see what they would get. Nothing was published.'
    )
    const problem = refusalCode(
      new ConvexError({
        code: 'document-not-readable',
        problem: '“Here” has two links. Keep one, then publish.',
      })
    )
    expect(publishRefusalWords(problem)).toBe(
      '“Here” has two links. Keep one, then publish. Nothing was published.'
    )
    // Anything but a string is not copied.
    expect(
      refusalCode(
        new ConvexError({
          code: 'document-not-readable',
          part: () => 1,
        } as never)
      )
    ).toEqual({ code: 'document-not-readable' })
  })

  it('the sheet says link words may show in a different order, with the way to look', () => {
    const reordered: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: '\u202Eflipped\u202C',
              marks: [
                { type: 'link', attrs: { href: 'https://example.org/' } },
              ],
            },
          ],
        },
      ],
    }
    expect(publishCheck({ ...ready, doc: reordered }).refusals).toEqual([
      {
        reason: 'not-readable',
        words:
          "Readers may see the words “flipped” in a different order. Type the link's words again, then publish. Open Read it to see what they would get.",
      },
    ])
  })

  it('the sheet says what the reader would change before the tap', () => {
    const twoLinks: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'Here',
              marks: [
                { type: 'link', attrs: { href: 'https://a.example/' } },
                { type: 'link', attrs: { href: 'https://b.example/' } },
              ],
            },
          ],
        },
      ],
    }
    expect(publishCheck({ ...ready, doc: twoLinks }).refusals).toEqual([
      {
        reason: 'not-readable',
        words: '“Here” has two links. Keep one, then publish.',
      },
    ])
  })
})

describe('the account’s publish refusals, in words', () => {
  it('says each refusal write.publish gives', () => {
    const codes = [
      'not-signed-in',
      'draft-not-found',
      'already-published',
      'draft-changed',
      'document-too-large',
      'storage-not-configured',
      'image-not-allowed',
      'document-not-readable',
      'title-required',
      'body-empty',
      'username-required',
    ]
    for (const code of codes) {
      const words = publishRefusalWords({ code })
      expect(words, code).toBeTruthy()
      if (code !== 'already-published')
        expect(words, code).toMatch(/Nothing was published\./)
    }
    expect(publishRefusalWords({ code: 'title-required', minLength: 3 })).toBe(
      'Add a title of at least 3 characters. Nothing was published.'
    )
    expect(
      publishRefusalWords({ code: 'document-not-readable', part: 'a table' })
    ).toBe(
      'Readers would not see a table. Remove it, then publish. Open Read it to see what they would get. Nothing was published.'
    )
    expect(
      publishRefusalWords({ code: 'image-host', message: 'Upload this image.' })
    ).toBe('Upload this image. Nothing was published.')
    expect(publishRefusalWords({ code: 'legacy-handle-too-long' })).toBe(
      'Choose a new handle on You, then publish. Nothing was published.'
    )
    expect(publishRefusalWords({ code: 'something-else' })).toBeNull()
    // Publishing never asks for a receiving address any more.
    expect(publishRefusalWords({ code: 'wallet-not-verified' })).toBeNull()
    expect(publishRefusalWords(null)).toBeNull()
  })

  it('asks for no excerpt and no preview', () => {
    const check = publishCheck({ ...ready, doc: doc('One sentence only.') })
    expect(check.refusals).toEqual([])
  })
})
