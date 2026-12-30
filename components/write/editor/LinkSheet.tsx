'use client'

import { useState, type FormEvent } from 'react'
import { Button } from '@/system/components/Button'
import { Sheet } from '@/system/components/Sheet'
import { TextField } from '@/system/components/TextField'
import { safeLinkHref } from '@/lib/tiptap/sanitizeReadingDoc'
import { EditorCover } from './EditorCover'

/**
 * Add a link: an address readers can follow (a web page, an email
 * address, or a page on Quilltip). Anything else is refused with the
 * reason, before it reaches the draft.
 */
export function LinkSheet({
  open,
  current,
  covered = false,
  stored = true,
  onClose,
  onLink,
  onUnlink,
}: {
  open: boolean
  current: string | null
  covered?: boolean
  stored?: boolean
  onClose: () => void
  onLink: (href: string) => void
  onUnlink: () => void
}) {
  const [value, setValue] = useState(current ?? '')
  const [error, setError] = useState<string | null>(null)
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (covered) return
    const raw = value.trim()
    const withScheme =
      raw &&
      !/^[a-z][a-z0-9+.-]*:/i.test(raw) &&
      !raw.startsWith('/') &&
      !raw.startsWith('#')
        ? raw.includes('@') && !raw.includes('/')
          ? `mailto:${raw}`
          : `https://${raw}`
        : raw
    const href = safeLinkHref(withScheme)
    if (!href) {
      setError(
        'Use a web address (https://…), an email address, or a page on Quilltip (/…).'
      )
      return
    }
    setError(null)
    onLink(href)
  }
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={current ? 'Change the link' : 'Add a link'}
    >
      <EditorCover covered={covered} stored={stored} inSheet>
        <form className="qt-write__link-form" onSubmit={submit} noValidate>
          <TextField
            label="Link address"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            error={error}
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            data-autofocus=""
          />
          <div className="qt-write__link-actions">
            <Button type="submit" variant="primary" block>
              {current ? 'Change link' : 'Add link'}
            </Button>
            {current ? (
              <Button variant="quiet" block onClick={onUnlink}>
                Remove link
              </Button>
            ) : null}
          </div>
        </form>
      </EditorCover>
    </Sheet>
  )
}
