import Form from 'next/form'
import { IconButton } from '@/system/components/IconButton'
import { CloseIcon, SearchIcon } from '@/system/icons'
import { Icon } from '@/system/components/Icon'
import { QUERY_MAX } from './query'

/**
 * The search field: a plain GET form to /search, so it works with no
 * script; with one, Next.js navigates in the app. Enter submits. The query
 * goes into the field as its value (React escapes it) and nowhere else.
 */
export function SearchForm({ q }: { q: string }) {
  return (
    <Form action="/search" role="search" className="qt-search__form">
      <label className="qt-search__field">
        <Icon icon={SearchIcon} size={20} />
        <span className="qt-visually-hidden">Search articles</span>
        <input
          type="search"
          name="q"
          defaultValue={q}
          maxLength={QUERY_MAX}
          placeholder="Articles by title or a word"
          autoComplete="off"
          enterKeyHint="search"
        />
      </label>
      {q ? (
        <IconButton icon={CloseIcon} label="Clear search" href="/search" />
      ) : null}
      <button type="submit" className="qt-search__submit">
        Search
      </button>
    </Form>
  )
}
