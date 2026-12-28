/**
 * Backup passkey operator alert summary for `chain/config:getChainConfig`
 * (`needsAttention`) and `windowCounts:read` (`backup`).
 *
 * - Backup op alerts (`retry_over_3`, `recovery_over_24h`,
 *   `rent_under_14d_switch_off`) stay open until an operator runs
 *   `passkeyBackupStore:acknowledgeBackupAlerts({ seenAt })`; any repeat with
 *   `updatedAt > ackedAt` opens them again.
 * - Backup fee refusals (`backup_add`, `backup_remove`, `backup_expire`,
 *   `backup_rent`) stay open until acknowledged OR until 24 hours pass since
 *   their last occurrence; any repeat opens them again.
 * - If either bounded scan hits `BACKUP_ALERT_SCAN`, `capped` is `true` and
 *   `needsAttention` returns `true` (never `null`), so a truncated read always
 *   asks an operator to look rather than reporting unknown.
 * - Outputs counts, booleans, timestamps, and switch status only: never
 *   contract addresses, user IDs, credential IDs, or row IDs.
 */
import type { QueryCtx } from '../../_generated/server'
import { utcDay } from '../../sponsorStore'
import { parsePasskeyBackupSetting } from './backupCut'

/** Maximum rows scanned per alert table before marking the scan capped. */
export const BACKUP_ALERT_SCAN = 50

/** Fee refusals auto-clear from `needsAttention` after 24 hours. */
export const BACKUP_FEE_REFUSAL_FRESH_MS = 24 * 60 * 60_000

/** Worst-case document reads: 1 ack row + 2 bounded alert/refusal ranges. */
export const BACKUP_ALERT_MAX_READS = 1 + 2 * (BACKUP_ALERT_SCAN + 1)

export type PasskeyBackupSwitchView =
  | { state: 'off' }
  | { state: 'all' }
  | { state: 'listed'; count: number }
  | { state: 'unreadable' }

export type BackupAlertSummary = {
  switch: PasskeyBackupSwitchView
  needsAttention: boolean
  ackedAt: number | null
  alerts: {
    retry_over_3: number
    recovery_over_24h: number
    rent_under_14d_switch_off: number
    capped: boolean
  }
  feeRefusals: {
    backup_add: number
    backup_remove: number
    backup_expire: number
    backup_rent: number
    capped: boolean
  }
}

/**
 * Operator-safe view of `PASSKEY_BACKUP`: reports `off`, `all`, `listed` with
 * the address count only, or `unreadable` — never the listed `C…` addresses.
 */
export function passkeyBackupSwitchView(
  env: Record<string, string | undefined> = process.env
): PasskeyBackupSwitchView {
  const parsed = parsePasskeyBackupSetting(env)
  if (parsed.state === 'listed') {
    return { state: 'listed', count: parsed.count }
  }
  return parsed
}

/**
 * Reads backup alert and fee-refusal counts since the latest operator
 * acknowledgement watermark (bounded to `BACKUP_ALERT_MAX_READS` documents).
 */
export async function backupAlertSummary(
  ctx: QueryCtx,
  now = Date.now(),
  env: Record<string, string | undefined> = process.env
): Promise<BackupAlertSummary> {
  const ackRow = await ctx.db
    .query('passkeyBackupAlertAcks')
    .withIndex('by_key', (q) => q.eq('key', 'backup'))
    .unique()
  const ackedAt = ackRow?.ackedAt ?? null
  const ackDay = ackRow?.ackDay ?? null

  const alertRows =
    ackDay !== null
      ? await ctx.db
          .query('passkeyBackupOpAlerts')
          .withIndex('by_day_kind', (q) => q.gte('day', ackDay))
          .order('desc')
          .take(BACKUP_ALERT_SCAN + 1)
      : await ctx.db
          .query('passkeyBackupOpAlerts')
          .withIndex('by_day_kind')
          .order('desc')
          .take(BACKUP_ALERT_SCAN + 1)

  const alertsCapped = alertRows.length > BACKUP_ALERT_SCAN
  const alerts = {
    retry_over_3: 0,
    recovery_over_24h: 0,
    rent_under_14d_switch_off: 0,
    capped: alertsCapped,
  }
  for (const row of alertRows.slice(0, BACKUP_ALERT_SCAN)) {
    if (ackedAt === null || row.updatedAt > ackedAt) {
      alerts[row.kind] += row.count
    }
  }

  const freshStartDay = utcDay(Math.max(0, now - BACKUP_FEE_REFUSAL_FRESH_MS))
  const minRefusalDay =
    ackDay !== null && ackDay > freshStartDay ? ackDay : freshStartDay
  const refusalRows = await ctx.db
    .query('passkeyBackupFeeRefusals')
    .withIndex('by_day_kind', (q) => q.gte('day', minRefusalDay))
    .order('desc')
    .take(BACKUP_ALERT_SCAN + 1)

  const refusalsCapped = refusalRows.length > BACKUP_ALERT_SCAN
  const feeRefusals = {
    backup_add: 0,
    backup_remove: 0,
    backup_expire: 0,
    backup_rent: 0,
    capped: refusalsCapped,
  }
  for (const row of refusalRows.slice(0, BACKUP_ALERT_SCAN)) {
    const fresh = now - row.updatedAt < BACKUP_FEE_REFUSAL_FRESH_MS
    const unacked = ackedAt === null || row.updatedAt > ackedAt
    if (fresh && unacked) {
      feeRefusals[row.kind] += row.count
    }
  }

  const hasUnansweredAlert =
    alerts.retry_over_3 > 0 ||
    alerts.recovery_over_24h > 0 ||
    alerts.rent_under_14d_switch_off > 0 ||
    alerts.capped
  const hasFreshFeeRefusal =
    feeRefusals.backup_add > 0 ||
    feeRefusals.backup_remove > 0 ||
    feeRefusals.backup_expire > 0 ||
    feeRefusals.backup_rent > 0 ||
    feeRefusals.capped

  return {
    switch: passkeyBackupSwitchView(env),
    needsAttention: hasUnansweredAlert || hasFreshFeeRefusal,
    ackedAt,
    alerts,
    feeRefusals,
  }
}

/**
 * Health signal for `chain/config:getChainConfig({ health: true })`.
 * Returns `true` on any unanswered alert, fresh fee refusal, or capped scan;
 * `false` when clear; `null` only on an unexpected read failure.
 */
export async function backupNeedsAttention(
  ctx: QueryCtx,
  now = Date.now()
): Promise<boolean | null> {
  try {
    const summary = await backupAlertSummary(ctx, now)
    return summary.needsAttention
  } catch {
    return null
  }
}
