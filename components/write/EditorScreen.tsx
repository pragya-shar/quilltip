'use client'

import { Suspense, lazy, useEffect, useState } from 'react'
import type { DraftAddress } from '@/hooks/write/useDraft'
import { EditorPlaceholder } from './EditorPlaceholder'

// The editor (Tiptap, the device store) loads after the screen's first
// paint: none of it is in the route's first load.
const EditorApp = lazy(() => import('./editor/EditorApp'))

export function EditorScreen({ address }: { address: DraftAddress }) {
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  if (!mounted) return <EditorPlaceholder />
  return (
    <Suspense fallback={<EditorPlaceholder />}>
      <EditorApp address={address} />
    </Suspense>
  )
}
