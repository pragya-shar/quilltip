// @vitest-environment happy-dom
/**
 * Read it chooses a share line by the reader's own rule (`choosePassage`):
 * what a writer taps there is what a reader's tap would choose. The cases
 * a tap can meet, on the reader's own HTML.
 */
import { describe, expect, it } from 'vitest'
import { choosePassage } from '@/hooks/read/passageOffsets'
import { renderReadingHtml } from '@/lib/tiptap/renderReadingHtml'

const sources = { storageOrigin: null }
const paragraph = (text?: string) =>
  text
    ? { type: 'paragraph', content: [{ type: 'text', text }] }
    : { type: 'paragraph' }

function page(...texts: (string | undefined)[]) {
  const { html } = renderReadingHtml(
    { type: 'doc', content: texts.map(paragraph) },
    sources
  )
  const root = document.createElement('div')
  root.innerHTML = html!
  document.body.replaceChildren(root)
  return root
}

/** A tap at character `offset` of the `index`th paragraph's text. */
function tap(root: HTMLElement, index: number, offset: number) {
  const node = root.querySelectorAll('p')[index]!.firstChild
  return node ? (choosePassage(root, { node, offset })?.text ?? null) : null
}

const TWO =
  'I stopped buying books. Most of them, it turned out, I had kept for one sentence.'

describe('the sentence a tap in Read it chooses, by the reader’s rule', () => {
  it('a tap inside a sentence: that sentence', () => {
    const root = page(TWO)
    expect(tap(root, 0, 3)).toBe('I stopped buying books.')
    expect(tap(root, 0, 30)).toBe(
      'Most of them, it turned out, I had kept for one sentence.'
    )
  })

  it('at the space between two: the one before it', () => {
    expect(tap(page(TWO), 0, 23)).toBe('I stopped buying books.')
  })

  it('after the last character (the blank end of the last line): the last sentence', () => {
    expect(tap(page(TWO), 0, TWO.length)).toBe(
      'Most of them, it turned out, I had kept for one sentence.'
    )
  })

  it('a paragraph that is one sentence: that sentence, wherever the tap', () => {
    const one = 'The kettle knows before I do.'
    const root = page(one)
    for (const at of [0, 10, one.length]) expect(tap(root, 0, at)).toBe(one)
  })

  it('an empty paragraph: nothing is chosen', () => {
    const root = page(TWO, undefined, 'After.')
    const empty = root.querySelectorAll('p')[1]
    expect(empty?.textContent ?? '').toBe('')
    expect(
      empty ? choosePassage(root, { node: empty, offset: 0 }) : null
    ).toBeNull()
  })
})
