'use client'

import { useMutation } from 'convex/react'
import { useEffect, useRef, useState } from 'react'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { addressOnThisSite, isShareCode, sharePath } from '@/lib/share/landing'
import { SHARE_CODE_WAIT_MS, type ShareLineProps } from './shareLine'

/**
 * A line's own address, made on the reader's first Share or Copy link
 * press (opening the sheet makes no share row), once per opening. A failure
 * (offline, an article too long to share, a rate limit) or a wait past
 * `SHARE_CODE_WAIT_MS` gives the article's own link with the line's anchor;
 * nothing is said about it, and nothing is counted. When the server says that
 * another sentence stands at the line's place now (`changed`), it gives the
 * article's own link alone: the anchor names a place too. Only an address on this
 * site is ever shared or copied: when the fallback would leave it too, the
 * answer is null and the sheet says so.
 */
export function useLineAddress(
  props: Pick<
    ShareLineProps,
    'articleId' | 'contentVersion' | 'passage' | 'fallbackHref'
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
    const { passage, fallbackHref } = props
    made.current ??= new Promise<{ path: string; stale?: true }>((resolve) => {
      // The first answer wins: the code, or the fallback after the wait.
      const fallback = { path: fallbackHref }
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
      }).then(
        ({ code }) =>
          answer(isShareCode(code) ? { path: sharePath(code) } : fallback),
        (error: { data?: { code?: unknown } } | null) =>
          answer(
            error?.data?.code === 'LINE_CHANGED'
              ? { path: fallbackHref.split('#')[0]!, stale: true }
              : fallback
          )
      )
    }).then(({ path, stale }) => {
      const origin = window.location.origin
      const answer =
        addressOnThisSite(path, origin) ??
        addressOnThisSite(fallbackHref, origin)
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
