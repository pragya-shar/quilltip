'use client'

import { PaymentNotice, SessionKeyRow } from '@/components/payments'
import { TAB_ACTIONS, TAB_KEYS, TAB_KEY_PROTECTION } from '@/lib/copy/tab'
import { estimateLedgerTime, formatDay } from '@/lib/payments/format'
import {
  acceptsUntilLedger,
  type DeviceKeyView,
  type KeyProtection,
} from '@/lib/tab-ui/key-plan'
import { keyDevice } from '@/lib/tab-ui/keyDevice'
import type { LedgerClock, MyTab } from '@/lib/tab-ui/types'

type TabDeviceKeysProps = {
  tab: MyTab
  device: DeviceKeyView | undefined
  /** On-chain key ids this browser holds, in any state ("This device").
   * Undefined while this browser's keys are read: no key gets a device
   * label, nor a Renew, until they are known. */
  localKeyIds: readonly number[] | undefined
  /** The ones it holds as in-page (readable) keys, made before #764. */
  inPageKeyIds: readonly number[] | undefined
  /**
   * Whether this browser can hold a protected key (#764), undefined while it
   * is not known. A browser that cannot gets no new or renewed key.
   */
  protection: KeyProtection
  /** The operation's stop for such a browser shows above: no second notice. */
  stopShown?: boolean
  clock: LedgerClock | null
  /** The pause blocks new keys (I-27); revoking stays open. */
  paused: boolean
  /** Convex accepts no quick tips: setting one up waits too. */
  quickTipsOff: boolean
  /** An operation is running: actions wait. */
  busy: boolean
  onNewKey: () => void
  /** `device`: `this` only when this browser's keys are read and hold the
   * key; otherwise `that`, the device whose row was pressed. */
  onRevoke: (keyId: number, device: 'this' | 'that') => void
}

function dayOf(ledger: number, clock: LedgerClock | null): string | undefined {
  return clock ? formatDay(estimateLedgerTime(ledger, clock)) : undefined
}

/** The notice for this browser's key state, with its one next step. */
function deviceNotice(
  device: DeviceKeyView,
  canAdd: boolean,
  onNewKey: () => void
) {
  const action = canAdd ? { onClick: onNewKey } : undefined
  switch (device.kind) {
    case 'other-device':
      return (
        <PaymentNotice
          kind="refused"
          copy={{
            title: TAB_KEYS.otherDeviceTitle,
            detail: TAB_KEYS.otherDeviceDetail,
          }}
        />
      )
    case 'unchecked':
      return (
        <PaymentNotice
          kind="refused"
          copy={{
            title: TAB_KEYS.uncheckedTitle,
            detail: TAB_KEYS.uncheckedDetail,
          }}
        />
      )
    case 'none':
      return (
        <PaymentNotice
          kind="session-key-none"
          action={
            action ? { ...action, label: TAB_ACTIONS.setUpKey } : undefined
          }
        />
      )
    case 'gone':
      return <PaymentNotice kind="session-key-missing" action={action} />
    case 'expired':
      return <PaymentNotice kind="session-key-expired" action={action} />
    case 'revoked':
      return (
        <PaymentNotice
          kind="refused"
          copy={{
            title: TAB_KEYS.revokedTitle,
            detail: TAB_KEYS.revokedDetail,
          }}
        />
      )
    case 'stopped':
      return (
        <PaymentNotice
          kind="refused"
          copy={{
            title: TAB_KEYS.stoppedTitle,
            detail: TAB_KEYS.stoppedDetail,
          }}
        />
      )
    case 'storage-unavailable':
      return (
        <PaymentNotice
          kind="refused"
          copy={{
            title: TAB_KEYS.storageTitle,
            detail: TAB_KEYS.storageDetail,
          }}
        />
      )
    case 'pending':
      return (
        <PaymentNotice
          kind="refused"
          copy={{
            title: TAB_KEYS.pendingTitle,
            detail: device.sent ? TAB_KEYS.sentDetail : TAB_KEYS.pendingDetail,
          }}
        />
      )
    case 'unprotected':
      return (
        <PaymentNotice
          kind="refused"
          copy={{
            title: TAB_KEY_PROTECTION.offTitle,
            detail: TAB_KEY_PROTECTION.offDetail,
          }}
        />
      )
    case 'ready':
      return null
  }
}

/**
 * Quick tips on this device: the key state, the next step, and every key the
 * tab has, with its limit and expiry.
 */
export function TabDeviceKeys({
  tab,
  device,
  localKeyIds,
  inPageKeyIds,
  protection,
  stopShown = false,
  clock,
  paused,
  quickTipsOff,
  busy,
  onNewKey,
  onRevoke,
}: TabDeviceKeysProps) {
  const canAdd = !paused && !quickTipsOff && !busy && tab.status === 'OPEN'
  // A new key here must be a protected one (#764): none where it cannot be.
  const canAddKey = canAdd && protection !== 'unsupported'
  const known = localKeyIds !== undefined
  const here = new Set(localKeyIds)
  const inPage = new Set(inPageKeyIds)
  const thisKeyId = device?.kind === 'ready' ? device.keyId : null
  // This browser's key is an in-page one: with an answer on protection, its
  // own line says when it stops and what comes next, in place of "Renew".
  const thisInPage =
    thisKeyId !== null && inPage.has(thisKeyId) && protection !== undefined
  const keys = tab.keys
    .filter((k) => !k.revoked)
    .sort((a, b) => b.keyId - a.keyId)
  const needsButton =
    device &&
    canAdd &&
    (device.kind === 'revoked' ||
      device.kind === 'other-device' ||
      device.kind === 'stopped' ||
      (device.kind === 'pending' && !device.sent))
  const renewSoon =
    device?.kind === 'ready' &&
    device.renewSoon &&
    !quickTipsOff &&
    protection !== 'unsupported' &&
    !thisInPage
  const thisKey = keys.find((k) => k.keyId === thisKeyId)
  return (
    <section className="tab-section" aria-labelledby="tab-keys-title">
      <header>
        <h2 id="tab-keys-title" className="tab-section-title">
          {TAB_KEYS.heading}
        </h2>
        <p>{TAB_KEYS.intro}</p>
      </header>
      {quickTipsOff ? (
        <p className="tab-statement">{TAB_KEYS.paused}</p>
      ) : device && !(stopShown && device.kind === 'unprotected') ? (
        deviceNotice(device, canAddKey, onNewKey)
      ) : null}
      {needsButton ? (
        <div className="tab-actions">
          <button type="button" className="tab-primary" onClick={onNewKey}>
            {device.kind === 'pending'
              ? TAB_KEYS.pendingAction
              : TAB_ACTIONS.setUpKey}
          </button>
        </div>
      ) : null}
      {renewSoon && thisKey ? (
        <div className="tab-statement">
          <p>
            {TAB_KEYS.renewSoon(
              dayOf(acceptsUntilLedger(thisKey.validUntilLedger), clock) ??
                'soon'
            )}
          </p>
          {canAddKey ? (
            <div className="tab-actions">
              <button type="button" className="tab-primary" onClick={onNewKey}>
                {TAB_ACTIONS.renew}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
      {keys.length > 0 ? (
        <ul className="tab-list" aria-label={TAB_KEYS.heading}>
          {keys.map((key) => {
            const onThisDevice = here.has(key.keyId)
            const stopsAt = acceptsUntilLedger(key.validUntilLedger)
            const expired = clock !== null && clock.sequence >= stopsAt
            const stopsOn = dayOf(stopsAt, clock)
            // This browser's in-page key while it can still sign (#764). A
            // key that stopped has no line: its date is past.
            const inPageLine =
              onThisDevice && inPage.has(key.keyId) && !expired && stopsOn
                ? protection === 'unsupported'
                  ? TAB_KEY_PROTECTION.inPageCannotLock(stopsOn)
                  : protection === 'supported' && key.keyId === thisKeyId
                    ? TAB_KEY_PROTECTION.inPageCanLock(stopsOn)
                    : null
                : null
            const noteId = `tab-key-${key.keyId}-note`
            return (
              <li key={key.keyId} className="tab-key-item">
                <SessionKeyRow
                  label={
                    !known
                      ? null
                      : onThisDevice
                        ? TAB_KEYS.thisDevice
                        : TAB_KEYS.otherDevice
                  }
                  expiresAround={dayOf(stopsAt, clock)}
                  expired={expired}
                  used={key.acceptedTotal}
                  limit={key.spendLimit}
                  onRevoke={
                    busy
                      ? undefined
                      : () =>
                          onRevoke(key.keyId, keyDevice(localKeyIds, key.keyId))
                  }
                  onRenew={onThisDevice && canAddKey ? onNewKey : undefined}
                />
                {inPageLine ? (
                  <p id={noteId} className="tab-subtle">
                    {inPageLine}
                  </p>
                ) : null}
                {inPageLine && protection === 'supported' && canAddKey ? (
                  // A new protected key, with one wallet approval; the old
                  // key stays until it stops or is revoked.
                  <div className="tab-actions">
                    <button
                      type="button"
                      className="tab-secondary"
                      aria-describedby={noteId}
                      onClick={onNewKey}
                    >
                      {TAB_KEY_PROTECTION.replace}
                    </button>
                  </div>
                ) : null}
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="tab-subtle">{TAB_KEYS.none}</p>
      )}
    </section>
  )
}
