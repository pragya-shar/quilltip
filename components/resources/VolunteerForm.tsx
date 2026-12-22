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
  const outcome = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (!pending) return
    // A disconnected mutation can still succeed on reconnect.
    const timer = setTimeout(() => setSlow(true), 15_000)
    return () => clearTimeout(timer)
  }, [pending])
  useEffect(() => {
    // Disabling the fieldset while saving takes focus from its controls. WebKit
    // still names the disabled control for a moment before the body.
    const at = document.activeElement
    const lost = at === document.body || at?.matches(':disabled')
    if (done || error || (slow && lost)) outcome.current?.focus()
  }, [done, error, slow])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!ready || pending) return
    const data = new FormData(event.currentTarget)
    const role = data.get('role')
    const device = data.get('device')
    if (
      (role !== 'reader' && role !== 'writer') ||
      (device !== 'iphone' && device !== 'android') ||
      data.get('consent') !== 'pilot-contact-v1'
    ) {
      setError({
        message: 'Choose a role and phone, then confirm we can email you.',
      })
      return
    }
    setPending(true)
    setError(null)
    try {
      await volunteer({
        email: String(data.get('email') ?? ''),
        role,
        device,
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

  if (done)
    return (
      <p ref={outcome} tabIndex={-1} role="status">
        Thanks for volunteering. If there’s a match, we’ll email you. Signing up
        twice won’t change your first choices.
      </p>
    )
  return (
    <form method="post" aria-label="Volunteer signup" onSubmit={submit}>
      <fieldset
        disabled={!ready || pending}
        aria-busy={pending}
        className="qt-volunteer"
      >
        {children}
      </fieldset>
      {pending && (
        <p ref={outcome} tabIndex={-1} role="status">
          {slow
            ? 'Still saving. If this doesn’t finish, email support@quilltip.me.'
            : 'Saving your interest…'}
        </p>
      )}
      {error && (
        <p ref={outcome} tabIndex={-1} role="alert">
          {error.message}
        </p>
      )}
    </form>
  )
}
