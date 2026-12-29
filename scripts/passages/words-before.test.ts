/** The few words before a place in an article (lib/passages/wordsBefore.ts). */
import { describe, expect, it } from 'vitest'
import { canonicalText } from '@/lib/passages/sentences'
import { wordsBefore } from '@/lib/passages/wordsBefore'

const text = (value: string) => ({ type: 'text', text: value })
const br = { type: 'hardBreak' }
const p = (...content: object[]) => ({ type: 'paragraph', content })
const doc = (...content: object[]) =>
  canonicalText({ type: 'doc', content } as never)
/** What stands before `words`: the ones at `nth`. */
function before(
  canonical: ReturnType<typeof canonicalText>,
  words: string,
  nth = 0
) {
  let at = -1
  for (let n = 0; n <= nth; n++) at = canonical.text.indexOf(words, at + 1)
  expect(at).toBeGreaterThanOrEqual(0)
  return wordsBefore(canonical, at)
}

describe('the words before a place', () => {
  it('tell the same sentence in two places apart', () => {
    const twice = doc(
      p(text('Two pesos went to the boy. The sea keeps no ledger.')),
      p(
        text(
          'We stood on the pier until the cold sent us home. The sea keeps no ledger.'
        )
      )
    )
    expect(before(twice, 'The sea')).toBe('Two pesos went to the boy.')
    expect(before(twice, 'The sea', 1)).toBe('…until the cold sent us home.')
  })

  it('come from the block before where the place begins one, never glued to it', () => {
    const blocks = doc(
      p(text('The first line.')),
      p(),
      p(text('Again.')),
      p(text('Again.'))
    )
    expect(before(blocks, 'Again.')).toBe('The first line.')
    expect(before(blocks, 'Again.', 1)).toBe('Again.')
    expect(before(blocks, 'The first')).toBeNull()
  })

  it('keep a hard break as a space', () => {
    expect(before(doc(p(text('One'), br, text('two three'))), 'three')).toBe(
      'One two'
    )
  })

  it('stay short, and never cut a character in half', () => {
    const long = '🚢'.repeat(60)
    const cut = before(doc(p(text(`${long} home`))), 'home')!
    expect(cut.length).toBeLessThanOrEqual(49)
    expect(cut).toMatch(/^…(🚢)+$/u)
    const accents = before(
      doc(p(text(`${'e\u0301'.repeat(40)}x home`))),
      'home'
    )!
    expect(accents).toMatch(/^…(e\u0301)+x$/u)
    const wide = 'extraordinarily '.repeat(8)
    const words = before(doc(p(text(`${wide}home`))), 'home')!
    expect(words).toBe('…extraordinarily extraordinarily extraordinarily')
    expect(before(doc(p(text('كتبت لك من الميناء هنا'))), 'هنا')).toBe(
      'كتبت لك من الميناء'
    )
  })
})
