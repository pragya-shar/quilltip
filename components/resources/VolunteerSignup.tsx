import { Button } from '@/system/components/Button'
import { TextField } from '@/system/components/TextField'
import { ResourceAnchor } from './ResourceAnchor'
import { VolunteerForm } from './VolunteerForm'
import './volunteer.css'

export function VolunteerSignup() {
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

      <VolunteerForm>
        <fieldset>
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
        <fieldset>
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
          />
          Quilltip can email me about this study only.
        </label>

        <Button type="submit" variant="primary">
          Volunteer
        </Button>
      </VolunteerForm>
      <p>
        To volunteer by email, tell us whether you’d like to read or write,
        whether you use Safari on iPhone or Chrome on Android, and that we may
        contact you about this study.
      </p>
      <p className="qt-resource__action">
        Contact us at{' '}
        <ResourceAnchor
          link={{
            label: 'support@quilltip.me',
            href: 'mailto:support@quilltip.me',
          }}
        />
      </p>
    </section>
  )
}
