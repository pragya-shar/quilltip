// convex/react for the Today suite: no backend. The signed-in rows' queries
// answer as the page's query string says (state.ts); everything else is
// convex/react's own.
import { useEffect, useState } from 'react'
import { getFunctionName, type FunctionReference } from 'convex/server'
import { answerRow, type RowAnswer } from './state'

export * from 'convex/react'

/** As lib/convex/useQueryState reads it. The same arguments keep the same
 * answer object, as the live client does. */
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
    const { after, answer } = answerRow(name, given, location.search)
    const timer = setTimeout(() => setGot({ key, answer }), after)
    return () => clearTimeout(timer)
  }, [key])
  return got?.key === key ? got.answer : { status: 'pending' }
}
