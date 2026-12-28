'use client'

import { useEffect, useReducer, useRef } from 'react'
import { Heading } from '@/system/components/Heading'
import { Spinner } from '@/system/components/Spinner'
import { useSettlingPresses } from '@/hooks/addMoney/useSettlingPresses'
import { useStepFocus } from '@/hooks/addMoney/useStepFocus'
import { ActButton } from './ActButton'
import { FLOW_START, flowNext, nowKey } from './flow'
import { PasskeyRows } from './PasskeyRows'
import { screenOf, type Does } from './screens'
import type { PasskeysSource } from './source'
import type { MyPasskeys } from '@/lib/passkey/backupAnswers'

/** An approval that was answered, with no word of it in the live read: after
 * this long the account is read. */
export const LOOK_AFTER_MS = 10_000

/** One account's passkeys: a sheet for another account is another one of
 * these (its key), so no answer crosses over. */
export function PasskeysFlow({
  mine,
  source,
}: {
  mine: MyPasskeys
  source: PasskeysSource
}) {
  const [flow, dispatch] = useReducer(flowNext, FLOW_START)
  // The server's newer word ends an older answer before anything is drawn.
  if (flow.read !== nowKey(mine)) dispatch({ type: 'read', passkeys: mine })
  const screen = screenOf(mine, flow)

  const look = async (review: boolean) => {
    if (flow.busy) return
    dispatch({ type: 'look', review })
    dispatch({ type: 'looked', answer: await source.look() })
  }

  // A prompt left open by a sheet that went away would ask for something
  // nobody sees.
  const prompt = useRef<AbortController | null>(null)
  useEffect(() => () => prompt.current?.abort(), [])

  const act = (does: Does) => {
    if ('go' in does) {
      prompt.current?.abort()
      dispatch({ type: 'go', to: does.go, passkeys: mine })
    } else if ('look' in does) void look(does.look === 'review')
    else if ('sign' in does) source.signIn()
    else if (!flow.busy) {
      const step = does.press
      const { signal } = (prompt.current = new AbortController())
      dispatch({ type: 'press', step })
      // In the press itself: the prompt opens only there.
      void source.press(step, signal).then((result) => {
        if (!signal.aborted) dispatch({ type: 'end', step, result })
      })
    }
  }

  const next =
    screen.main && 'press' in screen.main.does ? screen.main.does.press : null
  useEffect(() => {
    if (next) source.ready(next)
  }, [next, source])

  // The answer came, and the live read says nothing of the change: it ended
  // before the answer, or the read is late.
  const unheard = flow.said?.kind === 'waiting' && mine.now === null
  const looking = useRef(look)
  useEffect(() => {
    looking.current = look
  })
  useEffect(() => {
    if (!unheard) return
    const timer = setTimeout(() => void looking.current(false), LOOK_AFTER_MS)
    return () => clearTimeout(timer)
  }, [unheard])

  const body = useSettlingPresses<HTMLDivElement>(
    screen.key,
    undefined,
    screen.waits
  )
  const message = useRef<HTMLDivElement>(null)
  useStepFocus(screen.key, message, 'reading')
  const busy = flow.busy !== null
  return (
    <div className="qt-passkeys" ref={body} data-screen={screen.key}>
      <div className="qt-passkeys__message" ref={message}>
        {screen.heading ? (
          <Heading level={3} variant="section">
            {screen.waits ? <Spinner /> : null}
            {screen.heading}
          </Heading>
        ) : null}
        {screen.lines.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </div>
      {screen.rows.length ? (
        <PasskeyRows rows={screen.rows} onAct={act} />
      ) : null}
      {/* Always in the page, so a screen reader hears each new outcome. */}
      <p className="qt-passkeys__note" role="status">
        {screen.note}
      </p>
      {screen.main ? (
        <ActButton
          act={screen.main}
          onAct={act}
          variant="primary"
          disabled={busy}
        />
      ) : null}
      {screen.back ? (
        <ActButton act={screen.back} onAct={act} variant="quiet" />
      ) : null}
    </div>
  )
}
