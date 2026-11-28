import type { SheetBodyProps } from '../../../shell/sheets/types'
import { session } from './session'

// The sign-in sheet's body in this fixture (the real one needs Convex
// Auth): it shows which form it opened with and signs in on a press, so a
// test can follow "I have an account" and "Use a Stellar wallet instead".
export default function SignInStandIn({
  props,
  close,
}: SheetBodyProps<{ intent?: unknown; mode?: string } | null>) {
  return (
    <div data-fixture="sign-in" data-mode={props?.mode ?? 'default'}>
      <p>Sign-in stand-in ({props?.mode ?? 'default'})</p>
      <button
        type="button"
        className="qt-button"
        data-variant="primary"
        onClick={async () => {
          session.signIn()
          const { runAfterSignIn } =
            await import('../../../lib/auth/afterSignIn')
          await runAfterSignIn()
          close()
        }}
      >
        Finish signing in
      </button>
    </div>
  )
}
