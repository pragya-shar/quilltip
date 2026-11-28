'use client'

import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { flushSync } from 'react-dom'
import { Button } from '@/system/components/Button'
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_MAX,
  feedbackMessageError,
  useSendFeedback,
  type FeedbackCategory,
} from '@/hooks/feedback/useSendFeedback'

/**
 * Feedback to the people building Quilltip: what it is about, and the
 * message. The message's error shows after a send, with focus on the
 * field; Ctrl or ⌘ + Enter sends. Sent, it says so and takes focus.
 */
export function FeedbackForm({ pagePath }: { pagePath?: string }) {
  const send = useSendFeedback()
  const [category, setCategory] = useState<FeedbackCategory>('bug')
  const [message, setMessage] = useState('')
  const [messageError, setMessageError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState(false)
  const field = useRef<HTMLTextAreaElement>(null)
  const thanks = useRef<HTMLHeadingElement>(null)
  const id = useId()

  useEffect(() => {
    if (sent) thanks.current?.focus()
  }, [sent])

  async function submit(event?: FormEvent) {
    event?.preventDefault()
    if (sending) return
    const error = feedbackMessageError(message)
    // The error is in place before focus moves, so it is read with the field.
    flushSync(() => setMessageError(error))
    if (error) {
      field.current?.focus()
      return
    }
    setSending(true)
    setFormError(null)
    const result = await send(category, message, pagePath)
    setSending(false)
    if (!result.ok) {
      setFormError(result.message)
      return
    }
    setMessage('')
    setSent(true)
  }

  if (sent)
    return (
      <div className="qt-you__form" role="status">
        {/* The system heading's look, with focus for the announcement. */}
        <h3
          ref={thanks}
          tabIndex={-1}
          className="qt-heading"
          data-variant="title"
        >
          Thanks. We read every message.
        </h3>
        <p className="qt-you__plain">
          We can’t reply to each one, but your note goes straight to the people
          building Quilltip.
        </p>
        <Button variant="secondary" onClick={() => setSent(false)}>
          Send more feedback
        </Button>
      </div>
    )

  const hintId = `${id}-hint`
  const errorId = `${id}-error`
  return (
    <form
      className="qt-you__form"
      noValidate
      aria-busy={sending}
      onSubmit={(event) => void submit(event)}
    >
      {formError ? (
        <p className="qt-field__error" role="alert">
          {formError}
        </p>
      ) : null}
      <fieldset className="qt-you__choices">
        <legend className="qt-field__label">What is it about?</legend>
        {FEEDBACK_CATEGORIES.map((option) => (
          <label key={option.value} className="qt-you__choice">
            <input
              type="radio"
              name={`${id}-category`}
              value={option.value}
              checked={category === option.value}
              onChange={() => setCategory(option.value)}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </fieldset>
      <div className="qt-field" data-invalid={messageError ? '' : undefined}>
        <label className="qt-field__label" htmlFor={`${id}-message`}>
          Tell us more
        </label>
        <div className="qt-field__control qt-you__area">
          <textarea
            ref={field}
            id={`${id}-message`}
            className="qt-field__input"
            rows={6}
            maxLength={FEEDBACK_MAX}
            value={message}
            aria-invalid={messageError ? true : undefined}
            aria-describedby={messageError ? `${hintId} ${errorId}` : hintId}
            onChange={(event) => {
              setMessage(event.target.value)
              if (messageError)
                setMessageError(feedbackMessageError(event.target.value))
            }}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                event.preventDefault()
                void submit()
              }
            }}
          />
        </div>
        {messageError ? (
          <p id={errorId} className="qt-field__error">
            {messageError}
          </p>
        ) : null}
        <p id={hintId} className="qt-field__hint qt-you__hint">
          <span>
            Leave out passwords, wallet secret keys and other private details.
          </span>
          <span aria-hidden="true">
            {message.length.toLocaleString('en-US')} /{' '}
            {FEEDBACK_MAX.toLocaleString('en-US')}
          </span>
        </p>
      </div>
      <Button type="submit" variant="primary" block loading={sending}>
        Send feedback
      </Button>
    </form>
  )
}
