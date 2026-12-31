/**
 * Copy owned by the tab screens (issue #449). State copy shared by every
 * payment flow lives in lib/copy/payment-states.ts (the kit); this file holds
 * only what the tab and collect surfaces add. Amounts arrive formatted.
 */

export const TAB_PAGE = {
  title: 'Tab',
  intro:
    'Prepay once, then tip from this device without a wallet prompt. Your tab lives on Stellar testnet.',
  loading: 'Loading your tab…',
  unavailableTitle: 'Tabs are not available on this site yet',
  unavailableDetail:
    'This Quilltip deployment has not turned on tips on Stellar. Nothing was sent.',
} as const

export const TAB_BALANCE = {
  heading: 'Balance',
  free: 'Free to tip',
  freeNote: 'What quick tips can use now.',
  /** The same figure while the tab is closing: quick tips are off (#547). */
  closingFree: 'Comes back to you',
  /** The same figure when practice money is in it, or may be: that stays. */
  closingFreePractice: 'In your balance',
  /**
   * Under the closing figure: when it unlocks and what the reader does then
   * (#671). The date is an estimate from ledger times. It names Withdraw only
   * when money of the reader's own is known to be in the tab.
   */
  closingFreeNote: (
    date: string | null,
    ready: boolean,
    overdue = false,
    own = true
  ) => {
    if (ready)
      return own
        ? `${TAB_CLOSE.unlocked}. Choose Withdraw to get back the money you added.`
        : `${TAB_CLOSE.unlocked}.`
    const when = overdue ? TAB_CLOSE.unlocksSoon : TAB_CLOSE.unlocks(date)
    const next = overdue ? 'Check back' : 'Come back then'
    const off = 'Quick tips are off while your tab closes.'
    return own
      ? `${when}. ${next} and choose Withdraw to get back the money you added. ${off}`
      : `${when}. ${off}`
  },
  settling: 'Settling',
  settlingNote: 'Tips sent, not settled on chain yet.',
  confirmed: 'Tab balance',
  confirmedNote: 'Held for you in the Tab contract.',
} as const

export const TAB_EMPTY = {
  title: 'You don’t have a tab yet',
  detail:
    'A tab is a prepaid balance for tips. You approve one deposit in your wallet, and this device can then tip without asking again. You can close it and take back what is left at any time.',
  /** The open was sent; its first events are on their way. */
  openingTitle: 'Opening your tab',
  openingDetail:
    'Stellar testnet is confirming your deposit and this device’s key. This page updates by itself when it is done. There is nothing else to do.',
  closedTitle: 'Your tab is closed',
  // Closed proves that no money is left, not that any was sent: the last
  // tips can use it all while the tab closes.
  closedDetail: 'Open a tab again to tip without a wallet prompt.',
} as const

export const TAB_ACTIONS = {
  open: 'Open a tab',
  topUp: 'Top up',
  cancel: 'Cancel',
  setUpKey: 'Set up quick tips',
  renew: 'Renew quick tips',
  closeTab: 'Close tab',
  confirmClose: 'Close tab and start the wait',
  keepOpen: 'Keep my tab open',
  manage: 'Manage your tab',
} as const

export const TAB_FUND_FORM = {
  openHeading: 'Open a tab',
  topUpHeading: 'Top up your tab',
  amountLabel: 'Amount in XLM',
  presetsLabel: 'Suggested amounts',
  range: (min: string, max: string) => `Between ${min} and ${max}.`,
  walletShort: (spendable: string, min: string) =>
    `Your wallet can spend ${spendable}, less than the smallest deposit of ${min}. Add test XLM to your wallet, then try again.`,
  /** `room` is null when the tab is at its limit. */
  tabFull: (room: string | null, min: string) =>
    room === null
      ? 'Your tab is at its limit, so it can’t take more.'
      : `Your tab can take ${room} more, less than the smallest deposit of ${min}.`,
  spendable: (spendable: string, balance: string, reserve: string) =>
    `Your wallet can spend ${spendable}. Stellar keeps ${reserve} of its ${balance} balance in reserve, and the network fee comes on top.`,
  spendableUnknown:
    'Your wallet keeps a small reserve on Stellar, and the network fee comes on top.',
  after: (balance: string) => `Your tab will hold ${balance}.`,
  keyNote:
    'Opening also sets up quick tips on this device for 7 days, in the same wallet approval.',
  submitOpen: (amount: string) => `Open tab with ${amount}`,
  submitTopUp: (amount: string) => `Add ${amount}`,
  cancelChoice: 'Cancel my withdrawal and reopen my tab when I add money.',
  waitUnknown:
    'Your withdrawal is still updating. Check your balance again later.',
  errors: {
    empty: 'Enter an amount.',
    invalid: 'Enter an amount in XLM, with up to 7 decimals.',
    belowMinimum: (min: string) => `The smallest deposit is ${min}.`,
    aboveCap: (room: string) => `Your tab can take at most ${room} more.`,
    aboveSpendable: (spendable: string) =>
      `Your wallet can spend ${spendable}. Choose a smaller amount or add test XLM to your wallet.`,
  },
  cancelledWithdrawal: 'Your withdrawal was cancelled because you added funds.',
} as const

/**
 * Quick-tip keys are protected only (#764). A browser that cannot make or
 * keep a protected key gets no quick tips, and the wallet is the way to tip.
 * An in-page key made here before keeps working until it stops.
 */
export const TAB_KEY_PROTECTION = {
  refusedTitle: 'Quick-tip key refused',
  refusedDetail: 'Quick tips need a protected key. This key wasn’t accepted.',
  offTitle: 'Quick tips are off in this browser',
  offDetail:
    'This browser can’t keep a quick-tip key safe, so quick tips are off here. You can still tip from your wallet.',
  /** This browser's in-page key, in a browser that can lock keys away. */
  inPageCanLock: (date: string) =>
    `This key was made before Quilltip locked keys away in this browser, so it is stored readable. It stops on ${date}. Replace it to use a locked key.`,
  replace: 'Replace key',
  /**
   * This browser's in-page key, still usable, in a browser that cannot lock
   * keys away. Once it stops, the general explanation shows instead.
   */
  inPageCannotLock: (date: string) =>
    `This browser can’t lock keys away. This key stops on ${date} and can’t be renewed here.`,
} as const

export const TAB_KEYS = {
  heading: 'Quick tips on this device',
  intro:
    'A quick-tip key lives in this browser and signs tips from your tab. It can spend only up to its limit, and only until it expires.',
  thisDevice: 'This device',
  otherDevice: 'Another device or browser',
  renewSoon: (date: string) =>
    `Quick tips here stop around ${date}. Renew to keep tipping without a wallet prompt.`,
  pendingTitle: 'Setting up quick tips',
  pendingDetail:
    'This browser made a key, but its registration is not confirmed. Finish it with one wallet approval, or try again later.',
  pendingAction: 'Finish setting up',
  /** Its registration was sent from this browser and may still land. */
  sentDetail:
    'Stellar testnet is confirming quick tips for this device. This page updates by itself when it is done.',
  stoppedTitle: 'Quick tips are stopped on this device',
  stoppedDetail:
    'This device’s tab history did not match Quilltip’s, so it stopped using its key. Your balance is safe and tips you already sent still settle. Set up quick tips again to keep tipping.',
  storageTitle: 'This browser can’t keep a quick-tip key',
  storageDetail:
    'Its storage is blocked, which some private windows do. Tip from your wallet, or use a normal window.',
  revokedTitle: 'Quick tips are off for this device',
  revokedDetail:
    'You revoked its key. Tips you already sent still settle. Set up quick tips again to keep tipping from your tab.',
  otherDeviceTitle: 'Quick tips are set up on another device',
  otherDeviceDetail:
    'Your tab has a quick-tip key on another device or browser. Set up quick tips here too, with one wallet approval.',
  uncheckedTitle: 'Quick tips can’t be checked right now',
  uncheckedDetail:
    'Quilltip could not reach Stellar testnet to check this device’s key, so quick tips wait. Try again in a minute, or tip from your wallet.',
  paused:
    'Setting up quick tips is paused while Quilltip accepts none. You can still revoke a key.',
  none: 'No quick-tip keys yet.',
} as const

export const TAB_HISTORY = {
  heading: 'Recent tab tips',
  empty: 'Tips you send from your tab show here, with when they settle.',
  highlight: 'Highlight',
  to: (name: string) => `To ${name}`,
  readMore: 'Read more',
  /**
   * What is known of an accepted tip, and no time: how long the settler
   * takes is not known, and it can be stopped.
   */
  accepted: 'Recorded by Quilltip, not settled on Stellar testnet yet',
  /** The same on the receipt, with what it takes for the money to move. */
  acceptedReceipt: {
    reader:
      'Sent from a tab and recorded by Quilltip. It is paid out only after it settles on Stellar testnet.',
    writer:
      'Sent from a tab and recorded by Quilltip. Your share reaches your earnings only after it settles on Stellar testnet.',
  },
  /** A tab tip that was prepared but never accepted (#706). */
  notSent: 'Not sent',
  notSentDetail: 'Nothing was taken from your tab.',
} as const

export const TAB_CLOSE = {
  heading: 'Close your tab',
  intro:
    'Closing starts a waiting period of about 3 days. Tips you already sent settle first; then you withdraw what is left.',
  confirmTitle: 'Close your tab?',
  confirmDetail: (date: string | null) =>
    date
      ? `Your balance stays locked until around ${date} (an estimate from Stellar testnet ledgers). Quick tips stop now. Adding funds before then cancels the withdrawal.`
      : 'Your balance stays locked for about 3 days. Quick tips stop now. Adding funds before then cancels the withdrawal.',
  estimate: 'Estimated from ledger times; the exact moment is a ledger number.',
  timelineLabel: 'Withdrawal',
  started: 'Withdrawal started',
  unlocks: (date: string | null) =>
    date ? `Unlocks around ${date}` : 'Unlocks after about 3 days',
  /** The estimated day has passed, the unlock ledger has not (#671). */
  unlocksSoon: 'Unlocks soon',
  ready: 'Ready to withdraw',
  /** Unlocked, with nothing of the reader's own to withdraw. */
  unlocked: 'Unlocked',
  nothingLeft: 'Nothing is left to withdraw.',
  /** Then a link to Pocket, and a full stop. */
  practiceOnly:
    'Nothing of your own is left to withdraw, only practice money. You can end the withdrawal in',
} as const

export const TAB_SETTLEMENT = {
  offTitle: 'Quick tips are paused on Stellar testnet',
  /** No tab, or a closed one: nothing to open while quick tips are off. */
  offNoTab:
    'Quilltip is not accepting tips from tabs right now, so opening a tab is paused too. You can still tip any article from your wallet.',
  /** An open or closing tab. */
  offTab:
    'Quilltip is not accepting tips from tabs right now, so you can’t tip from your tab or add funds to it. You can still tip from your wallet, and you can close your tab and withdraw what is left.',
  offWaiting:
    'Tips you already sent from your tab are recorded. They stay counted against your balance and settle when quick tips are back.',
  offWriterTitle: 'Tab settlement is paused on Stellar testnet',
  offWriter:
    'Quilltip is not settling tab tips right now. Tips readers already sent you are recorded and settle once it is back on. What is ready to collect stays yours to collect.',
} as const

export const TAB_TIP = {
  heading: 'Tip from your tab',
  noPrompt:
    'No wallet prompt. Quilltip records your tip first, then settles it on Stellar testnet.',
  /** After the amount: "12.5 XLM free in your tab". */
  freeSuffix: 'free in your tab',
  amountLabel: 'Tip amount',
  send: (amount: string) => `Tip ${amount} from tab`,
  sending: 'Sending…',
  another: 'Send another',
  earlier: {
    accepted: 'Your earlier tip was sent.',
    closed: 'Your earlier tip did not complete.',
    unknown:
      'We could not confirm your earlier tip. Check Activity before sending again.',
  },
  unavailable: 'Quick tips are unavailable right now',
  settlementOff:
    'Quilltip is not accepting tips from tabs on Stellar testnet right now. Tip from your wallet instead.',
  unconfirmedTitle: 'We could not confirm this tip',
  unconfirmedDetail:
    'The connection dropped after it was sent. It may have been accepted: check your tab before sending it again.',
  unreachableTitle: 'Quilltip could not be reached',
  unreachableDetail: 'Check your connection and try again. Nothing was paid.',
  stoppedTitle: 'This tip was not signed',
  tipFromWallet: 'Tip from wallet',
} as const

export const COLLECT = {
  heading: 'Tab earnings',
  intro:
    'Readers with a tab tip you without a wallet prompt. Quilltip settles those tips on Stellar testnet, and you collect them to your wallet when you choose.',
  ready: 'Ready to collect',
  readyNote: 'In the Tab contract for you now.',
  checking: 'Checking how much you can collect…',
  unconfigured: 'Collecting is unavailable on this network right now.',
  networkChanged:
    'We can’t verify where to collect these tips. Reload before trying again.',
  unavailable: 'We couldn’t check your balance. We’ll try again.',
  incomplete:
    'We can’t show your full history here. We’ve hidden incomplete totals. You can still collect any available balance.',
  waiting: 'Waiting for settlement',
  waitingNote: 'Your share of tips not settled yet.',
  breakdownLabel: 'Settled from tabs',
  settledGross: 'Settled from tabs',
  fee: 'Platform fee (2.5%)',
  net: 'Your share (97.5%)',
  history: 'Account history',
  collected: 'Collected across all your wallets',
  collect: (amount: string) => `Collect ${amount}`,
  nothing: 'Nothing to collect yet. Settled tips show here.',
  none: 'No tab tips to you on this wallet yet.',
  // No count of readers in either note: the server counts a reader's key
  // with this writer, and one reader can hold several keys. A tip that
  // closed unpaid may be paid in part, and that part is in the totals
  // above, so the note speaks only of the part that is not paid.
  unpaid:
    'Some tips were paid only in part, or not paid, when a reader’s tab closed or its key ran out. The unpaid part will not arrive.',
  // No promise: a reader may never add funds.
  shortfall: (amount: string) =>
    `${amount} of what is waiting is from tabs that ran short. Each of those tips can settle only after its reader adds funds.`,
  feeExplainer:
    'These are settled tips to you, on the current wallet and contract on Stellar testnet.',
} as const

/**
 * The tab tip section of the tip dialog (issue #546): one amount for the
 * dialog, sent from the tab or from the wallet.
 */
export const TAB_TIP_DIALOG = {
  heading: 'From your tab',
  /** After the amount: "12.5 XLM free". */
  free: 'free',
  send: (amount: string) => `Send ${amount} from your tab`,
  sending: 'Sending from your tab…',
  /** The wallet button while the tab can send. */
  sendFromWallet: 'Send from your wallet',
  /** The same, with the amount as the reader chose it (#645). */
  sendFromWalletAmount: (amount: string) =>
    `Send ${amount} tip from your wallet`,
  walletHeading: 'From your wallet',
  noTab: 'Tip without a wallet prompt from a prepaid tab.',
  loading: 'Checking your tab…',
  /**
   * Under the amount field while a quick tip is on offer. The limit is set
   * in XLM (`TAB_TIP_MAX`); the dollar figure is that limit at the cached
   * price, a hint in the #670 form, never a real market price (#676).
   */
  maxHint: (xlm: string, usd: string) =>
    `Tab tips go up to ${xlm}, worth about ${usd} if this were real XLM.`,
  aboveMax: (xlm: string, usd: string) => ({
    title: `Tab tips go up to ${xlm}`,
    detail: `That is about ${usd} if this were real XLM. Choose ${usd} or less, or send this amount from your wallet.`,
  }),
  dailyLimit: (left: string) => ({
    title: 'This is over today’s tab limit',
    detail: `You can tip ${left} more from your tab today. Choose a smaller amount, or send this one from your wallet.`,
  }),
  keyLimit: (left: string) => ({
    title: 'This is over this device’s quick-tip limit',
    detail: `This device can tip ${left} more from your tab. Set up quick tips again to raise it, or send this from your wallet.`,
  }),
  chooseAmount: 'Choose an amount first.',
  done: 'Done',
} as const
