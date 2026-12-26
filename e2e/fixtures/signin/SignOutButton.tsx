import { useSignOut } from '../../../hooks/auth/useSignOut'

// Stands in for the You surface's sign-out row: one that ended on this
// device only goes on to the sign-in page (shell/signOut/SignOutControl.tsx).
export function SignOutButton() {
  const signOut = useSignOut()
  return (
    <button
      type="button"
      className="qt-button"
      data-variant="secondary"
      data-fixture="sign-out"
      onClick={() =>
        void signOut().then((outcome) => {
          if (outcome === 'this-device') window.location.replace('/signin')
        })
      }
    >
      <span className="qt-button__label">Sign out</span>
    </button>
  )
}
