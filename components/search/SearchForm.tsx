'use client'

import Form from 'next/form'
import type { Ref } from 'react'
import { Icon } from '@/system/components/Icon'
import { IconButton } from '@/system/components/IconButton'
import { CloseIcon, SearchIcon } from '@/system/icons'
import { QUERY_MAX } from './query'

/**
 * The search field. Results follow the text as it is typed; Enter (or the
 * keyboard's search key) settles the query and puts the keyboard away.
 * With no script it is a plain GET form to /search, sent by Enter. The
 * query goes into the field as its value and nowhere else.
 */
export function SearchForm({
  text,
  onText,
  onSubmit,
  onClear,
  inputRef,
}: {
  text: string
  onText: (text: string) => void
  onSubmit: () => void
  onClear: () => void
  inputRef: Ref<HTMLInputElement>
}) {
  return (
    <Form
      action="/search"
      role="search"
      className="qt-search__form"
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      <label className="qt-search__field">
        <Icon icon={SearchIcon} size={20} />
        <span className="qt-visually-hidden">Search writers and articles</span>
        <input
          ref={inputRef}
          type="search"
          name="q"
          value={text}
          onChange={(event) => onText(event.target.value)}
          maxLength={QUERY_MAX}
          placeholder="Writers and articles"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="search"
          onFocus={(event) => showAfterKeyboard(event.currentTarget)}
        />
      </label>
      {text ? (
        <IconButton
          icon={CloseIcon}
          label="Clear search"
          type="button"
          onClick={onClear}
        />
      ) : null}
    </Form>
  )
}

/**
 * After the keyboard closes, iOS leaves the page where it scrolled to show
 * the field. On a short screen (a phone on its side) that is above the
 * back row, out of view; the field comes back into view, under the row.
 * With the keyboard up the visible strip can be a few pixels tall, so the
 * field's position cannot say whether the reader still sees it; the reader
 * can. The field comes back unless the reader scrolled between focusing it
 * and the keyboard closing: a reader who scrolled the results stays where
 * they are. Starts when the field takes focus.
 */
function showAfterKeyboard(input: HTMLInputElement) {
  const form = input.form
  const viewport = window.visualViewport
  if (!form || !viewport) return
  let scrolled = false
  const scroll = () => {
    scrolled = true
  }
  const stop = () => {
    removeEventListener('touchmove', scroll)
    removeEventListener('wheel', scroll)
  }
  addEventListener('touchmove', scroll, { passive: true })
  addEventListener('wheel', scroll, { passive: true })
  input.addEventListener(
    'blur',
    () => {
      if (scrolled) return stop()
      const check = () => {
        viewport.removeEventListener('resize', check)
        clearTimeout(late)
        requestAnimationFrame(() => {
          stop()
          if (scrolled || form.contains(document.activeElement)) return
          const clear = parseFloat(
            getComputedStyle(document.documentElement).scrollPaddingTop
          )
          if (form.getBoundingClientRect().top < (clear || 0))
            form.scrollIntoView({ block: 'start' })
        })
      }
      viewport.addEventListener('resize', check)
      const late = setTimeout(check, 600)
    },
    { once: true }
  )
}
