'use client'

import { useEffect, useRef, useState } from 'react'
import {
  clearReadingPlaces,
  FINISHED_COOKIE,
  LEGACY_PROGRESS_KEY,
  OPENED_COOKIE,
  readingWasCleared,
  READING_PLACE_KEY,
} from '@/hooks/read/readingPlace'
import { clearVisits, VISITS_KEY } from '@/hooks/read/visit'
import { Button } from '@/system/components/Button'
import { SHELF_CHANGED } from './places'
import { forgetReadingUndo } from './undo'

// The last row can disappear long before the two cookies do. Check the
// actual keys, also after removal, without parsing or displaying their text.
function historyHere() {
  try {
    const hasRows = (value: string | null) => value !== null && value !== '[]'
    return (
      hasRows(localStorage.getItem(READING_PLACE_KEY)) ||
      hasRows(localStorage.getItem(LEGACY_PROGRESS_KEY)) ||
      hasRows(sessionStorage.getItem(VISITS_KEY)) ||
      document.cookie
        .split(';')
        .some((part) =>
          [OPENED_COOKIE, FINISHED_COOKIE].some((name) =>
            part.trim().startsWith(name + '=')
          )
        )
    )
  } catch {
    return undefined
  }
}

export function ClearHistory() {
  const [present, setPresent] = useState(false)
  const [step, setStep] = useState<'closed' | 'confirm' | 'cleared' | 'failed'>(
    'closed'
  )
  const trigger = useRef<HTMLButtonElement & HTMLAnchorElement>(null)
  const cancel = useRef<HTMLButtonElement & HTMLAnchorElement>(null)
  const message = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    const refresh = (event?: Event) => {
      if (event instanceof StorageEvent && readingWasCleared(event)) {
        forgetReadingUndo()
        clearVisits()
      }
      const stored = historyHere()
      setPresent(stored !== false)
      if (stored === false)
        setStep((previous) => (previous === 'confirm' ? 'closed' : previous))
      if (stored === true)
        setStep((previous) => (previous === 'cleared' ? 'closed' : previous))
    }
    refresh()
    window.addEventListener('storage', refresh)
    window.addEventListener('pageshow', refresh)
    window.addEventListener(SHELF_CHANGED, refresh)
    return () => {
      window.removeEventListener('storage', refresh)
      window.removeEventListener('pageshow', refresh)
      window.removeEventListener(SHELF_CHANGED, refresh)
    }
  }, [])
  function close() {
    setStep('closed')
    requestAnimationFrame(() => trigger.current?.focus())
  }
  function escape(event: React.KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== 'Escape') return
    event.stopPropagation()
    close()
  }
  function clear() {
    forgetReadingUndo()
    const reset = clearReadingPlaces()
    clearVisits()
    window.dispatchEvent(new Event(SHELF_CHANGED))
    setStep(reset && historyHere() === false ? 'cleared' : 'failed')
    requestAnimationFrame(() => message.current?.focus())
  }

  if (!present && step === 'closed') return null
  return (
    <div className="qt-shelf__privacy">
      {step === 'closed' ? (
        <Button
          ref={trigger}
          variant="quiet"
          onClick={() => {
            setStep('confirm')
            requestAnimationFrame(() => cancel.current?.focus())
          }}
        >
          Clear reading history
        </Button>
      ) : step === 'confirm' ? (
        <div role="group" aria-labelledby="shelf-forget">
          <p id="shelf-forget">
            Remove reading positions and both reading cookies from this browser?
          </p>
          <p>
            Today may show articles you’ve read. Your kept lines and tips stay.
            Open articles can save your place again.
          </p>
          <div className="qt-shelf__decide">
            <Button
              ref={cancel}
              onKeyDown={escape}
              variant="secondary"
              onClick={close}
            >
              Cancel
            </Button>
            <Button variant="danger" onKeyDown={escape} onClick={clear}>
              Clear history
            </Button>
          </div>
        </div>
      ) : (
        <>
          <p tabIndex={-1} ref={message} role="status">
            {step === 'cleared'
              ? 'Reading history cleared in this browser.'
              : 'Couldn’t confirm that everything cleared. Check this site’s data in your browser settings.'}
          </p>
          {step === 'failed' ? (
            <Button variant="quiet" onClick={clear}>
              Try again
            </Button>
          ) : null}
        </>
      )}
    </div>
  )
}
