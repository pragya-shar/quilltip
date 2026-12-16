import type { FunctionReturnType } from 'convex/server'
import type { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'

// What the account answers about an article's collectible, as the real
// queries build it in each state. Typed by those queries, so an answer whose
// shape changes there does not compile here. The server takes no seeded
// answer that lacks a field of it (`seedProblem`).

export type DeskStatus = NonNullable<
  FunctionReturnType<typeof api.nftAutoMintStore.deskStatus>
>
export type MintProgress = FunctionReturnType<typeof api.nftsV2.getMintProgress>
export type NftRecord = NonNullable<
  FunctionReturnType<typeof api.nfts.getNFTByArticle>
>

export const GOAL = '1000000000'
const TOKEN = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const NFT_CONTRACT = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4'
const ARTICLE = 'the-shelf' as Id<'articles'>
export const NFT_ID = 'minted-shelf' as Id<'articleNFTs'>
const AT = 1_765_000_000_000

const UNKNOWN: Omit<DeskStatus, 'state'> = {
  counted: null,
  coreTotal: null,
  tabTotal: null,
  threshold: null,
  token: null,
  heldReason: null,
  tokenId: null,
  link: null,
  checkedAt: null,
}

/** The totals of a job: a third of the count from direct tips. */
function job(counted: string) {
  const core = BigInt(counted) / BigInt(3)
  return {
    ...UNKNOWN,
    counted,
    coreTotal: core.toString(),
    tabTotal: (BigInt(counted) - core).toString(),
    threshold: GOAL,
    token: TOKEN,
    checkedAt: AT,
  }
}

export const desk = {
  off: (): DeskStatus => ({ ...UNKNOWN, state: 'off' }),
  /** The threshold has not been read yet. */
  countingUnknown: (): DeskStatus => ({ ...UNKNOWN, state: 'counting' }),
  /** No check has run: only the direct tips are known. */
  countingDirect: (counted: string): DeskStatus => ({
    ...UNKNOWN,
    state: 'counting',
    counted,
    coreTotal: counted,
    threshold: GOAL,
    token: TOKEN,
  }),
  counting: (counted: string): DeskStatus => ({
    ...job(counted),
    state: 'counting',
  }),
  creating: (): DeskStatus => ({ ...job(GOAL), state: 'creating' }),
  held: (
    heldReason: NonNullable<DeskStatus['heldReason']> = 'paused'
  ): DeskStatus => ({ ...job(GOAL), state: 'held', heldReason }),
  created: (): DeskStatus => ({
    ...UNKNOWN,
    state: 'created',
    tokenId: 7,
    link: '/api/nft/7',
  }),
}

const PROGRESS: MintProgress = {
  state: 'DISABLED',
  network: 'TESTNET',
  articleId: ARTICLE,
  nftContractId: NFT_CONTRACT,
  thresholdToken: null,
  threshold: null,
  total: null,
  remaining: null,
  reached: null,
  paused: null,
  tokenId: null,
  nftId: null,
  ownerAddress: null,
  configRefreshedAt: null,
  chainArticleUpdatedAt: null,
}

export const index = {
  none: (state: 'DISABLED' | 'NOT_FOUND' | 'NOT_REGISTERED'): MintProgress => ({
    ...PROGRESS,
    state,
  }),
  /** `total`: the direct tips. The record counts no balance tips. */
  notMinted: (total = '0'): MintProgress => ({
    ...PROGRESS,
    state: 'NOT_MINTED',
    thresholdToken: TOKEN,
    threshold: GOAL,
    total,
    remaining: (BigInt(total) < BigInt(GOAL)
      ? BigInt(GOAL) - BigInt(total)
      : BigInt(0)
    ).toString(),
    reached: BigInt(total) >= BigInt(GOAL),
    paused: false,
    configRefreshedAt: AT,
    chainArticleUpdatedAt: AT,
  }),
  minted: (ownerAddress: string | null): MintProgress => ({
    ...PROGRESS,
    state: 'MINTED',
    tokenId: 7,
    nftId: NFT_ID,
    ownerAddress,
    paused: false,
    configRefreshedAt: AT,
  }),
}

export const record = {
  notMinted: (): NftRecord => ({
    isMinted: false,
    isEligible: false,
    tipThreshold: 1000,
    transferCount: 0,
    rarity: 'common',
  }),
  /** `name` null: no profile has the holder's address. */
  minted: (
    address: string | null,
    name: string | null,
    id: Id<'articleNFTs'> = NFT_ID
  ): NftRecord => ({
    _id: id,
    _creationTime: AT,
    articleId: ARTICLE,
    tokenId: '7',
    contractVersion: 'v2',
    recordLabel: null,
    contractAddress: NFT_CONTRACT,
    metadataUrl: 'https://quilltip.test/api/nft/7',
    mintedBy: undefined,
    currentOwner: undefined,
    ownerAddress: address ?? undefined,
    txHash: undefined,
    chainVerifiedAt: AT,
    network: 'TESTNET',
    chainEpoch: '1',
    chainArticleKey: undefined,
    minterAddress: undefined,
    mintEventId: undefined,
    mintLedger: undefined,
    ownerEventId: undefined,
    isMinted: true,
    isEligible: true,
    tipThreshold: 1000,
    owner: address ?? 'Unknown',
    mintedAt: new Date(AT).toISOString(),
    transferCount: 0,
    rarity: 'common',
    ownerInfo:
      name === null
        ? null
        : {
            id: 'u2' as Id<'users'>,
            name,
            username: 'ama',
            avatar: undefined,
            stellarAddress: address,
          },
    minterInfo: null,
    updatedAt: AT,
  }),
}

// ---- The seed check -------------------------------------------------------

/** The fields a JSON answer always has: those that are never undefined. */
type Fields<T> = Record<
  { [K in keyof T]-?: undefined extends T[K] ? never : K }[keyof T],
  true
>
type Minted = Extract<NftRecord, { isMinted: true }>

const DESK_FIELDS: Fields<DeskStatus> = {
  state: true,
  counted: true,
  coreTotal: true,
  tabTotal: true,
  threshold: true,
  token: true,
  heldReason: true,
  tokenId: true,
  link: true,
  checkedAt: true,
}
const INDEX_FIELDS: Fields<MintProgress> = {
  state: true,
  network: true,
  articleId: true,
  nftContractId: true,
  thresholdToken: true,
  threshold: true,
  total: true,
  remaining: true,
  reached: true,
  paused: true,
  tokenId: true,
  nftId: true,
  ownerAddress: true,
  configRefreshedAt: true,
  chainArticleUpdatedAt: true,
}
const NOT_MINTED_FIELDS: Fields<Extract<NftRecord, { isMinted: false }>> = {
  isMinted: true,
  isEligible: true,
  tipThreshold: true,
  transferCount: true,
  rarity: true,
}
const MINTED_FIELDS: Fields<Minted> = {
  ...NOT_MINTED_FIELDS,
  _id: true,
  _creationTime: true,
  articleId: true,
  tokenId: true,
  contractVersion: true,
  recordLabel: true,
  metadataUrl: true,
  owner: true,
  mintedAt: true,
  ownerInfo: true,
  minterInfo: true,
  updatedAt: true,
}
const OWNER_FIELDS: Fields<NonNullable<Minted['ownerInfo']>> = {
  id: true,
  username: true,
  stellarAddress: true,
}

/** What an article is seeded with, beside its own fields. */
export type CollectibleAnswers = {
  deskStatus?: DeskStatus
  mintProgress?: MintProgress
  nftRecord?: NftRecord
}

/** The first field a seeded answer lacks, or null where each is whole. */
export function seedProblem(article: Record<string, unknown>): string | null {
  const nft = article.nftRecord as Partial<Minted> | null | undefined
  for (const [name, fields] of [
    ['deskStatus', DESK_FIELDS],
    ['mintProgress', INDEX_FIELDS],
    ['nftRecord', nft?.isMinted ? MINTED_FIELDS : NOT_MINTED_FIELDS],
    ['nftRecord.ownerInfo', OWNER_FIELDS],
  ] as const) {
    const answer =
      name === 'nftRecord.ownerInfo'
        ? (nft?.ownerInfo ?? undefined)
        : article[name]
    if (answer === undefined) continue
    if (typeof answer !== 'object' || answer === null)
      return `${name} is not an object`
    for (const field of Object.keys(fields))
      if (!(field in answer)) return `${name} lacks ${field}`
  }
  return null
}

// ---- What the server answers ------------------------------------------------

type Seeded = { published?: boolean } & CollectibleAnswers

/** `nftsV2.getMintProgress`: the branches in the order of the real query. */
export function answerIndex(
  article: Seeded | undefined,
  articleId: string,
  { chainV2, registered }: { chainV2: boolean; registered: boolean }
): MintProgress {
  const answer = !chainV2
    ? index.none('DISABLED')
    : !article?.published
      ? index.none('NOT_FOUND')
      : (article.mintProgress ??
        (registered ? index.notMinted() : index.none('NOT_REGISTERED')))
  return { ...answer, articleId: articleId as Id<'articles'> }
}

/** `nftAutoMintStore.deskStatus` for the article's author: never null. */
export function answerDesk(article: Seeded): DeskStatus {
  return (
    article.deskStatus ??
    (article.mintProgress?.state === 'MINTED' ? desk.created() : desk.off())
  )
}

/** `nfts.getNFTByArticle`: null only for an article that does not exist. */
export function answerRecord(
  article: Seeded | undefined,
  articleId: string
): NftRecord | null {
  if (!article) return null
  const { mintProgress, nftRecord } = article
  const answer =
    nftRecord ??
    (mintProgress?.state === 'MINTED'
      ? record.minted(mintProgress.ownerAddress, null)
      : record.notMinted())
  return answer.isMinted
    ? { ...answer, articleId: articleId as Id<'articles'> }
    : answer
}
