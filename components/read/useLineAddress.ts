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

/**
 * A line's own address, made on the reader's first Share or Copy link
 * press (opening the sheet makes no share row), once per opening. A failure
 * (offline, an article too long to share, a rate limit) or a wait past
 * `SHARE_CODE_WAIT_MS` gives the article's own link with the line's words,
 * never its place on this page, which may be older than the article; nothing
 * is said about it, and nothing is counted. Words that stand twice on this
 * page name no line, so that link is the article's alone. So it is when the
 * server says that another sentence stands at the line's place now, or may
 * (`changed`). Only an address on this site is ever shared or copied: when
 * the fallback would leave it too, the answer is null and the sheet says so.
 */
export function useLineAddress(
  props: Pick<
    ShareLineProps,
    'articleId' | 'contentVersion' | 'passage' | 'articleHref'
  > | null
) {
  const create = useMutation(api.shares.create)
  const [address, setAddress] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [changed, setChanged] = useState(false)
  const made = useRef<Promise<string | null> | null>(null)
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
    made.current ??= new Promise<{ path: string; stale?: true }>((resolve) => {
      // The first answer wins: the code, or the fallback after the wait.
      const repeated = repeatedHere(passage.text)
      const fallback = {
        path: repeated ? articleHref : wordsHref(articleHref, passage.text),
      }
      const timer = setTimeout(() => resolve(fallback), SHARE_CODE_WAIT_MS)
      const answer = (made: { path: string; stale?: true }) => {
        clearTimeout(timer)
        resolve(made)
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
        ({ code }) =>
          answer(isShareCode(code) ? { path: sharePath(code) } : fallback),
        (error: { data?: { code?: unknown } } | null) =>
          answer(
            error?.data?.code === 'LINE_CHANGED'
              ? { path: articleHref, stale: true }
              : fallback
          )
      )
    }).then(({ path, stale }) => {
      const origin = window.location.origin
      const answer =
        addressOnThisSite(path, origin) ??
        addressOnThisSite(articleHref, origin)
      if (mounted.current) {
        if (answer) setAddress(answer)
        else setFailed(true)
        if (stale) setChanged(true)
      }
      return answer
    })
    return made.current
  }
  return { address, failed, changed, make }
}
