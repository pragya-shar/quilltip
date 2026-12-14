'use client'

import { Fragment, useEffect, useRef, useState } from 'react'

export type ThanksNewsProps = {
  /** The tips on screen: who thanked the reader for each, as the words name
   * them (null: no one, or not known), and what tells its writer from the
   * others: the username, or the whole name where there is none. */
  tips: readonly { id: string; by: string | null; writer: string }[]
  /** The tips are on screen. */
  ready?: boolean
  /** Their thanks were all answered. */
  settled?: boolean
}

/** Who thanked the reader in one update: "Tomás", "Tomás and Wen",
 * "3 writers". */
function Thankers({ names }: { names: readonly string[] }) {
  if (names.length > 2) return `${names.length} writers`
  return names.map((name, index) => (
    <Fragment key={index}>
      {index > 0 ? ' and ' : null}
      <bdi>{index > 0 && name === NO_NAME ? 'the writer' : name}</bdi>
    </Fragment>
  ))
}
/** `thankerName` for a writer with no name, as a sentence starts with it. */
const NO_NAME = 'The writer'

/** The region of `ThanksNews`, for one account. One update says one
 * sentence, however many thanks it brings. */
export function ThanksNewsRegion({
  tips,
  ready = true,
  settled = true,
}: ThanksNewsProps) {
  const [news, setNews] = useState<{ names: string[]; count: number }>({
    names: [],
    count: 0,
  })
  const counted = useRef<Map<string, boolean> | null>(null)
  useEffect(() => {
    if (!ready) return
    const first = counted.current === null
    const before = (counted.current ??= new Map())
    const thankers = new Map<string, string>()
    for (const { id, by, writer } of tips) {
      const was = before.get(id)
      // Tips of one more page count from their answer on.
      if (was === undefined && !first && !settled) continue
      if (was === false && by) thankers.set(writer, by)
      before.set(id, by !== null)
    }
    if (thankers.size > 0)
      setNews(({ count }) => ({
        names: [...thankers.values()],
        count: count + 1,
      }))
  }, [tips, ready, settled])
  return (
    <p role="status" className="qt-visually-hidden">
      {/* New words each time: one writer's second thanks is said too. */}
      {news.count > 0 ? (
        <span key={news.count}>
          <Thankers names={news.names} /> thanked you.
        </span>
      ) : null}
    </p>
  )
}
