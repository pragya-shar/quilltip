'use client'

import { useMutation } from 'convex/react'
import { useEffect, useRef, useState } from 'react'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { isRepeatedLine } from '@/hooks/read/repeatedLine'
import { addressOnThisSite, isShareCode, sharePath } from '@/lib/share/landing'
import { READ_BODY_ID } from './readIds'
import { SHARE_CODE_WAIT_MS, wordsHref, type ShareLineProps } from './shareLine'

/** Whether the line's words name more than one line here. A page that cannot
 * tell says yes: then only the same version of the text gives a link. */
function repeatedHere(words: string): boolean {
  const body = document.getElementById(READ_BODY_ID)
  return !body || isRepeatedLine(body, words)
}

/** Where a press on Share or Copy link leads. `changed`: the server says that
 * another sentence, or none, stands at the line's place now. The address is
 * then the article's alone, and no share quotes the old words. */
export type LineAddress = { url: string; changed: boolean }

/** What a line's address is made from. */
type Place = { path: string | null; changed: boolean }

/** What the server has said for certain while this page is open, for every
 * sheet and receipt on it: articles that are not public any more, and lines
 * that do not stand at their place. A new press still asks, and a newer
 * answer wins; until it comes, this stands in the place of the fallback with
 * the old words. In memory only: a reload forgets it. */
const gone = new Set<string>()
const moved = new Set<string>()

/**
 * A line's own address, made on the reader's first Share or Copy link
 * press (opening the sheet makes no share row), once per opening. A failure
 * (offline, an article too long to share, a rate limit) or a wait past
 * `SHARE_CODE_WAIT_MS` gives the article's own link with the line's words,
 * never its place on this page, which may be older than the article; nothing
 * is said about it, and nothing is counted. Words that stand twice on this
 * page name no line, so that link is the article's alone. So it is when the
 * server says that another sentence stands at the line's place now, or may
 * (`changed`); an answer that comes after the wait counts from the next
 * press. Only an address on this site is ever shared or copied: when the
 * fallback would leave it too, the answer is null and the sheet says so. So
 * it is when the server says that the article is not public any more: no
 * link would open, and its words are not passed on.
 */
export function useLineAddress(
  props: Pick<
    ShareLineProps,
    'articleId' | 'contentVersion' | 'passage' | 'articleHref'
  > | null
) {
  const create = useMutation(api.shares.create)
  const [address, setAddress] = useState<LineAddress | null>(null)
  const [failed, setFailed] = useState(false)
  const made = useRef<Promise<LineAddress | null> | null>(null)
  const latest = useRef<LineAddress | null | undefined>(undefined)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const make = () => {
    if (!props) return Promise.resolve(null)
    const { articleId, contentVersion, passage, articleHref } = props
    const { startOffset, endOffset, text } = passage
    const line = [articleId, contentVersion, startOffset, endOffset].join(':')
    /** The address from now on, for this press and the next ones. */
    const use = ({ path, changed }: Place) => {
      const origin = window.location.origin
      const url =
        path === null
          ? null
          : (addressOnThisSite(path, origin) ??
            addressOnThisSite(articleHref, origin))
      const answer: LineAddress | null = url === null ? null : { url, changed }
      latest.current = answer
      if (mounted.current) {
        setAddress(answer)
        setFailed(answer === null)
      }
      return answer
    }
    made.current ??= new Promise<Place>((resolve) => {
      // The first answer wins: the code, or the fallback after the wait.
      const repeated = repeatedHere(text)
      const fallback = (): Place =>
        gone.has(articleId)
          ? { path: null, changed: false }
          : moved.has(line)
            ? { path: articleHref, changed: true }
            : {
                path: repeated ? articleHref : wordsHref(articleHref, text),
                changed: false,
              }
      const timer = setTimeout(() => resolve(fallback()), SHARE_CODE_WAIT_MS)
      const answer = (place: Place) => {
        clearTimeout(timer)
        resolve(place)
      }
      /** An answer that also replaces the fallback in use after the wait. */
      const replace = (place: Place) => {
        answer(place)
        made.current = made.current!.then(() => use(place))
      }
      create({
        articleId: articleId as Id<'articles'>,
        passage: { startOffset, endOffset },
        text,
        contentVersion,
        repeated,
      }).then(
        ({ code }) => {
          if (!isShareCode(code)) return answer(fallback())
          const place = { path: sharePath(code), changed: false }
          // The line stands again: what was known is over.
          const back = [gone.delete(articleId), moved.delete(line)]
          return back.includes(true) ? replace(place) : answer(place)
        },
        (error: { data?: { code?: unknown } } | null) => {
          const code = error?.data?.code
          if (code === 'NOT_FOUND') gone.add(articleId)
          else if (code === 'LINE_CHANGED') {
            gone.delete(articleId)
            moved.add(line)
          } else return answer(fallback())
          replace(fallback())
        }
      )
    }).then(use)
    return made.current
  }
  /** The last answer, also before it is drawn: for a press that has waited
   * for the browser meanwhile. Undefined before the first one. */
  const now = () => latest.current
  return { address, failed, make, now }
}
