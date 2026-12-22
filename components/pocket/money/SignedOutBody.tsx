import { Button } from '@/system/components/Button'
import { Spinner } from '@/system/components/Spinner'
import type { SentBefore } from '@/hooks/addMoney/useSentRequest'
import { SIGNED_OUT_UNSENT, SIGN_IN_FOR_BALANCE } from '../copy'
import { SignInBody } from './SignInBody'

/**
 * What a sheet of the balance says once its reader signed out. It names no
 * amount and no wallet, and says that nothing was sent only where that is
 * certain. A request that was sent is followed by its own hash: that needs
 * no sign-in.
 */
export function SignedOutBody({
  sent,
  ended = SIGN_IN_FOR_BALANCE,
  close,
}: {
  sent: SentBefore
  ended?: string
  close: () => void
}) {
  if (sent === 'waiting')
    return (
      <>
        <p className="qt-add__body qt-add__status" role="status">
          <Spinner /> Waiting for Stellar testnet to confirm.
        </p>
        <Button variant="secondary" block onClick={close}>
          Close
        </Button>
      </>
    )
  return (
    <SignInBody close={close}>
      {sent === 'no'
        ? SIGNED_OUT_UNSENT
        : sent === 'confirmed'
          ? `Stellar testnet confirmed it. ${SIGN_IN_FOR_BALANCE}`
          : ended}
    </SignInBody>
  )
}
