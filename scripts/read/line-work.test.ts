// @vitest-environment happy-dom
// The line work grows with the text, not with its square: counted in
// `closest()` calls, which do not depend on the engine's speed.
import { describe, expect, it } from 'vitest'
import {
  lineSentences,
  rangeAt,
  textBetween,
  textIndexBuilds,
  textNodes,
} from '@/hooks/read/passageOffsets'
import { paintPassages } from '@/components/read/paintPassages'
import { renderReadingHtml } from '@/lib/tiptap/renderReadingHtml'

function mount(paragraphs: number) {
  const html = renderReadingHtml(
    {
      type: 'doc',
      content: Array.from({ length: paragraphs }, (_, i) => ({
        type: 'paragraph',
        content: [
          { type: 'text', text: `${i}. She kept a ledger of every peso. ` },
          { type: 'text', text: 'It was green', marks: [{ type: 'italic' }] },
          { type: 'text', text: ' cloth. Every evening she wrote.' },
        ],
      })),
    } as never,
    { storageOrigin: null }
  ).html!
  document.body.innerHTML = `<div id="read-body">${html}</div>`
  return document.getElementById('read-body')!
}

function closestCalls(work: () => void): number {
  const original = Element.prototype.closest
  let calls = 0
  Element.prototype.closest = function (this: Element, selector: string) {
    calls++
    return original.call(this, selector)
  } as typeof original
  try {
    work()
  } finally {
    Element.prototype.closest = original
  }
  return calls
}

describe("the keyboard's sentences", () => {
  it('cost a few calls per text node at 400 paragraphs, and grow linearly', () => {
    const counts: Record<number, number> = {}
    for (const n of [200, 400]) {
      const root = mount(n)
      const nodes = textNodes(root).length
      counts[n] = closestCalls(() => lineSentences(root))
      expect(counts[n], `${n} paragraphs`).toBeLessThanOrEqual(4 * nodes)
    }
    expect(counts[400]! / counts[200]!).toBeLessThan(2.5)
  })

  it('are worked out once per version of the body', () => {
    const root = mount(400)
    lineSentences(root)
    expect(closestCalls(() => lineSentences(root))).toBe(0)
  })

  it('are worked out again once the text changes, in the same task', () => {
    const root = mount(2)
    const before = lineSentences(root).map((s) => s.text)
    const extra = document.createElement('p')
    extra.textContent = 'A new line came in. Then another.'
    root.append(extra)
    const added = lineSentences(root).map((s) => s.text)
    expect(added.slice(0, before.length)).toEqual(before)
    expect(added.slice(before.length)).toEqual([
      'A new line came in.',
      'Then another.',
    ])
    // A change inside a text node counts too.
    extra.firstChild!.textContent = 'Only this one.'
    expect(lineSentences(root).at(-1)?.text).toBe('Only this one.')
  })
})

describe('a range for every sentence', () => {
  it('walks no ancestors, and lands on the same words', () => {
    const root = mount(400)
    const all = lineSentences(root)
    const calls = closestCalls(() => {
      for (const p of all) rangeAt(root, p.startOffset, p.endOffset)
    })
    expect(calls).toBe(0)
    for (const p of [all[0]!, all[all.length >> 1]!, all.at(-1)!])
      expect(textBetween(root, p.startOffset, p.endOffset)).toBe(p.text)
    // 400 sentences: the count is what is checked, not the time, so a
    // loaded machine gets room beyond the default 5 s.
  }, 30_000)

  it('reads the body again once it changes', () => {
    const root = mount(3)
    const before = textNodes(root).length
    root.querySelector('p')!.append(document.createTextNode(' More.'))
    expect(textNodes(root).length).toBe(before + 1)
  })

  it('reads the body again after a change it was told of later', async () => {
    const root = mount(3)
    const before = textNodes(root).length
    root.querySelector('p')!.append(document.createTextNode(' More.'))
    // The watcher's records are delivered before the next read.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(textNodes(root).length).toBe(before + 1)
    expect(textBetween(root, 0, 3)).toBe('0. ')
  })
})

describe('a repaint', () => {
  it('reads the text once for any number of lines, and cleans up exactly', () => {
    for (const n of [200, 400, 800]) {
      const root = mount(n)
      const before = textBetween(
        root,
        0,
        textNodes(root).reduce((t, x) => t + x.length, 0)
      )
      const all = lineSentences(root)
      const kept = Array.from({ length: 40 }, (_, i) => all[i * 3]!).map(
        (p) => ({ startOffset: p.startOffset, endOffset: p.endOffset })
      )
      const builds = textIndexBuilds()
      const cleanup = paintPassages(root, {
        chosen: all[1]!,
        kept,
        tipped: [kept[0]!],
      })
      expect(textIndexBuilds() - builds, `${n} paragraphs`).toBeLessThanOrEqual(
        2
      )
      expect(
        root.querySelectorAll('mark[data-state="kept"]').length
      ).toBeGreaterThanOrEqual(40)
      for (const line of kept.slice(0, 3))
        expect(textBetween(root, line.startOffset, line.endOffset)).toBe(
          all.find((p) => p.startOffset === line.startOffset)!.text
        )
      cleanup()
      expect(root.querySelectorAll('mark')).toHaveLength(0)
      const total = textNodes(root).reduce((t, x) => t + x.length, 0)
      expect(textBetween(root, 0, total)).toBe(before)
    }
  })
})
