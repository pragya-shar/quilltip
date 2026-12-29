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
    const { passage, articleHref } = props
    /** The address from now on, for this press and the next ones. */
    const use = (path: string | null, changed: boolean) => {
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
    made.current ??= new Promise<{ path: string | null; changed: boolean }>(
      (resolve) => {
        // The first answer wins: the code, or the fallback after the wait.
        const repeated = repeatedHere(passage.text)
        const fallback = repeated
          ? articleHref
          : wordsHref(articleHref, passage.text)
        const timer = setTimeout(
          () => resolve({ path: fallback, changed: false }),
          SHARE_CODE_WAIT_MS
        )
        const answer = (path: string | null, changed = false) => {
          clearTimeout(timer)
          resolve({ path, changed })
        }
        create({
          articleId: props.articleId as Id<'articles'>,
          passage: {
            startOffset: passage.startOffset,
            endOffset: passage.endOffset,
          },
          text: passage.text,
          contentVersion: props.contentVersion,
          repeated,
        }).then(
          ({ code }) => answer(isShareCode(code) ? sharePath(code) : fallback),
          (error: { data?: { code?: unknown } } | null) => {
            const code = error?.data?.code
            if (code !== 'LINE_CHANGED' && code !== 'NOT_FOUND')
              return answer(fallback)
            const changed = code === 'LINE_CHANGED'
            const path = changed ? articleHref : null
            answer(path, changed)
            // After the wait, the fallback with the old words in it is in
            // use: from now on it is this one.
            made.current = made.current!.then(() => use(path, changed))
          }
        )
      }
    ).then(({ path, changed }) => use(path, changed))
    return made.current
  }
  /** The last answer, also before it is drawn: for a press that has waited
   * for the browser meanwhile. Undefined before the first one. */
  const now = () => latest.current
  return { address, failed, make, now }
}
