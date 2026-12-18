'use client'

import { useEffect, useRef } from 'react'
import type { FunctionReturnType } from 'convex/server'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { useSteadyQuery } from '@/lib/convex/useSteadyQuery'

export type TipContextValue = FunctionReturnType<typeof api.balance.tipContext>

/** Whether one article can take a balance tip, reported to the engine. */
export function TipContextWatch({
  articleId,
  enabled,
  onValue,
}: {
  articleId: Id<'articles'>
  enabled: boolean
  onValue(value: TipContextValue | undefined): void
}) {
  const value = useSteadyQuery(
    api.balance.tipContext,
    enabled ? { articleId } : 'skip',
    { lasting: 'throw' }
  )
  const report = useRef(onValue)
  report.current = onValue
  useEffect(() => {
    report.current(value)
  }, [value])
  return null
}
