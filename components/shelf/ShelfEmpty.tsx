import { Button } from '@/system/components/Button'
import { EmptyState } from '@/system/components/EmptyState'
import { ShelfIcon } from '@/system/icons'

/** The Shelf with nothing on it yet. */
export function ShelfEmpty() {
  return (
    <EmptyState
      icon={ShelfIcon}
      title="Your shelf fills itself."
      body="Anything you start reading waits here at your sentence, with no account needed. Lines you keep and tip land here too."
      action={
        <Button href="/" variant="secondary">
          Find something to read
        </Button>
      }
    />
  )
}

/** Signed out: one sentence about signing in, below what the Shelf shows. */
export function SignedOutNote() {
  return (
    <p className="qt-shelf__signed-out">
      Your reading places are saved in this browser. Sign in to keep lines and
      see your tips.
    </p>
  )
}
