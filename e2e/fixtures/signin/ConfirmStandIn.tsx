import { useEffect, useRef, useState } from 'react'
import { Button } from '../../../system/components/Button'
import { Notice } from '../../../system/components/Notice'
import {
  ADDRESS_CHANGE_REFUSAL,
  CONFIRM_LABEL,
  CONFIRMED,
  NOTHING_CHANGED,
  SIGN_IN_AGAIN,
  confirmItsYou,
  isSignInAgain,
} from '../../../shell/confirmYou'
import { sheetStack } from '../../../shell/sheetStack'
import { fixtureAuth } from './fakeAuth'

// Stands in for a screen that changes where earnings go (Add money, the
// editor's wallet): the change is refused on the session the page opened
// with, as the server refuses an older session, and allowed once a new
// sign-in was made. ?under-pocket opens the Pocket first, as a sheet the
// confirm sheet must leave in place (the test opens the confirm sheet over
// it with window.signinFixtureConfirm()). `data-saves` counts saved
// changes.
const atLoad = fixtureAuth.signIns()
// For the test of a sheet left in place: what the last call resolved to.
const fixtureWindow = window as unknown as {
  signinFixtureConfirm: () => void
  signinFixtureConfirmed: string | null
}
fixtureWindow.signinFixtureConfirmed = null
fixtureWindow.signinFixtureConfirm = () => {
  void confirmItsYou().then((outcome) => {
    fixtureWindow.signinFixtureConfirmed = outcome
  })
}

export function ConfirmStandIn() {
  const change = useRef<HTMLButtonElement & HTMLAnchorElement>(null)
  const [refused, setRefused] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [saves, setSaves] = useState(0)
  useEffect(() => {
    if (new URLSearchParams(location.search).has('under-pocket'))
      sheetStack.open('pocket')
  }, [])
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
    <div className="qt-page" data-saves={saves}>
      <h1 className="qt-heading" data-variant="title">
        Where your earnings go
      </h1>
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
