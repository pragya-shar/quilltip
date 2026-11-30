'use client'

import { Suspense, lazy, useEffect, useState, type ReactNode } from 'react'
import type { DraftAddress } from '@/hooks/write/useDraft'

// The editor (Tiptap, the device store) loads after the screen's first
// paint: none of it is in the route's first load.
const EditorApp = lazy(() => import('./editor/EditorApp'))

export function EditorScreen({
  address,
  children,
}: {
  address: DraftAddress
  children: ReactNode
}) {
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  if (!mounted) return children
  return (
    <Suspense fallback={children}>
      <EditorApp address={address} />
    </Suspense>
  )
}
