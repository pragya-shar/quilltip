'use client'

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { Heading } from '@/system/components/Heading'
import { Spinner } from '@/system/components/Spinner'
import { usePasskeySupported } from '@/hooks/auth/usePasskeySupported'
import { useSettlingPresses } from '@/hooks/addMoney/useSettlingPresses'
import { useStepFocus } from '@/hooks/addMoney/useStepFocus'
import { sheetStack } from '@/shell/sheetStack'
import { FEEDBACK_SHEET } from '../sheetIds'
import { ActButton } from './ActButton'
import { flowNext, isUnread, type Look } from './flow'
import { PasskeyRows } from './PasskeyRows'
import { screenOf, wantedBy, type Does } from './screens'
import { createSheet } from './sheet'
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
  signOutFirst,
}: {
  mine: MyPasskeys
  source: PasskeysSource
  /** The button of a screen that asks for another sign-in. */
  signOutFirst: ReactNode
}) {
  const [sheet] = useState(() => createSheet(source, mine))
  const kept = useSyncExternalStore(sheet.subscribe, sheet.flow, sheet.flow)
  // The server's newer word ends an older answer before anything is drawn.
  const flow = flowNext(kept, { type: 'read', passkeys: mine })
  useLayoutEffect(() => sheet.read(mine), [sheet, mine])
  // A prompt left open by a sheet that went away would ask for something
  // nobody sees.
  useEffect(() => sheet.leave, [sheet])

  const supported = usePasskeySupported()
  const screen = screenOf(mine, flow, supported)
  const act = (does: Does) => {
    if ('write' in does) sheetStack.open(FEEDBACK_SHEET)
    else if (!('sign' in does)) sheet.act(does)
  }

  const next = wantedBy(screen)
  usePromptReady(sheet, next, flow)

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
  useEffect(() => {
    if (!at) return
    const timer = setTimeout(sheet.look, unheard ? LOOK_AFTER_MS : 0, at)
    return () => clearTimeout(timer)
    // Each answer that still says "waiting" is asked about once more.
  }, [at, unheard, flow.said, sheet])

  // A screen that waits, or gets its prompt ready, can change by itself. So
  // can one with buttons: its removal is prepared anew, or the server says
  // more.
  const body = useSettlingPresses<HTMLDivElement>(
    screen.key,
    undefined,
    screen.waits || (next !== null && flow.busy === null && screen.main!.busy),
    !!(screen.main || screen.back || screen.rows.length)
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
      {!screen.main ? null : 'sign' in screen.main.does ? (
        signOutFirst
      ) : (
        <ActButton
          act={screen.main}
          onAct={act}
          variant="primary"
          disabled={busy}
        />
      )}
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
