'use client'

import { useEffect, useRef, useState } from 'react'

export type ThanksNewsProps = {
  /** The tips on screen, and who thanked the reader for each (null: no one,
   * or not known). */
  tips: readonly { id: string; by: string | null }[]
  /** The tips are on screen. */
  ready?: boolean
  /** Their thanks were all answered. */
  settled?: boolean
}

/** The region of `ThanksNews`, for one account. */
export function ThanksNewsRegion({
  tips,
  ready = true,
  settled = true,
}: ThanksNewsProps) {
  const [news, setNews] = useState({ by: '', count: 0 })
  const counted = useRef<Map<string, boolean> | null>(null)
  useEffect(() => {
    if (!ready) return
    const first = counted.current === null
    const before = (counted.current ??= new Map())
    for (const { id, by } of tips) {
      const was = before.get(id)
      // Tips of one more page count from their answer on.
      if (was === undefined && !first && !settled) continue
      if (was === false && by)
        setNews(({ count }) => ({ by, count: count + 1 }))
      before.set(id, by !== null)
    }
  }, [tips, ready, settled])
  return (
    <p role="status" className="qt-visually-hidden">
      {/* New words each time: one writer's second thanks is said too. */}
      {news.count > 0 ? (
        <span key={news.count}>
          <bdi>{news.by}</bdi> thanked you.
        </span>
      ) : null}
    </p>
  )
}
