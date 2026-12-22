import { Button } from '@/system/components/Button'
import { Spinner } from '@/system/components/Spinner'
import { SIGNED_OUT_EARNINGS, SIGN_IN_FOR_WITHDRAWAL } from '../copy'
import { SignInBody } from './SignInBody'

/** Whether the writer the sheet belongs to is here: `checking` while the
 * page does not know (a sign-in being renewed, or no connection). */
export type Here = 'here' | 'checking' | 'signed-out'

/**
 * What an earnings withdrawal says while its writer is not known to be
 * signed in here: no amount and no wallet. That they are signed out is said
 * only once the page knows it. `sent`: Quilltip has their withdrawal; what
 * became of it is not said.
 */
export function AwayBody({
  who,
  sent = false,
  close,
}: {
  who: Exclude<Here, 'here'>
  sent?: boolean
  close: () => void
}) {
  if (who === 'checking')
    return (
      <>
        <p className="qt-add__body qt-add__status" role="status">
          <Spinner /> Checking your sign-in.
        </p>
        <Button variant="secondary" block onClick={close}>
          Close
        </Button>
      </>
    )
  return (
    <SignInBody close={close}>
      {sent ? SIGN_IN_FOR_WITHDRAWAL : SIGNED_OUT_EARNINGS}
    </SignInBody>
  )
}
