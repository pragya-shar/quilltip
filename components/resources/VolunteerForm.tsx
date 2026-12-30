'use client'

import { useMutation } from 'convex/react'
import { ConvexError } from 'convex/values'
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { api } from '@/lib/convex/api'

const subscribe = () => () => {}

const MAIL = 'support@quilltip.me'

/** A sentence of the form, ours or the server's: the address in it opens the
 * mail app. */
function withMail(sentence: string): ReactNode {
  const [before, after] = sentence.split(MAIL)
  if (after === undefined) return sentence
  return (
    <>
      {before}
      <a href={`mailto:${MAIL}`}>{MAIL}</a>
      {after}
    </>
  )
}

// Render the controls in the initial page to reserve their space. Until
// hydration the fieldset is inert and the email alternative is visible.
export function VolunteerForm({ children }: { children: ReactNode }) {
  const ready = useSyncExternalStore(
    subscribe,
    () => true,
    () => false
  )
  const volunteer = useMutation(api.waitlist.volunteer)
  const [pending, setPending] = useState(false)
  const [slow, setSlow] = useState(false)
  const [error, setError] = useState<{ message: string } | null>(null)
  const [done, setDone] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const outcome = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (!pending) return
    // A disconnected mutation can still succeed on reconnect.
    const timer = setTimeout(() => setSlow(true), 15_000)
    return () => clearTimeout(timer)
  }, [pending])
  useEffect(() => {
    if (!done && !error && !slow) return
    // Disabling the fieldset while saving takes focus from its controls. WebKit
    // still names the disabled control for a moment before the body. Safari on
    // a Mac focuses no pressed button: the focus is then on what the form
    // stands in, the page's main part. Someone who went on to another link
    // meanwhile keeps their place there: the words are in a region that a
    // screen reader says by itself.
    const at = document.activeElement
    const words = outcome.current
    const here =
      !at ||
      at.matches(':disabled') ||
      at.contains(words) ||
      form.current?.contains(at) ||
      words?.contains(at)
    if (!here) return
    words?.focus()
    // Words that have the focus already are not brought into view by it, and
    // the form that stood over them is gone.
    words?.scrollIntoView({ block: 'nearest' })
  }, [done, error, slow])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!ready || pending) return
    const data = new FormData(event.currentTarget)
    const role = data.get('role')
    if (
      (role !== 'reader' && role !== 'writer') ||
      data.get('consent') !== 'pilot-contact-v1'
    ) {
      setError({
        message: 'Choose a role, then confirm we can email you.',
      })
      return
    }
    setPending(true)
    setError(null)
    try {
      await volunteer({
        email: String(data.get('email') ?? ''),
        role,
        // The study takes iPhones only, and the page says so.
        device: 'iphone',
        consent: 'pilot-contact-v1',
        website: String(data.get('website') ?? ''),
      })
      setDone(true)
    } catch (cause) {
      setError({
        message:
          cause instanceof ConvexError && typeof cause.data === 'string'
            ? cause.data
            : 'We couldn’t save your interest. Please try again or email support@quilltip.me.',
      })
    } finally {
      setPending(false)
      setSlow(false)
    }
  }

  // One region from the press to the thanks: new words in it are said, also to
  // someone whose focus is elsewhere.
  return (
    <>
      {done ? null : (
        <form
          ref={form}
          method="post"
          aria-label="Volunteer signup"
          onSubmit={submit}
        >
          <fieldset
            disabled={!ready || pending}
            aria-busy={pending}
            className="qt-volunteer"
          >
            {children}
          </fieldset>
          {error && (
            <p
              ref={outcome}
              tabIndex={-1}
              role="alert"
              className="qt-volunteer__outcome"
            >
              {withMail(error.message)}
            </p>
          )}
        </form>
      )}
      {(pending || done) && (
        <p
          ref={outcome}
          tabIndex={-1}
          role="status"
          className="qt-volunteer__outcome"
        >
          {done
            ? 'Thanks for volunteering. If there’s a match, we’ll email you. Signing up twice won’t change your first choices.'
            : slow
              ? withMail(`Still saving. If this doesn’t finish, email ${MAIL}.`)
              : 'Saving your interest…'}
        </p>
      )}
    </>
  )
}
