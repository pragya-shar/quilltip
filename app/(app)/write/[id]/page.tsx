import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { PushedScreen } from '@/shell/PushedScreen'
import { EditorPlaceholder } from '@/components/write/EditorPlaceholder'
import { EditorScreen } from '@/components/write/EditorScreen'
import { NeedsScript } from '@/components/write/NeedsScript'
import { isDeviceId, isServerId } from '@/lib/drafts/record'
import type { DraftAddress } from '@/hooks/write/useDraft'
import '@/components/write/write.css'

export const metadata: Metadata = {
  title: 'Draft',
  robots: { index: false, follow: false },
}

/** `new`, a draft only this device has (`isDeviceId`), or an article id. */
function addressOf(id: string): DraftAddress | null {
  if (id === 'new') return { kind: 'new' }
  if (isDeviceId(id)) return { kind: 'local', localId: id }
  if (isServerId(id)) return { kind: 'account', serverId: id }
  return null
}

/**
 * The editor, a pushed screen over Write. The page is a frame; the editor
 * loads after it paints. The on-screen keyboard resizes the page (the root
 * layout's viewport), so the toolbar rides above it.
 */
export default async function DraftPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const address = addressOf(decodeURIComponent(id))
  if (!address) notFound()
  return (
    <PushedScreen>
      <NeedsScript />
      <EditorScreen address={address}>
        <EditorPlaceholder />
      </EditorScreen>
    </PushedScreen>
  )
}
