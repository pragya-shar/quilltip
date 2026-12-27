import { fakePayments } from '../../../lib/payments/fake'
import { formatMoney, formatTokenAmount } from '../../../lib/payments/money'
import type { ActivityView } from '../../../lib/payments/types'
import type { AskTip } from '../../../lib/pocket/askTip'
import { unwiredSource, type PocketSource } from '../../../lib/pocket/source'
import { FIRST_PAGE, sentTips, thankedTips, tipAnswers } from '../sentTips'
import { THANKS_AT, TIPS_AT } from './state'

/**
 * The balance Today's tips row opens: the same writer's money, from the
 * money layer's own fake. The newest tip is the one the row names. With
 * `?sent=` it is a reader's too: the first page of the tips they sent, and
 * those thanked (`?thanked=`, ../sentTips).
 */
const views = fakePayments('ready', { now: TIPS_AT, role: 'writer' })
const [newest, ...older] = views.writerActivity.items
const received: ActivityView = {
  ...views.writerActivity,
  items: newest ? [{ ...newest, at: TIPS_AT }, ...older] : [],
}
type Sent = {
  view: ActivityView
  thanks: ReadonlyMap<string, number>
  ask: AskTip
}
let sent: Sent | null | undefined
/** Read when the balance opens: this file is on the server too. */
function sentNow(): Sent | null {
  if (sent !== undefined) return sent
  const params = new URLSearchParams(location.search)
  const tips = sentTips(params, TIPS_AT)
  return (sent = tips && {
    view: { ...views.readerActivity, items: tips.slice(0, FIRST_PAGE) },
    thanks: thankedTips(params, THANKS_AT),
    ask: tipAnswers(params, tips),
  })
}
export const pocketSource: PocketSource = {
  ...unwiredSource,
  useWired: () => true,
  format: { money: formatMoney, token: formatTokenAmount },
  useBalance: () => views.balance,
  useEarnings: () => views.earnings,
  useActivity: (role) =>
    role === 'writer' ? received : (sentNow()?.view ?? views.readerActivity),
  useAskTip: () => sentNow()?.ask ?? (() => Promise.resolve(null)),
  useThanks: () => ({
    of: (id) => {
      const thankedAt = sentNow()?.thanks.get(id)
      return thankedAt === undefined
        ? null
        : { thanked: true, writerName: 'Tomás Rivera', thankedAt }
    },
    settled: true,
  }),
}
