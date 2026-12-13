/**
 * What a writer reads about an article's collectible, in Article details:
 * every word of the row, and the rules that choose them. The collectible
 * creates itself when the article's tips reach a threshold
 * (docs/architecture/v2/06-app-integration.md, "Automatic collectible");
 * there is nothing to press.
 */

/** `nftAutoMintStore.deskStatus`, as far as the row reads it. */
export type CollectibleProgress = {
  state: 'off' | 'counting' | 'creating' | 'created' | 'held'
  /** Base units, as decimal strings; null when not known. */
  counted: string | null
  threshold: string | null
}

/** `nftsV2.getMintProgress`, as far as the row reads it. */
export type CollectibleRecord = {
  state: string
  ownerAddress: string | null
}

/** `pending`: not answered yet. `error`: no answer to show. */
type Answer<T> =
  | { status: 'pending' }
  | { status: 'error' }
  | { status: 'success'; data: T }

export type CollectibleWords = {
  /** How far the count is. It changes with each tip, so it stays out of the
   * row's live region. */
  figure: string | null
  /** The state, in one or two lines: what the live region says. */
  lines: readonly string[]
  /** The address behind the first line, when that line names the holder. */
  holder: string | null
}

const NONE_YET = 'No collectible yet.'
const ON_TESTNET = 'on Stellar testnet'

const say = (...lines: string[]): CollectibleWords => ({
  figure: null,
  lines,
  holder: null,
})
const ZERO = say(NONE_YET, 'It creates itself when tips reach its goal.')
const CREATING = say(
  'It is being created on Stellar testnet.',
  'There is nothing for you to do.'
)
const HELD = say(
  'Waiting on a check by the Quilltip team.',
  'Your tips are not affected.'
)

const AMOUNT = /^\d+$/

/**
 * How far `counted` is toward `threshold`, in whole percent rounded down, by
 * integer arithmetic on base units: 100 only when the threshold is reached.
 * Null when there is nothing to count from: no tips counted, a total that is
 * not known, or an amount that is not one.
 */
export function collectiblePercent(
  counted: string | null,
  threshold: string | null
): number | null {
  if (!AMOUNT.test(counted ?? '') || !AMOUNT.test(threshold ?? '')) return null
  const total = BigInt(counted!)
  const goal = BigInt(threshold!)
  if (total === BigInt(0) || goal === BigInt(0)) return null
  return total >= goal ? 100 : Number((total * BigInt(100)) / goal)
}

function countingWords(progress: CollectibleProgress): CollectibleWords {
  const percent = collectiblePercent(progress.counted, progress.threshold)
  if (percent === null) return ZERO
  return {
    figure: `${percent < 1 ? 'Less than 1%' : `${percent}%`} of the tips it needs`,
    lines: [
      percent === 100
        ? 'It will be created soon.'
        : 'It creates itself at 100%.',
    ],
    holder: null,
  }
}

/** Who holds it: the writer, a reader by name, or the two ends of an address. */
function holderWords(
  holder: string,
  ownAddress: string | null,
  holderName: string | null
): CollectibleWords {
  const who =
    holder === ownAddress
      ? 'you'
      : holderName?.trim() || `${holder.slice(0, 4)}…${holder.slice(-4)}`
  return { figure: null, lines: [`Held by ${who}`, ON_TESTNET], holder }
}

/**
 * The row's words. `pending` while nothing is known yet: the row keeps its
 * space. Null when there is nothing to say: no row.
 *
 * The indexed record wins: once it names a collectible, that is what exists.
 * Progress that failed, is late or is off says nothing, so the row reads as
 * it does without it.
 */
export function collectibleWords({
  progress,
  record,
  ownAddress,
  holderName,
}: {
  progress: Answer<CollectibleProgress | null>
  record: Answer<CollectibleRecord>
  ownAddress: string | null
  holderName: string | null
}): CollectibleWords | 'pending' | null {
  const found = record.status === 'success' ? record.data : null
  if (found?.state === 'MINTED') {
    return found.ownerAddress
      ? holderWords(found.ownerAddress, ownAddress, holderName)
      : say('Holder not recorded yet.')
  }
  const known = progress.status === 'success' ? progress.data : null
  switch (known?.state) {
    case 'counting':
      return countingWords(known)
    case 'creating':
      return CREATING
    case 'held':
      return HELD
    case 'created':
      // The record names the holder. Where it is a moment behind, the row
      // waits for it, so the end is said once.
      if (record.status === 'pending') return 'pending'
      return found?.state === 'NOT_MINTED'
        ? CREATING
        : say('Created', ON_TESTNET)
  }
  if (found?.state === 'NOT_MINTED' || found?.state === 'NOT_REGISTERED') {
    return say(NONE_YET)
  }
  return record.status === 'pending' ? 'pending' : null
}
