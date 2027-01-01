import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  type Dispatch,
  type SetStateAction,
} from 'react'
import { VisiblePair } from '@/lib/auth/privateView'

/** How many reads of an open sheet's body stand by a kept answer. Given by a
 * sheet that belongs to an account (./LazySheet); null everywhere else. */
export const KeptAnswers = createContext<Dispatch<
  SetStateAction<number>
> | null>(null)

/**
 * A live read of the account that the body of an open sheet is drawn from.
 * While the page asks again whether the sign-in still stands, and for one
 * round trip after it, that read is not `known`. Its last known answer stands
 * for it meanwhile, so what the reader typed, chose or opened stays. For as
 * long as it does, the sheet covers its body: a kept answer is never on the
 * page, and no press reaches one.
 *
 * It is for drawing alone. What a press sends, and what a wallet is asked,
 * goes by the live read.
 *
 * It is kept in the memory of this body, for one account and one subject
 * (`of`). With another of either, or with no account, it is gone in that same
 * render. Outside such a sheet the read stands by itself.
 */
export function useKeptAnswer<T>(live: T, known: boolean, of = ''): T {
  const cover = useContext(KeptAnswers)
  const account = useContext(VisiblePair)?.split('|')[0]
  const last = useRef<{ answer: T; account: string; of: string } | null>(null)
  const own =
    last.current?.account === account && last.current?.of === of
      ? last.current
      : null
  const kept = cover && !known ? own : null
  useLayoutEffect(() => {
    if (known && account) last.current = { answer: live, account, of }
    else if (!own) last.current = null
  })
  const stands = kept !== null
  // Said before the browser draws, and taken back in the commit that has the
  // live answer: the sheet is covered in every frame between.
  useLayoutEffect(() => {
    if (!cover || !stands) return
    cover((reads) => reads + 1)
    return () => cover((reads) => reads - 1)
  }, [cover, stands])
  return kept ? kept.answer : live
}
