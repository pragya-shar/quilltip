import { Button } from '../../../system/components/Button'
import { Sheet } from '../../../system/components/Sheet'
import type { SheetComponentProps } from '../../../shell/sheetRegistry'
import { signInAs } from './convex-react'

/** A stand-in sign-in sheet: signs in as the fixture's existing writer. */
export function FixtureSignInSheet({ open, onClose }: SheetComponentProps) {
  return (
    <Sheet open={open} onClose={onClose} title="Publish on Quilltip">
      <p>A stand-in for the fixture.</p>
      <Button
        variant="primary"
        block
        onClick={() => {
          signInAs('u1')
          onClose()
        }}
      >
        Sign in as Kim
      </Button>
    </Sheet>
  )
}
