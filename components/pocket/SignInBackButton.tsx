'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/system/components/Button'
import { SIGN_IN_BACK, signInBackTo } from './signInBack'

/**
 * The signed-out balance page's Sign in: `SIGN_IN_BACK` in the server HTML,
 * so it works with no script, then the same link with the page's fragment
 * once the script runs, so the reader comes back to the linked section.
 * `inSheet`: in a money sheet, as wide as it, and back to the page under it.
 */
export function SignInBackButton({ inSheet = false }: { inSheet?: boolean }) {
  const [href, setHref] = useState(SIGN_IN_BACK)
  useEffect(() => {
    const read = () =>
      setHref(
        signInBackTo(
          window.location.hash,
          inSheet ? window.location.pathname : undefined
        )
      )
    read()
    window.addEventListener('hashchange', read)
    return () => window.removeEventListener('hashchange', read)
  }, [inSheet])
  return (
    <Button variant="primary" block={inSheet} href={href}>
      Sign in
    </Button>
  )
}
