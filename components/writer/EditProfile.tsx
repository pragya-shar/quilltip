'use client'

import type { Id } from '@/convex/_generated/dataModel'
import { Button } from '@/system/components/Button'
import { sheetStack } from '@/shell/sheetStack'
import { PROFILE_SHEET } from '@/components/you/sheetIds'
import { useOwnPage } from './useOwnPage'

/** Under the bio, for the writer only: their profile sheet over the page. */
export function EditProfile({ userId }: { userId: Id<'users'> }) {
  if (useOwnPage(userId) !== true) return null
  return (
    <Button
      variant="quiet"
      className="qt-writer__edit"
      onClick={() => sheetStack.open(PROFILE_SHEET)}
    >
      Edit profile
    </Button>
  )
}
