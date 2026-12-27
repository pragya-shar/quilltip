'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { ReadingUnavailable } from '@/system/components/ReadingUnavailable'
import { FindBoundary } from './FindBoundary'
import { LiveFind } from './LiveFind'
import { SearchForm } from './SearchForm'
import { SearchResults } from './SearchResults'
import { normalizeQuery, searchHref } from './query'
import type { SearchData, SearchFound } from './types'

/** How long typing must pause before the query is sent, in ms: longer on
 * a touch screen, where keys come slower, so a word is one call, not one
 * per letter. */
export const SETTLE_MS = { fine: 80, touch: 120 } as const
/** The fewest characters typing sends; Enter sends any query. */
export const SEARCH_MIN_CHARS = 2

const settleMs = () =>
  typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches
    ? SETTLE_MS.touch
    : SETTLE_MS.fine

/**
 * The field and what it finds. The server draws the first results for the
 * query in the address; after that, results follow the text as it is
 * typed. The last results stay on the screen until the next ones arrive,
 * so nothing blinks, and the address keeps the query (replaced, so Back
 * leaves the page).
 */
export function SearchLive({ initial }: { initial: SearchData }) {
  const first = initial.status === 'empty' ? '' : initial.q
  const [text, setText] = useState(first)
  const [settled, setSettled] = useState(first)
  const [shown, setShown] = useState<SearchData>(initial)
  // The live search runs only in the browser: the server drew the first
  // results already.
  const [live, setLive] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const current = useRef(settled)
  current.current = settled

  // Back to this page: the address keeps the query (replaced as it was
  // typed), the page drawn for the entry may not. The field takes it again.
  // An empty field on arrival waits for typing; on a touch screen focus
  // outside a tap opens no keyboard, so the field waits for the tap.
  useEffect(() => {
    setLive(true)
    const kept = normalizeQuery(
      new URLSearchParams(location.search).get('q') ?? ''
    )
    if (!first && kept) {
      setText(kept)
      setSettled(kept)
      return
    }
    // Any fine pointer (a mouse, or an iPad's trackpad keyboard) means
    // typing can start at once; a touch-only screen waits for the tap.
    if (!first && matchMedia('(any-pointer: fine)').matches)
      input.current?.focus({ preventScroll: true })
  }, [first])

  useEffect(() => {
    const q = normalizeQuery(text)
    // The query already shown (the address's, on arrival) stays, whatever
    // its length: only typing is held to the minimum.
    if (q === current.current) return
    if (Array.from(q).length < SEARCH_MIN_CHARS) {
      setSettled('')
      return
    }
    const wait = setTimeout(() => setSettled(q), settleMs())
    return () => clearTimeout(wait)
  }, [text])

  useEffect(() => {
    if (!settled) setShown({ status: 'empty' })
    const href = searchHref(settled)
    if (location.pathname + location.search !== href)
      history.replaceState(history.state, '', href)
  }, [settled])

  const onFound = useCallback((q: string, found: SearchFound) => {
    if (q === current.current) setShown({ status: 'ready', q, found })
  }, [])
  const onError = useCallback(
    () => setShown({ status: 'unreachable', q: current.current }),
    []
  )

  const waiting =
    !!settled &&
    !(shown.status !== 'empty' && shown.q === settled) &&
    shown.status !== 'unreachable'

  return (
    <>
      <SearchForm
        text={text}
        onText={setText}
        inputRef={input}
        onSubmit={() => {
          setSettled(normalizeQuery(text))
          input.current?.blur()
        }}
        onClear={() => {
          setText('')
          input.current?.focus()
        }}
      />
      {live && settled ? (
        <FindBoundary key={settled} onError={onError}>
          <LiveFind q={settled} onFound={onFound} />
        </FindBoundary>
      ) : null}
      <div className="qt-search__results" aria-busy={waiting || undefined}>
        {shown.status === 'empty' ? (
          <p className="qt-search__hint">Find a writer or an article.</p>
        ) : shown.status === 'unreachable' ? (
          <ReadingUnavailable
            what="Search"
            retryHref={searchHref(shown.q)}
            headingLevel={2}
          />
        ) : (
          <SearchResults q={shown.q} found={shown.found} />
        )}
      </div>
      <p className="qt-visually-hidden" role="status">
        {shown.status === 'ready'
          ? `${countOf(shown.found)} for “${shown.q}”`
          : shown.status === 'unreachable'
            ? 'Search is unavailable'
            : ''}
      </p>
    </>
  )
}

function countOf({ writers, articles, library = [], incomplete }: SearchFound) {
  const parts = [
    writers.length
      ? `${writers.length} writer${writers.length > 1 ? 's' : ''}`
      : '',
    articles.length
      ? `${articles.length} article${articles.length > 1 ? 's' : ''}`
      : '',
    library.length
      ? `${library.length} Library text${library.length > 1 ? 's' : ''}`
      : '',
  ].filter(Boolean)
  if (parts.length) return parts.join(', ')
  return incomplete ? 'Search is not ready yet' : 'Nothing found'
}
