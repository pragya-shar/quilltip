import type { ReactNode } from 'react'
import { Button } from '@/system/components/Button'
import { SignInBackButton } from '../SignInBackButton'

/** One line, a way to sign in and come back, and Close. */
export function SignInBody({
  children,
  close,
}: {
  children: ReactNode
  close: () => void
}) {
  return (
    <>
      <p className="qt-add__body" role="status">
        {children}
      </p>
      <div className="qt-add__actions">
        <SignInBackButton inSheet />
        <Button variant="quiet" block onClick={close}>
          Close
        </Button>
      </div>
    </>
  )
}
