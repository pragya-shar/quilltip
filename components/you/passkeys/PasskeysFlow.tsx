'use client'

import { useEffect, useEffectEvent, useReducer, useRef } from 'react'
import { Heading } from '@/system/components/Heading'
import { Spinner } from '@/system/components/Spinner'
import { useSettlingPresses } from '@/hooks/addMoney/useSettlingPresses'
import { useStepFocus } from '@/hooks/addMoney/useStepFocus'
import { sheetStack } from '@/shell/sheetStack'
import { FEEDBACK_SHEET } from '../sheetIds'
import { ActButton } from './ActButton'
import { FLOW_START, flowNext, isUnread, nowKey, type Look } from './flow'
import { PasskeyRows } from './PasskeyRows'
import { screenOf, type Does } from './screens'
import type { PasskeysSource } from './source'
import { usePromptReady } from './usePromptReady'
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

  const look = async (at: Look) => {
    if (flow.busy) return
    dispatch({ type: 'look', at })
    dispatch({ type: 'looked', ...(await source.look(at)) })
  }

  // A prompt left open by a sheet that went away would ask for something
  // nobody sees.
  const prompt = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      prompt.current?.abort()
      source.leave()
    },
    [source]
  )

  const act = (does: Does) => {
    if ('go' in does) {
      prompt.current?.abort()
      dispatch({ type: 'go', to: does.go, passkeys: mine })
    } else if ('look' in does) void look(does.look)
    else if ('sign' in does) source.signIn()
    else if ('write' in does) sheetStack.open(FEEDBACK_SHEET)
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

  const { main } = screen
  const next = main && 'press' in main.does ? main.does.press : null
  usePromptReady({ step: next, flow, source, dispatch })

  // The live read cannot say how a closed account stands, and an approval can
  // be answered with no word of it there: then the account is read.
  const unheard = flow.said?.kind === 'waiting' && mine.now?.kind !== 'waiting'
  const pressed = flow.busy !== null && flow.busy !== 'look'
  const at: Look | null = pressed
    ? null
    : (screen.reads ??
      (!unheard
        ? null
        : isUnread(mine.now) && mine.now.cause === 'removal'
          ? 'open'
          : 'account'))
  const lookNow = useEffectEvent((at: Look) => void look(at))
  useEffect(() => {
    if (!at) return
    const timer = setTimeout(() => lookNow(at), unheard ? LOOK_AFTER_MS : 0)
    return () => clearTimeout(timer)
    // Each answer that still says "waiting" is asked about once more.
  }, [at, unheard, flow.said])

  // A screen that waits, or gets its prompt ready, can change by itself.
  const body = useSettlingPresses<HTMLDivElement>(
    screen.key,
    undefined,
    screen.waits || (next !== null && flow.busy === null && main!.busy)
  )
  const message = useRef<HTMLDivElement>(null)
  // While the account is read too: the button that was pressed is gone.
  useStepFocus(screen.key, message)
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
        <ActButton
          act={screen.back}
          onAct={act}
          variant="quiet"
          disabled={busy && !('go' in screen.back.does)}
        />
      ) : null}
    </div>
  )
}
