// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { sentenceAt } from '../../components/write/editor/markSentence'

// "I stopped buying books. Most of them, it turned out, I had kept for one
// sentence." as Read it cuts it.
const sentences = [
  { id: 'a', startOffset: 0, endOffset: 23 },
  { id: 'b', startOffset: 24, endOffset: 81 },
]

describe('the sentence a tap in Read it chooses', () => {
  it('the one the tap falls in', () => {
    expect(sentenceAt(sentences, 0)?.id).toBe('a')
    expect(sentenceAt(sentences, 30)?.id).toBe('b')
  })

  it('after a paragraph’s last character (the blank end of its line): the sentence that ends there', () => {
    expect(sentenceAt(sentences, 81)?.id).toBe('b')
  })

  it('between two sentences: the first, which ends there', () => {
    expect(sentenceAt(sentences, 23)?.id).toBe('a')
  })

  it('nowhere near a sentence: none', () => {
    expect(sentenceAt(sentences, 200)).toBeUndefined()
  })
})
