'use client'

import '../newcomer.css'
import { use, useEffect, useMemo, useSyncExternalStore } from 'react'
import { parseIntent } from '@/lib/auth/intent'
import type { ThisPhoneProps } from '@/shell/firstTip'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { Button } from '@/system/components/Button'
import { FingerprintIcon } from '@/system/icons'
import type { TipIntent } from '../flow'
import { pagePhoneFlow, rememberPhoneProps } from '../pageFlow'
import type { PhoneView } from '../phoneFlow'
import { shortDate } from '../shortDate'
import { newcomerServices } from '../services'
import { words } from '../words'

let services: ReturnType<typeof newcomerServices> | null = null
const servicesOnce = () => (services ??= newcomerServices())

const IDLE: PhoneView = { name: 'preparing' }

/** "≈ $3.00": the practice money is held in a token, so it is converted. */
const figure = (value: { display: string; converted?: boolean }) =>
  value.converted === false ? value.display : `≈ ${value.display}`

/**
 * "Tip from this phone" (a signed-in passkey reader on a new phone, for
 * money they added) and "Renew practice money on this phone" (its key
 * here ended). One passkey prompt from the primary. The own-money press is
 * the tip ("Approve and tip $1") and sends it once approved; renewal never
 * sends a tip.
 */
export default function ThisPhoneBody({
  props,
  close,
}: SheetBodyProps<ThisPhoneProps | null>) {
  const intent = useMemo(() => {
    try {
      const parsed = parseIntent(props?.intent)
      return parsed?.kind === 'tip' ? (parsed as TipIntent) : null
    } catch {
      return null
    }
  }, [props])
  const flow = pagePhoneFlow(use(servicesOnce()))
  const view = useSyncExternalStore(flow.subscribe, flow.get, () => IDLE)
  const kind = props?.kind === 'renew' ? 'renew' : 'own'

  useEffect(() => {
    rememberPhoneProps(props)
    if (intent) flow.open({ kind, intent })
  }, [flow, intent, kind, props])
  useEffect(() => () => flow.dismiss(), [flow])

  if (!intent || !props) return null
  if (props.kind === 'renew' && !(props.practice && props.ended)) return null
  const tip = intent.amount.short ?? intent.amount.display
  const until = shortDate(props.until)
  const busy = view.name === 'preparing' || view.name === 'approving'
  const note = view.name === 'ready' ? view.note : null

  return (
    <div className="qt-newcomer" data-view={`phone-${kind}`}>
      {props.kind === 'own' ? (
        <p className="qt-newcomer__notice">{words.phoneBody}</p>
      ) : (
        <>
          <p className="qt-newcomer__notice">
            {words.renewBody(shortDate(props.ended), figure(props.practice))}
          </p>
          <p className="qt-newcomer__head">{words.approves}</p>
          <ul className="qt-newcomer__does">
            <li>
              {words.renewItem(until)[0]}
              <b>{words.renewItem(until)[1]}</b>
            </li>
          </ul>
          <p className="qt-newcomer__fine">{words.renewNothingSent}</p>
        </>
      )}
      <div className="qt-newcomer__actions">
        <p id="qt-phone-note" className="qt-newcomer__note" role="status">
          {note === 'cancelled'
            ? words.phoneCancelled
            : note === 'network'
              ? words.phoneNetwork
              : ''}
        </p>
        <Button
          variant="primary"
          size="l"
          block
          icon={FingerprintIcon}
          loading={busy}
          aria-describedby="qt-phone-note"
          // Straight to the passkey prompt: nothing awaited first.
          onClick={() => flow.approve()}
        >
          {kind === 'own' ? words.approveAndTip(tip) : words.renew}
        </Button>

        <Button variant="quiet" size="l" block onClick={close}>
          {words.notNow}
        </Button>
      </div>
    </div>
  )
}
