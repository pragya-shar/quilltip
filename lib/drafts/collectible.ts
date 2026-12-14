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
  /** Who holds it, on the line before `lines`. The name is the reader's own
   * text, so the row sets it apart from the words around it. */
  holder: { label: string; name: string; address: string } | null
  /** The state, in one or two lines. With `holder`, it is what the live
   * region says. Empty while nothing is known yet. */
  lines: readonly string[]
}

const NONE_YET = 'No collectible yet.'
const ON_TESTNET = 'on Stellar testnet'

const say = (...lines: string[]): CollectibleWords => ({
  figure: null,
  holder: null,
  lines,
})
const NOTHING_KNOWN = say()
const ZERO = say(NONE_YET, 'It creates itself when tips reach its goal.')
const CREATING = say(
  'It is being created on Stellar testnet.',
  'There is nothing for you to do.'
)
const HELD = say('Waiting on a check.', 'Your tips are not affected.')
const CREATED = say('Created', ON_TESTNET)

/** An amount in base units, or null for anything but a string of digits. */
function baseUnits(amount: unknown): bigint | null {
  return typeof amount === 'string' && /^\d+$/.test(amount)
    ? BigInt(amount)
    : null
}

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
  const total = baseUnits(counted)
  const goal = baseUnits(threshold)
  if (!total || !goal) return null
  return total >= goal ? 100 : Number((total * BigInt(100)) / goal)
}

function countingWords(progress: CollectibleProgress): CollectibleWords {
  const percent = collectiblePercent(progress.counted, progress.threshold)
  if (percent === null) return ZERO
  return {
    figure: `${percent < 1 ? 'Less than 1%' : `${percent}%`} of the tips it needs`,
    holder: null,
    lines: [
      percent === 100
        ? 'It will be created soon.'
        : 'It creates itself at 100%.',
    ],
  }
}

/**
 * Every set of words the row can show, one line of text for each of its
 * lines. The row keeps room for the tallest, whatever the width and the text
 * size make of them. Of the counts, these two have the longest figures; a
 * holder's name stays on one line, as `Created` does.
 */
export const COLLECTIBLE_ROOM: readonly string[] = [
  ZERO,
  countingWords({ state: 'counting', counted: '1', threshold: '1000' }),
  countingWords({ state: 'counting', counted: '1', threshold: '1' }),
  CREATING,
  HELD,
  CREATED,
].map(({ figure, lines }) => [figure, ...lines].filter(Boolean).join('\n'))

/** Who holds it: the writer, a reader by name, or the two ends of an address. */
function holderWords(
  address: string,
  ownAddress: string | null,
  holderName: string | null
): CollectibleWords {
  const name =
    address === ownAddress
      ? 'you'
      : holderName?.trim() || `${address.slice(0, 4)}…${address.slice(-4)}`
  return {
    figure: null,
    holder: { label: 'Held by', name, address },
    lines: [ON_TESTNET],
  }
}

/**
 * The row's words, with no lines while nothing is certain yet: the row keeps
 * its place. Null when both have answered or failed and there is nothing to
 * say: no row.
 *
 * The indexed record wins once the collectible is in it. Until then the
 * progress may know more (the record comes a little after the collectible),
 * so the row waits for it: its words change once, and are never untrue.
 * Progress that failed or is off says nothing, and the record speaks alone.
 */
export function collectibleWords({
  progress,
  record,
  ownAddress,
  holderName,
}: {
  progress: Answer<CollectibleProgress | null>
  record: Answer<CollectibleRecord | null>
  ownAddress: string | null
  holderName: string | null
}): CollectibleWords | null {
  const found = record.status === 'success' ? record.data : null
  if (found?.state === 'MINTED') {
    return found.ownerAddress
      ? holderWords(found.ownerAddress, ownAddress, holderName)
      : CREATED
  }
  if (progress.status === 'pending') return NOTHING_KNOWN
  const known = progress.status === 'success' ? progress.data : null
  switch (known?.state) {
    case 'counting':
      return countingWords(known)
    case 'creating':
      return CREATING
    case 'held':
      return HELD
    case 'created':
      return CREATED
  }
  if (found?.state === 'NOT_MINTED' || found?.state === 'NOT_REGISTERED') {
    return say(NONE_YET)
  }
  return record.status === 'pending' ? NOTHING_KNOWN : null
}
