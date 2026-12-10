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
 * nothing is said about it, and nothing is counted. Only an address on this
 * site is ever shared or copied: when the fallback would leave it too, the
 * answer is null and the sheet says so.
 */
export function useLineAddress(
  props: Pick<ShareLineProps, 'articleId' | 'fallbackHref'> & {
    passage: ShareLineProps['passage'] | null
  }
) {
  const create = useMutation(api.shares.create)
  const [address, setAddress] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const made = useRef<Promise<string | null> | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const make = () => {
    const { passage } = props
    const fallback = passage?.anchor
      ? `${props.fallbackHref}#${passage.anchor}`
      : props.fallbackHref
    if (!passage)
      return Promise.resolve(
        addressOnThisSite(fallback, window.location.origin)
      )
    made.current ??= new Promise<string>((resolve) => {
      // The first answer wins: the code, or the fallback after the wait.
      const timer = setTimeout(() => resolve(fallback), SHARE_CODE_WAIT_MS)
      const answer = (path: string) => {
        clearTimeout(timer)
        resolve(path)
      }
      create({
        articleId: props.articleId as Id<'articles'>,
        passage: {
          startOffset: passage.startOffset,
          endOffset: passage.endOffset,
        },
      }).then(
        ({ code }) => answer(isShareCode(code) ? sharePath(code) : fallback),
        () => answer(fallback)
      )
    }).then((path) => {
      const origin = window.location.origin
      const answer =
        addressOnThisSite(path, origin) ?? addressOnThisSite(fallback, origin)
      if (mounted.current) {
        if (answer) setAddress(answer)
        else setFailed(true)
      }
      return answer
    })
    return made.current
  }
  return { address, failed, make }
}
