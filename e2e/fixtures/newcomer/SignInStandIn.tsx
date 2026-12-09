import type { SheetBodyProps } from '../../../shell/sheets/types'
import { showToast } from '../../../system/toast'
import { afterSignInSheet } from '../../../components/signin/afterSignInSheet'
import { ACCOUNT, session } from './session'

// The sign-in sheet's body in this fixture (the real one needs Convex
// Auth): it shows which form it opened with and signs in on a press, so a
// test can follow "I have an account" and "Create an account, then link a Stellar wallet".
// It makes no passkey prompt; the real sign-in's is one.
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
          const notices = await runAfterSignIn(undefined, { user: ACCOUNT })
          close()
          // As the sign-in form: each step's sentence once the sheet is gone.
          afterSignInSheet(() => {
            for (const title of notices) showToast({ title, tone: 'done' })
          })
        }}
      >
        Finish signing in
      </button>
    </div>
  )
}
