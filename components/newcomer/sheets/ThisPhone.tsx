'use client'

import '../newcomer.css'
import { use, useEffect, useMemo, useSyncExternalStore } from 'react'
import { parseIntent } from '@/lib/auth/intent'
import type { ThisPhoneProps } from '@/shell/firstTip'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { Button } from '@/system/components/Button'
import { FingerprintIcon } from '@/system/icons'
import { pagePhoneFlow } from '../pageFlow'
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
 * "Renew practice money on this phone": this phone's key for the practice
 * money ended. One passkey prompt from "Renew". It never sends a tip.
 */
export default function ThisPhoneBody({
  props,
  close,
}: SheetBodyProps<ThisPhoneProps | null>) {
  const valid = useMemo(() => {
    try {
      const parsed = parseIntent(props?.intent)
      return parsed?.kind === 'tip' && props?.practice && props.ended
        ? props
        : null
    } catch {
      return null
    }
  }, [props])
  const flow = pagePhoneFlow(use(servicesOnce()))
  const view = useSyncExternalStore(flow.subscribe, flow.get, () => IDLE)

  useEffect(() => {
    if (valid) flow.open()
  }, [flow, valid])
  useEffect(() => () => flow.dismiss(), [flow])

  if (!valid) return null
  const until = shortDate(valid.until)
  const busy = view.name === 'preparing' || view.name === 'approving'
  const note = view.name === 'ready' ? view.note : null

  return (
    <div className="qt-newcomer" data-view="phone-renew">
      <p className="qt-newcomer__notice">
        {words.renewBody(shortDate(valid.ended), figure(valid.practice))}
      </p>
      <p className="qt-newcomer__head">{words.approves}</p>
      <ul className="qt-newcomer__does">
        <li>
          {words.renewItem(until)[0]}
          <b>{words.renewItem(until)[1]}</b>
        </li>
      </ul>
      <p className="qt-newcomer__fine">{words.renewNothingSent}</p>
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
          {words.renew}
        </Button>

        <Button variant="quiet" size="l" block onClick={close}>
          {words.notNow}
        </Button>
      </div>
    </div>
  )
}
