import { api } from '@/convex/_generated/api'
import { publicQuery } from '@/lib/seo/publicQuery'

/** How long the /signin page waits for the passkey switch. */
export const REGISTRATION_READ_MS = 800

/**
 * Whether passkeys can be made here, read on the server before /signin's
 * first paint, so the form has its final order from the start. Anything but
 * a `true` answer in time (slow, unreachable, a backend without the
 * function, any other answer) counts as closed: the email form leads.
 */
export async function readPasskeyRegistration(): Promise<boolean> {
  try {
    return (
      (await publicQuery(
        REGISTRATION_READ_MS,
        api.passkeys.registrationIsOpen,
        {}
      )) === true
    )
  } catch {
    return false
  }
}
