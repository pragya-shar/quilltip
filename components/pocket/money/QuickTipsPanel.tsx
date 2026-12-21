'use client'

import { useState } from 'react'
import { Button } from '@/system/components/Button'
import { sheetStack } from '@/shell/sheetStack'
import { warmSheet } from '@/shell/sheets/preload'
import { formatMoney, formatTokenAmount } from '@/lib/payments/money'
import { keyUntil, limitCents } from '@/lib/addMoney/consent'
import {
  quickTipsRows,
  shortQuickTipsRows,
  thisDevice,
} from '@/lib/addMoney/devices'
import { unconfirmedStops } from '@/lib/payments/signOutStop'
import type { AddMoneyServices } from '@/lib/addMoney/services'
import {
  LEDGER_FINE_PRINT,
  OFF_WHEN_SIGNED_OUT,
  balanceQuickTipsLine,
} from '@/lib/addMoney/words'

/**
 * "Used 3 of 50 XLM (≈ $0.38 of $6.37)". Both sides are read by the one
 * rule every line states a limit with (`limitCents`), so a limit used in
 * full reads as the same figure twice, never as a cent short of itself.
 */
export function usedLine(
  accepted: string | null,
  limit: string | null,
  price: number | null
): string | null {
  if (!accepted || !limit) return null
  const xlm = `Used ${formatTokenAmount(accepted).replace(' XLM', '')} of ${formatTokenAmount(limit)}`
  const a = limitCents(accepted, price)
  const l = limitCents(limit, price)
  if (a === null || l === null) return xlm
  const of = formatMoney(l, { converted: true }).replace('≈ ', '')
  return `${xlm} (${formatMoney(a, { converted: true })} of ${of})`
}

/**
 * This device's quick tips line, and every device that still has quick
 * tips with Turn off. A device turned off in Quilltip and not yet
 * confirmed by the wallet keeps its row, with Confirm in wallet, until the
 * wallet records it or it ends.
 */
export function QuickTipsPanel({ services }: { services: AddMoneyServices }) {
  const reading = services.useReading()
  const [showAll, setShowAll] = useState(false)
  if (!reading || reading.status === 'none' || !reading.address) return null
  const now = services.now()
  const device = thisDevice(reading, now)
  if (!device) return null
  const all = quickTipsRows(reading, now)
  const short = shortQuickTipsRows(all)
  const rows = showAll ? all : short.rows
  // Keys a sign-out here asked Quilltip to stop, without a confirmation.
  const notStopped = reading.userId ? unconfirmedStops(reading.userId) : []
  const line =
    device.kind === 'ready'
      ? balanceQuickTipsLine({
          kind: 'ready',
          until: keyUntil(device.validUntilLedger, reading.ledger) ?? '',
          renewSoon: device.renewSoon,
        })
      : balanceQuickTipsLine(device)
  const openSetUp = (verb: 'set-up' | 'renew') =>
    sheetStack.open('quick-tips', { verb })
  return (
    <section className="qt-quick" aria-label="Quick tips">
      <p className="qt-add__fine">{line}</p>
      {device.kind === 'needs-setup' ? (
        <Button
          variant="quiet"
          {...warmSheet('quick-tips')}
          onClick={() => openSetUp(device.verb)}
        >
          {device.verb === 'renew' ? 'Renew' : 'Set up'}
        </Button>
      ) : device.kind === 'ready' && device.renewSoon ? (
        <Button
          variant="quiet"
          {...warmSheet('quick-tips')}
          onClick={() => openSetUp('renew')}
        >
          Renew now
        </Button>
      ) : null}
      {all.length > 0 ? (
        <>
          <h3 className="qt-add__heading">Quick tips on your devices</h3>
          <ul className="qt-quick__devices">
            {rows.map(({ key, unconfirmed }) => {
              const until = keyUntil(key.validUntilLedger, reading.ledger)
              const usage = usedLine(
                key.acceptedTotal,
                key.spendLimit,
                reading.priceUsd
              )
              return (
                <li key={key.keyId} className="qt-quick__device">
                  <span className="qt-quick__device-text">
                    <span className="qt-quick__device-name">
                      {key.here ? 'This device' : 'Another device'}
                    </span>
                    {!key.revoked && notStopped.includes(key.keyId) ? (
                      <span className="qt-quick__device-meta">
                        Signing out did not finish turning this off. Turn it off
                        here.
                      </span>
                    ) : null}
                    {unconfirmed ? (
                      <span className="qt-quick__device-meta">
                        Off in Quilltip. Your wallet has not confirmed it on
                        Stellar testnet yet.
                      </span>
                    ) : (
                      <>
                        {key.here ? (
                          <span className="qt-quick__device-meta">
                            {OFF_WHEN_SIGNED_OUT}
                          </span>
                        ) : null}
                        {until && !key.here ? (
                          <span className="qt-quick__device-meta">
                            Ends {until}
                          </span>
                        ) : null}
                        {usage ? (
                          <span className="qt-quick__device-meta">{usage}</span>
                        ) : null}
                      </>
                    )}
                  </span>
                  <Button
                    variant="secondary"
                    {...warmSheet('quick-tips')}
                    onClick={() =>
                      sheetStack.open('quick-tips', {
                        off: { keyId: key.keyId, here: key.here },
                      })
                    }
                  >
                    {unconfirmed ? 'Confirm in wallet' : 'Turn off'}
                  </Button>
                </li>
              )
            })}
          </ul>
          {!showAll && short.more ? (
            <Button variant="quiet" onClick={() => setShowAll(true)}>
              Show all
            </Button>
          ) : null}
          <p className="qt-add__fine">{LEDGER_FINE_PRINT}</p>
        </>
      ) : null}
    </section>
  )
}
