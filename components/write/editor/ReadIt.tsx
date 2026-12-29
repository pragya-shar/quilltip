'use client'

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from 'react'
import type { JSONContent } from '@tiptap/core'
import { Notice } from '@/system/components/Notice'
import {
  caretAt,
  choosePassage,
  lineSentences,
  type Passage,
} from '@/hooks/read/passageOffsets'
import { renderReadingHtml } from '@/lib/tiptap/renderReadingHtml'
import { deploymentSources } from '@/lib/tiptap/sanitizeReadingDoc'
import { checkLimits, limitReason } from '@/lib/drafts/limits'
import { wordCount } from '@/lib/drafts/documentText'
import { markSentence } from './markSentence'

import {
  chooseSentence,
  publishedSentence,
  type ChosenSentence,
} from '@/lib/drafts/shareLine'

/** Why the reader cannot show this draft, in the writer's words. */
function notShownBecause(
  title: string,
  doc: JSONContent,
  unavailable: 'too-large' | 'invalid'
): string {
  if (unavailable === 'too-large') {
    const over = checkLimits(title, doc, deploymentSources()).over
    return `Readers could not be shown this draft: it is past what an article can hold. ${limitReason(over ?? 'nodes')}`
  }
  return wordCount(doc) === 0
    ? 'Nothing to read yet. Write something first.'
    : 'Readers could not be shown this draft as it is. Your words are kept here; change the part that will not show, or remove it.'
}

/**
 * The draft exactly as a reader gets it (the reader's own sanitiser and
 * renderer, in the reading typography), with its sentences as targets: a
 * tap makes a sentence the share line, drawn with a dashed underline. By
 * keyboard, the arrow keys move between sentences and Enter chooses.
 */
export function ReadIt({
  title,
  doc,
  shareLine,
  onChoose,
}: {
  title: string
  doc: JSONContent
  shareLine: ChosenSentence | null
  onChoose: (choice: ChosenSentence) => void
}) {
  const rendered = useMemo(() => renderReadingHtml(doc), [doc])
  const body = useRef<HTMLDivElement>(null)
  const [sentences, setSentences] = useState<Passage[]>([])
  const [cursor, setCursor] = useState(-1)

  // A keyboard user can press End as soon as the reading view appears.
  // Build the list before that first key instead of losing the input.
  useLayoutEffect(() => {
    if (body.current) setSentences(lineSentences(body.current))
  }, [rendered.html])

  // The share line, found by its words.
  useEffect(() => {
    const root = body.current
    if (!root) return
    const found = shareLine ? publishedSentence(doc, shareLine) : undefined
    markSentence(
      root,
      found?.startOffset ?? 0,
      found?.endOffset ?? 0,
      'share-line'
    )
  }, [doc, shareLine])

  // The keyboard's place, drawn as a chosen line.
  useEffect(() => {
    const root = body.current
    if (!root) return
    const at = sentences[cursor]
    markSentence(root, at?.startOffset ?? 0, at?.endOffset ?? 0, 'chosen')
  }, [sentences, cursor])

  const choose = (passage: Passage | undefined) => {
    if (!passage) return
    onChoose(chooseSentence(doc, passage))
  }

  // A tap chooses what a reader's tap there would choose: the reader's own
  // rule (choosePassage), never one of Read it's own.
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const root = body.current
    if (!root) return
    const point = caretAt(document, event.clientX, event.clientY)
    if (!point) return
    choose(choosePassage(root, point) ?? undefined)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!sentences.length) return
    const last = sentences.length - 1
    let next = cursor
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight')
      next = Math.min(last, cursor + 1)
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft')
      next = Math.max(0, cursor - 1)
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = last
    else if ((event.key === 'Enter' || event.key === ' ') && cursor >= 0) {
      event.preventDefault()
      choose(sentences[cursor])
      return
    } else return
    event.preventDefault()
    setCursor(next)
  }

  return (
    <div className="qt-write__read-it">
      <p className="qt-write__read-hint" id="read-it-hint">
        Reading it as a reader. Tap a sentence to make it the share line.
      </p>
      <h1 className="qt-write__read-title">{title.trim() || 'Untitled'}</h1>
      {rendered.html ? (
        // The system's Prose as a plain element: the body is the reading
        // renderer's HTML (sanitised and escaped). One keyboard stop.
        // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
        <div
          ref={body}
          className="qt-prose qt-write__read-body"
          data-variant="read"
          data-lead-in=""
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the body is the keyboard surface for choosing a sentence
          tabIndex={0}
          role="document"
          aria-label="Your article as a reader sees it"
          aria-describedby="read-it-hint"
          onClick={onClick}
          onKeyDown={onKeyDown}
          dangerouslySetInnerHTML={{ __html: rendered.html }}
        />
      ) : (
        <Notice tone="info">
          {notShownBecause(
            title,
            doc,
            'unavailable' in rendered ? rendered.unavailable : 'invalid'
          )}
        </Notice>
      )}
      <p className="qt-visually-hidden" aria-live="polite">
        {cursor >= 0 && sentences[cursor]
          ? `Sentence ${cursor + 1} of ${sentences.length}: ${sentences[cursor]!.text}`
          : ''}
      </p>
    </div>
  )
}
