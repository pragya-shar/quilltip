import type { Metadata } from 'next'
import { DeskBoundary } from '@/components/write/DeskBoundary'
import { WriteDesk } from '@/components/write/WriteDesk'
import { NeedsScript } from '@/components/write/NeedsScript'
import { deskWorthLine } from '@/lib/drafts/deskWorth'
import '@/components/write/write.css'

// The desk's line names the amount a tip opens at, read on the server: the
// page is made again at most every five minutes, so no visit waits for it.
export const revalidate = 300

export const metadata: Metadata = {
  title: 'Write',
  robots: { index: false, follow: false },
}

/**
 * The Write place: the writer's desk. Open signed out (drafts are kept on
 * this device until the writer signs in to publish). Not public reading:
 * without scripts it says Write needs them.
 */
export default async function WritePage() {
  const worth = await deskWorthLine()
  return (
    <>
      <NeedsScript />
      <DeskBoundary>
        <WriteDesk worth={worth} />
      </DeskBoundary>
    </>
  )
}
