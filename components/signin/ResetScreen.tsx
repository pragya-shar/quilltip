'use client'

import { useState, type ReactNode } from 'react'
import { PushedHeader } from '@/shell/PushedHeader'
import { ResetPassword } from './ResetPassword'

/**
 * Coordinates the reset route's header with `ResetPassword`: once the reset
 * finishes, "Back to sign in" switches from client-side history navigation to
 * a full browser load of /signin so the sign-in page starts with a clean
 * client.
 */
export function ResetScreen({
  returnTo,
  backHref,
  children,
}: {
  returnTo: string
  backHref: string
  children: ReactNode
}) {
  const [finished, setFinished] = useState(false)
  return (
    <>
      <PushedHeader
        fallbackHref={backHref}
        backLabel="Back to sign in"
        fullLoad={finished}
      />
      <div className="qt-page qt-signin-page">
        {children}
        <div className="qt-signin-page__live">
          <ResetPassword
            returnTo={returnTo}
            onFinished={() => setFinished(true)}
          />
        </div>
      </div>
    </>
  )
}
