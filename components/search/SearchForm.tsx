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
