import { fakePayments } from '../../../lib/payments/fake'
import { formatMoney, formatTokenAmount } from '../../../lib/payments/money'
import type { ActivityView } from '../../../lib/payments/types'
import { unwiredSource, type PocketSource } from '../../../lib/pocket/source'
import { TIPS_AT } from './state'

/**
 * The balance Today's tips row opens: the same writer's money, from the
 * money layer's own fake. The newest tip is the one the row names.
 */
const views = fakePayments('ready', { now: TIPS_AT, role: 'writer' })
const [newest, ...older] = views.writerActivity.items
const received: ActivityView = {
  ...views.writerActivity,
  items: newest ? [{ ...newest, at: TIPS_AT }, ...older] : [],
}
export const pocketSource: PocketSource = {
  ...unwiredSource,
  useWired: () => true,
  format: { money: formatMoney, token: formatTokenAmount },
  useBalance: () => views.balance,
  useEarnings: () => views.earnings,
  useActivity: (role) => (role === 'writer' ? received : views.readerActivity),
}
