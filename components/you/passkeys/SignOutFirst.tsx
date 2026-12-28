import { SignOutControl } from '@/shell/signOut/SignOutControl'
import { SIGN_IN_PATH } from '@/shell/navigation'
import { YOU_PATH } from '../sheetIds'
import type { PasskeysSource } from './source'

const BACK_TO_YOU = `${SIGN_IN_PATH}?returnTo=${encodeURIComponent(YOU_PATH)}`

/** Out of this session and to the sign-in page. From there the way back is to
 * You, where these passkeys, and a removal that is open, are one press away.
 * The sign-in form over the page is no way there: it signs in nobody who is
 * signed in. */
export function SignOutFirst({
  source,
  onLeave,
}: {
  source: PasskeysSource
  /** The session is about to end. */
  onLeave: () => void
}) {
  const signOut = source.useSignOut()
  return (
    <SignOutControl
      signOut={() => {
        onLeave()
        return signOut()
      }}
      signedOutTo={BACK_TO_YOU}
    />
  )
}
