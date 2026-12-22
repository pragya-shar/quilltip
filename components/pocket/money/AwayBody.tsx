import { Button } from '@/system/components/Button'
import { Spinner } from '@/system/components/Spinner'
import { SignInBackButton } from '../SignInBackButton'

/** Whether the writer the sheet belongs to is here: `checking` while the
 * page does not know (a sign-in being renewed, or no connection). */
export type Here = 'here' | 'checking' | 'signed-out'

/**
 * What an earnings withdrawal says while its writer is not known to be
 * signed in here: no amount and no wallet. That they are signed out is said
 * only once the page knows it. `sent`: a request of theirs is on its way,
 * so what became of it is not said.
 */
export function AwayBody({
  who,
  sent,
  close,
}: {
  who: Exclude<Here, 'here'>
  sent: boolean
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
    <>
      <p className="qt-add__body" role="status">
        {sent
          ? 'Sign in to see where this withdrawal stands.'
          : 'You are signed out, so nothing was sent. Sign in, then start again.'}
      </p>
      <div className="qt-add__actions">
        <SignInBackButton block />
        <Button variant="quiet" block onClick={close}>
          Close
        </Button>
      </div>
    </>
  )
}
