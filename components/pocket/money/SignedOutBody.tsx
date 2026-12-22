import { Button } from '@/system/components/Button'
import { Spinner } from '@/system/components/Spinner'
import type { Followed } from '@/lib/addMoney/requestReader'
import { SIGNED_OUT_BALANCE, SIGNED_OUT_CONFIRMED } from '../copy'
import { SignInBody } from './SignInBody'

/**
 * What a sheet of the balance says once its reader signed out: no amount, no
 * wallet, and no word of whether something was sent. A request this sheet
 * sent is `followed` by its own hash: that needs no sign-in.
 */
export function SignedOutBody({
  followed = null,
  close,
}: {
  followed?: Followed
  close: () => void
}) {
  if (followed === 'waiting')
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
      {followed ? SIGNED_OUT_CONFIRMED : SIGNED_OUT_BALANCE}
    </SignInBody>
  )
}
