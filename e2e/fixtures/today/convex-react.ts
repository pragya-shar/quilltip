// convex/react for the Today suite: no backend. The signed-in rows' queries
// answer as the page's query string says (state.ts); everything else is
// convex/react's own.
import { useEffect, useState } from 'react'
import { getFunctionName, type FunctionReference } from 'convex/server'
import { answerRow, type RowAnswer } from './state'

export * from 'convex/react'

/** What a row's answer changed to while the page is open. */
const live = new Map<string, string>()
const listeners = new Set<() => void>()
/** Every query the page asked for, by name, for the spec to read. */
const asked: string[] = []
if (typeof window !== 'undefined')
  Object.assign(window, {
    todayAsked: asked,
    todayLive: (row: string, value: string) => {
      live.set(row, value)
      listeners.forEach((listener) => listener())
    },
  })
const searchNow = () => {
  const params = new URLSearchParams(location.search)
  for (const [row, value] of live) {
    params.set(row, value)
    if (params.get('slow') === row) params.delete('slow')
  }
  return params.toString()
}

/** As lib/convex/useQueryState reads it. The same arguments keep the same
 * answer object, as the live client does, until the answer changes. */
export function useQuery_experimental({
  query,
  args,
}: {
  query: FunctionReference<'query'>
  args: unknown
  throwOnError?: boolean
}): RowAnswer {
  const key = JSON.stringify([getFunctionName(query), args])
  const [got, setGot] = useState<{ key: string; answer: RowAnswer }>()
  useEffect(() => {
    const [name, given] = JSON.parse(key) as [string, unknown]
    if (given === 'skip') return
    asked.push(name)
    let timer: ReturnType<typeof setTimeout> | undefined
    const ask = () => {
      const { after, answer } = answerRow(name, given, searchNow())
      clearTimeout(timer)
      timer = setTimeout(() => setGot({ key, answer }), after)
    }
    ask()
    listeners.add(ask)
    return () => {
      listeners.delete(ask)
      clearTimeout(timer)
    }
  }, [key])
  return got?.key === key ? got.answer : { status: 'pending' }
}
