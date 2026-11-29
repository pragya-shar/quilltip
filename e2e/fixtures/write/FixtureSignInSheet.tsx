import { useEffect, useMemo } from 'react'
import { Button } from '../../../system/components/Button'
import { parseIntent, saveIntent } from '../../../lib/auth/intent'
import { markIntentSignedIn } from '../../../lib/auth/intentStore'
import { Sheet } from '../../../system/components/Sheet'
import type { SheetComponentProps } from '../../../shell/sheetRegistry'
import { signInAs } from './convex-react'

/** A stand-in sign-in sheet: signs in as the fixture's existing writer,
 * or makes a new account (the fixture's newcomer).
 * It keeps what it was opened with, for the tests: the sign-in package
 * takes only intents its own builders made. As the real sheet does, it
 * keeps the intent while open and marks it once the sign-in succeeds, so
 * the page takes it back (`useResumedIntent`). */
export function FixtureSignInSheet({
  open,
  onClose,
  props,
}: SheetComponentProps) {
  if (open)
    (window as unknown as { __signInProps: unknown }).__signInProps = props
  const intent = useMemo(
    () => parseIntent((props as { intent?: unknown } | null)?.intent),
    [props]
  )
  useEffect(() => {
    if (open && intent) saveIntent(intent)
  }, [open, intent])
  return (
    <Sheet open={open} onClose={onClose} title="Publish on Quilltip">
      <p>A stand-in for the fixture.</p>
      <Button
        variant="primary"
        block
        onClick={() => {
          markIntentSignedIn()
          signInAs('u1')
          onClose()
        }}
      >
        Sign in as Kim
      </Button>
      {/* A new account made in this tab: no name and no chosen link yet. */}
      <Button
        variant="secondary"
        block
        onClick={() => {
          markIntentSignedIn()
          signInAs('u5')
          onClose()
        }}
      >
        Create an account
      </Button>
    </Sheet>
  )
}
