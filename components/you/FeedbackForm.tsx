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
/** What a request to delete the account says, until the person edits it. */
export const DELETE_REQUEST_MESSAGE = 'Please delete my Quilltip account.'

/** Where feedback was sent from, stored with it: a deletion request is
 * marked by its own path, so the team can find every one. */
export const FEEDBACK_PAGE_PATH = '/you'
export const DELETE_REQUEST_PAGE_PATH = '/you/delete'

/** The page path stored with a message. */
export function feedbackPagePath(
  request: 'delete' | undefined,
  pagePath?: string
): string {
  return request === 'delete'
    ? DELETE_REQUEST_PAGE_PATH
    : (pagePath ?? FEEDBACK_PAGE_PATH)
}

export function FeedbackForm({
  pagePath,
  request,
}: {
  pagePath?: string
  /** Opened from Delete account: a deletion request from this account. */
  request?: 'delete'
}) {
  const send = useSendFeedback()
  const [category, setCategory] = useState<FeedbackCategory>(
    request === 'delete' ? 'other' : 'bug'
  )
  const [message, setMessage] = useState(
    request === 'delete' ? DELETE_REQUEST_MESSAGE : ''
  )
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
    const result = await send(
      category,
      message,
      feedbackPagePath(request, pagePath)
    )
    setSending(false)
    if (!result.ok) {
      setFormError(result.message)
      return
    }
    setMessage('')
    setSent(true)
  }

  if (sent && request === 'delete')
    return (
      <div className="qt-you__form" role="status">
        <h3
          ref={thanks}
          tabIndex={-1}
          className="qt-heading"
          data-variant="title"
        >
          Your request is saved.
        </h3>
        <p className="qt-you__plain">
          It is stored with this account for the Quilltip team. Your account
          stays as it is until they act on it.
        </p>
      </div>
    )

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
          Thanks. Your message is saved for the Quilltip team.
        </h3>
        <p className="qt-you__plain">We can’t reply to each one.</p>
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
        {request === 'delete' ? 'Send the request' : 'Send feedback'}
      </Button>
    </form>
  )
}
