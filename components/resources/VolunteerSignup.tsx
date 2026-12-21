'use client'

import { useMutation } from 'convex/react'
import { ConvexError } from 'convex/values'
import {
  type FormEvent,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { api } from '@/convex/_generated/api'
import { Button } from '@/system/components/Button'
import { TextField } from '@/system/components/TextField'
import './volunteer.css'

const subscribe = () => () => {}

export function VolunteerSignup() {
  const ready = useSyncExternalStore(
    subscribe,
    () => true,
    () => false
  )
  const volunteer = useMutation(api.waitlist.volunteer)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const receipt = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (done) receipt.current?.focus()
  }, [done])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    const data = new FormData(event.currentTarget)
    const role = data.get('role')
    const device = data.get('device')
    if (
      (role !== 'reader' && role !== 'writer') ||
      (device !== 'iphone' && device !== 'android') ||
      data.get('consent') !== 'pilot-contact-v1'
    ) {
      setError('Choose a role and phone, then confirm we can email you.')
      return
    }
    setPending(true)
    setError('')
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
      setError(
        cause instanceof ConvexError && typeof cause.data === 'string'
          ? cause.data
          : 'We couldn’t save your interest. Please try again or email support@quilltip.me.'
      )
    } finally {
      setPending(false)
    }
  }

  return (
    <section id="volunteer" aria-labelledby="volunteer-title">
      <h2 id="volunteer-title">Help us improve Quilltip</h2>
      <p>
        Spend 15–25 minutes reading or writing on your phone and tell us how it
        feels. Reading is free. Writers publish a short original article in
        public with permanent storage off.
      </p>
      <p>
        We use Stellar testnet. Practice funds have no cash value. You never
        need to pay or share a password, key or recovery phrase.
      </p>
      <p>
        We keep your email, role, phone type and permission private for up to 90
        days to arrange the study. We’ll ask separately before you take part.
        You can stop or ask us to delete your signup at any time.
      </p>
      {done ? (
        <p ref={receipt} tabIndex={-1} role="status">
          Thanks for volunteering. If there’s a match, we’ll email you. Signing
          up twice won’t change your first choices.
        </p>
      ) : ready ? (
        <form
          className="qt-volunteer"
          method="post"
          aria-label="Volunteer signup"
          onSubmit={submit}
          aria-busy={pending}
        >
          <fieldset disabled={pending}>
            <legend>I’d like to</legend>
            <label>
              <input type="radio" name="role" value="reader" required />
              Read
            </label>
            <label>
              <input type="radio" name="role" value="writer" required />
              Write
            </label>
          </fieldset>
          <fieldset disabled={pending}>
            <legend>I’ll use</legend>
            <label>
              <input type="radio" name="device" value="iphone" required />
              iPhone with Safari
            </label>
            <label>
              <input type="radio" name="device" value="android" required />
              Android with Chrome
            </label>
          </fieldset>
          <TextField
            type="email"
            name="email"
            label="Email address"
            required
            autoComplete="email"
            maxLength={254}
            disabled={pending}
          />
          <input
            hidden
            type="text"
            name="website"
            tabIndex={-1}
            autoComplete="off"
          />
          <label>
            <input
              type="checkbox"
              required
              name="consent"
              value="pilot-contact-v1"
              disabled={pending}
            />
            Quilltip can email me about this study only.
          </label>
          {error && <p role="alert">{error}</p>}
          <Button type="submit" loading={pending} variant="primary">
            Volunteer
          </Button>
        </form>
      ) : (
        <noscript>
          To volunteer by email, tell us whether you’d like to read or write,
          whether you use Safari on iPhone or Chrome on Android, and that we may
          contact you about this study.
        </noscript>
      )}
      <p className="qt-resource__action">
        Questions or changes?{' '}
        <a href="mailto:support@quilltip.me">support@quilltip.me</a>
      </p>
    </section>
  )
}
