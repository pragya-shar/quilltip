import type { FunctionReturnType } from 'convex/server'
import type { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'

// What the account answers about an article's collectible, as the real
// queries build it in each state. Typed by those queries, so an answer whose
// shape changes there does not compile here.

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
  notMinted: (): MintProgress => ({
    ...PROGRESS,
    state: 'NOT_MINTED',
    thresholdToken: TOKEN,
    threshold: GOAL,
    total: '0',
    remaining: GOAL,
    reached: false,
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
    address: string,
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
    ownerAddress: address,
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
    owner: address,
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
