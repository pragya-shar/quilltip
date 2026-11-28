import type { Metadata } from 'next'
import { WriteDesk } from '@/components/write/WriteDesk'
import { NeedsScript } from '@/components/write/NeedsScript'
import '@/components/write/write.css'

export const metadata: Metadata = {
  title: 'Write',
  robots: { index: false, follow: false },
}

/**
 * The Write place: the writer's desk. Open signed out (drafts are kept on
 * this device until the writer signs in to publish). Not public reading:
 * without scripts it says Write needs them.
 */
export default function WritePage() {
  return (
    <>
      <NeedsScript />
      <WriteDesk />
    </>
  )
}
