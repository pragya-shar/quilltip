import { useEffect } from 'react'
import { SignOutControl } from '@/shell/signOut/SignOutControl'
import { SIGN_IN_PATH } from '@/shell/navigation'
import { YOU_PATH } from '../sheetIds'
import type { PasskeysSource } from './source'

const BACK_TO_YOU = `${SIGN_IN_PATH}?returnTo=${encodeURIComponent(YOU_PATH)}`

/** `under-way`: from the press on, while a sign-out runs or asks. */
export type SignOutStands = 'none' | 'here' | 'under-way'

/** Out of this session and to the sign-in page. From there the way back is to
 * You, where these passkeys, and a removal that is open, are one press away.
 * The sign-in form over the page is no way there: it signs in nobody who is
 * signed in. */
export function SignOutFirst({
  source,
  onStands,
}: {
  source: PasskeysSource
  onStands: (stands: SignOutStands) => void
}) {
  // `onUnderWay` is told as the control comes, too.
  useEffect(() => () => onStands('none'), [onStands])
  return (
    <SignOutControl
      signOut={source.useSignOut()}
      signedOutTo={BACK_TO_YOU}
      onUnderWay={(underWay) => onStands(underWay ? 'under-way' : 'here')}
    />
  )
}
