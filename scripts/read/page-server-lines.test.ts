// @vitest-environment happy-dom
// Every passage vector, through both sides: the page's cut (the reading
// HTML, `lineSentences`) and the server's sentences counted on the reading
// form of the stored document as the server counts it (`readingForm` in
// convex/lib/readingForm.ts, which every server count of a reader's line
// uses).
// A line a reader chooses must be the same sentence on the server, at the
// same offsets, or a tip or a share names another line.
import { describe, expect, it } from 'vitest'
import { lineSentences } from '@/hooks/read/passageOffsets'
import { readingForm } from '@/convex/lib/readingForm'
import {
  canonicalText,
  sentenceRange,
  sentencesOf,
} from '@/lib/passages/sentences'
import { identityVectors } from '@/lib/passages/vectors'
import { readingCases } from '@/lib/passages/vectors/reading-cases'
import { renderReadingHtml } from '@/lib/tiptap/renderReadingHtml'
import { sanitizeReadingDoc } from '@/lib/tiptap/sanitizeReadingDoc'

const SOURCES = { storageOrigin: null }

/** The page's lines, and the server's sentence for each. */
function bothSides(content: unknown) {
  const { html } = renderReadingHtml(content as never, SOURCES)
  if (html === null || html === undefined) return null
  document.body.innerHTML = `<div id="read-body">${html}</div>`
  const page = lineSentences(document.getElementById('read-body')!)
  // As the server counts it: its own function, with the deployment's origin
  // (none here, as on the page: CONVEX_CLOUD_URL is unset in this test).
  const form = readingForm(content)
  if (!form) return null
  const sentences = sentencesOf(canonicalText(form))
  return page.map((line) => {
    const range = sentenceRange(sentences, line.startOffset, line.endOffset)
    return {
      page: { start: line.startOffset, end: line.endOffset, text: line.text },
      server: range && {
        start: range.startOffset,
        end: range.endOffset,
        count: range.sentenceEnd - range.sentenceStart + 1,
      },
    }
  })
}

function expectSame(content: unknown, name: string) {
  const lines = bothSides(content)
  if (!lines) return []
  for (const { page, server } of lines)
    expect(server, `${name}: ${JSON.stringify(page.text)}`).toEqual({
      start: page.start,
      end: page.end,
      count: 1,
    })
  return lines.map((l) => l.page.text)
}

describe('the page and the server cut the same lines', () => {
  for (const vector of identityVectors.cases)
    it(`identity vector: ${vector.name}`, () => {
      expectSame(vector.content, vector.name)
    })

  for (const reading of readingCases)
    it(`reading form: ${reading.name}`, () => {
      expect(expectSame(reading.content, reading.name)).toEqual(
        reading.sentences
      )
    })

  it('the reading form is stable: sanitising it again changes nothing', () => {
    for (const { content, name } of [
      ...identityVectors.cases,
      ...readingCases,
    ]) {
      const once = sanitizeReadingDoc(content as never, SOURCES)
      expect(sanitizeReadingDoc(once as never, SOURCES), name).toEqual(once)
    }
  })
})
