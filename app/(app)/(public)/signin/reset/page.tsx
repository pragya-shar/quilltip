import type { Metadata } from 'next'
import { Heading } from '@/system/components/Heading'
import { PushedHeader } from '@/shell/PushedHeader'
import { PushedScreen } from '@/shell/PushedScreen'
import { ResetPassword } from '@/components/signin/ResetPassword'

export const metadata: Metadata = {
  title: 'Choose a new password',
  // Opened from an emailed link that carries a code: send no referrer.
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

/** With no script a reset cannot run: hide the form and say so. */
const NO_SCRIPT_STYLE = '.qt-signin-page__live{display:none}'

/**
 * Reset a password with an emailed code. Older reset links (/reset-password
 * and /forgot-password) redirect here; the code stays in the fragment.
 */
export default function ResetRoute() {
  return (
    <PushedScreen>
      <PushedHeader fallbackHref="/signin" backLabel="Back to sign in" />
      <div className="qt-page qt-signin-page">
        <Heading level={1} variant="title">
          Choose a new password
        </Heading>
        <noscript>
          <style>{NO_SCRIPT_STYLE}</style>
          <div className="qt-signin-page__noscript">
            <p className="qt-signin__switch">
              Resetting a password needs JavaScript, which is off in this
              browser. Turn it on and reload this page.
            </p>
          </div>
        </noscript>
        <div className="qt-signin-page__live">
          <ResetPassword />
        </div>
      </div>
    </PushedScreen>
  )
}
