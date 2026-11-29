import { useRef, useState } from 'react'
import { Button } from '../../../system/components/Button'
import { Notice } from '../../../system/components/Notice'
import { Sheet } from '../../../system/components/Sheet'
import {
  ADDRESS_CHANGE_REFUSAL,
  CONFIRM_LABEL,
  CONFIRMED,
  NOTHING_CHANGED,
  SIGN_IN_AGAIN,
  confirmItsYou,
  isSignInAgain,
} from '../../../shell/confirmYou'
import {
  registerSheet,
  type SheetComponentProps,
} from '../../../shell/sheetRegistry'
import { sheetStack } from '../../../shell/sheetStack'
import { fixtureAuth } from './fakeAuth'

// Stands in for a sheet that changes where earnings go (Add money, the
// editor's wallet): the change is refused on the session the page opened
// with, as the server refuses an older session, and allowed once a new
// sign-in was made. The confirm sheet opens over it and leaves it in
// place. `data-saves` counts saved changes.
const atLoad = fixtureAuth.signIns()
const CHANGE_SHEET = 'fixture-earnings'

function ChangeBody() {
  const change = useRef<HTMLButtonElement & HTMLAnchorElement>(null)
  const [refused, setRefused] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [saves, setSaves] = useState(0)
  const save = () => {
    try {
      if (fixtureAuth.signIns() === atLoad)
        throw Object.assign(new Error('Server Error'), { data: SIGN_IN_AGAIN })
      setSaves((n) => n + 1)
      setRefused(false)
      setNote('Saved.')
    } catch (error) {
      if (isSignInAgain(error)) {
        setRefused(true)
        setNote(null)
      }
    }
  }
  return (
    <div className="qt-signin-sheet" data-saves={saves}>
      {note ? (
        <Notice tone="done" live>
          {note}
        </Notice>
      ) : null}
      {refused ? (
        <Notice tone="failure" live>
          {ADDRESS_CHANGE_REFUSAL}
          <Button
            variant="secondary"
            onClick={async () => {
              const outcome = await confirmItsYou()
              if (outcome === 'confirmed') {
                setRefused(false)
                setNote(CONFIRMED)
                change.current?.focus()
              } else setNote(NOTHING_CHANGED)
            }}
          >
            {CONFIRM_LABEL}
          </Button>
        </Notice>
      ) : null}
      <Button variant="primary" ref={change} onClick={save}>
        Change where earnings go
      </Button>
    </div>
  )
}

function ChangeSheet({ open, onClose }: SheetComponentProps) {
  return (
    <Sheet open={open} onClose={onClose} title="Where your earnings go">
      <ChangeBody />
    </Sheet>
  )
}
registerSheet(CHANGE_SHEET, ChangeSheet)

export function ConfirmStandIn() {
  return (
    <div className="qt-page">
      <h1 className="qt-heading" data-variant="title">
        Your wallet
      </h1>
      <Button variant="primary" onClick={() => sheetStack.open(CHANGE_SHEET)}>
        Open where your earnings go
      </Button>
    </div>
  )
}
