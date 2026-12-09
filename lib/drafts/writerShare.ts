import { BPS_DENOMINATOR, FEE_BPS } from '@/convex/lib/chain/fees'

/** What a writer keeps of every tip ("97.5%"), from the fee the contracts
 * take (convex/lib/chain/fees.ts): the one place the split lives. */
export const WRITER_SHARE = `${(BPS_DENOMINATOR - FEE_BPS) / 100}%`

/** The empty desk's share sentence, said where this person can turn tips
 * on (components/write/DeskShare.tsx). */
export const DESK_SHARE = `You keep ${WRITER_SHARE} of every tip.`
