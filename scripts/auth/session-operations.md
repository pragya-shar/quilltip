# Quilltip session boundaries

This is a coverage contract. Listing an operation does not establish that the check passed. The identity adapter tests cover shared caller checks. Side effects need separate integration tests.

## Money manifest · authorization boundary

Live below means the original server-checked user and session, applicable signer and generation, exact account, network, key and terms. Recheck on the committing mutation's clock, including delegated and scheduled work. Freshness, device proof, consent and wallet verification are separate. A different live session can inspect its owner's outcome but cannot finish an old unaccepted approval. Confirmed retirement returns SESSION_RETIRED before cached answers or retry handling. Stop signing, sending and private display for that pair.

| Operation and functions         | Required boundary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wallet tips                     | walletTips.prepare accepts an actual guest or live caller, never a retired caller downgraded to guest. walletTips.recordSubmitted, walletTips.recordSendFailed and walletTips.receipt have a narrow observer-key exception for that submission after logout. No history, changed attribution or new send. A hash is only a verification lead.                                                                                                                                                                                                                     |
| Owner instructions              | tipsV2.prepareDirectTip, prepareHighlightTip, prepareBatch, recordSubmitted, recordSendFailed, getTipStatus and chain/submissions.recordSubmitted, recordSendFailed, getSubmissionStatus require live owner for personal calls including duplicates.                                                                                                                                                                                                                                                                                                              |
| Wallet preparation              | tabs.prepareOpen, prepareDeposit, prepareRegisterKey, prepareRevokeKey, prepareWithdrawStart and prepareWithdraw require live authority. A wallet-signed transaction can still land independently. Never infer nothing was sent. tabs.refreshAfterWalletConfirmation keeps its quiet no-op on missing authority.                                                                                                                                                                                                                                                  |
| Tab acceptance                  | tabs.prepareTip, releasePrepare, submitTip and tabLedger.prepareTabTip, submitTabTip require live authority through atomic receipt and countersigned cumulative voucher. A prepare, signature or hold alone is not acceptance. firstTips.hold, sign, release, acceptFor, acceptOne, accept, acceptRow, check and giftAsk, practice.askGiftAgain and practiceStore.prepareFirstTip must fence unaccepted work. No new acceptance, grant retry or re-sign after conversion.                                                                                         |
| Status and replay               | balance.acceptedRequests, tabs.recentTipOutcomes, tabs.checkTipRequests and firstTips.state require a live owner. Even valid [] proves no matching accepted IDs in that lookup only. Keep unknown entries pending. On return check original, alternate and prepare IDs. Require exact receipt evidence or conclusive closure. Closed may mean partly paid. Replay only identical accepted evidence. A retired generation's outbox is status-only even on same-user re-entry and other tabs. Preserve ordinary same-authority interruption recovery.               |
| Grants and renewals             | practice.grantFirst, grantDaily, grantKey and sendWhenDeployed require live origin for new work. practiceStore.reserve, claimToSign, grantSessionLive and markSigned must check full authority even for a device-proved renewal or raise. For practiceStore.finish(noSend), recheck at the write that creates spendable credit or combine with the checked reservation. Keep stronger fresh binding for a new key.                                                                                                                                                |
| Sponsorship                     | sponsor.prepare, submit, prepareArticleRegistration, submitArticleRegistration and sponsorStore.reserve, reserveRegistration, recordPrepared, claim, markSigned require live origin through review release and final permission. Serialize both stores’ markSigned with conversion. The committed hash precedes signature in signSendConfirm. It means potentially in flight, never proof of sending. Drain or reconcile only that attempt. Preserve fee hold, hash, terms, expiry and evidence.                                                                  |
| Withdrawal 1 — start or advance | tabWithdraw.request fixes owner and verified destination. tabWithdraw.work and advance(validate, prepare, authorize) must retain original authority, verified wallet, scope and allowance through dispatch. Drain before conversion or pause unapproved work. If conclusively undispatched, reread the amount and require a new press after login. No automatic restart.                                                                                                                                                                                          |
| Withdrawal 2 — finish           | tabSettler.settleDue, tabWithdraw.work and advance(complete, expire) may finish the same unchanged dispatched envelope without login. No retarget, replacement or second allowance. Unknown stays pending. The live owner's tabWithdraw.status must distinguish paused before dispatch from dispatched or unresolved after return. No second button until resolved.                                                                                                                                                                                               |
| Settlement and writer export    | No reader session for proven accepted range only. Apply the accepted-voucher checks at tabLedger.refreshSettleQueue, settlementVoucher, tabSettlement.selectCandidates, begin, recordPrepared, noteAttempt, tabSettler.settleDue, tabSettlement.finish and tabLedger.applyPairSettlement. tabs.writerVoucherPage and getLatestVouchersForWriter need a live verified writer and stuck pairs. Never apply earlier evidence to a later cumulative amount. Leave incomplete history and partial credits outstanding.                                                 |
| Late evidence and fees          | No login for existing authorized evidence in chain/indexer.pollEvents, ingestPage, ingestBackfill, ingestOwnTransaction, redispatch, chain/submissions.verifySubmission, recheckPending, applyVerification, applyArticleVerification, applyRpcFailed, walletTipSweep.run, applyPage, resolveStep, practice.reconcile, sponsor.reconcile, practiceStore.finish, sponsorStore.finish and their fail paths. Verify execution and book fees separately and once. Landed grants may book but may not trigger another tip. No extension to new grants or noSend credit. |

## Public operation index

### SDK lifecycle

Provider proof, recovery and refresh, sign-out cleanup and status. HTTP callbacks use auth.addHttpRoutes.

- `auth` — signIn, signOut, isAuthenticated

### Account and consent

Live for personal fields, account changes, feedback and confirmation. Public profile fields and signed-out handle availability remain public.

- `users` — getCurrentUser, getUserByUsername, updateProfile, clearAvatar, completeOnboarding, getUserStats
- `handles` — checkHandle, checkHandleSignedOut, suggestHandle, changeHandle, keepFirstProfile
- `feedback` — submit
- `confirm` — confirmPassword, sessionIsFresh

### Sign-in and keys

Live for account management, signer and address changes. First registration, registration status, login challenge and registration outcome use their own checks.

- `passkeys` — beginRegistration, beginSignIn, beginAddPasskey, lostPasskeyOutcome, registrationIsOpen, addPasskey, myPasskey
- `passkeyAccountStore` — retryMyAccount
- `passkeyBackupPublic` — myPasskeys, inspectAccount, startAddBackup, submitAddCandidate, completeAddProofAndPrepare, submitAdd, previewRemoval, prepareRemoval, submitRemoval, cancelPrepared, cancelAddEnrollment, beginProveBackup, completeProveBackup
- `walletLink` — createWalletChallenge, verifyWalletChallenge, getMyWalletLink

### Pocket and earnings

Live for personal balances, activity, receipts and withdrawals. Public terms remain public.

- `balance` — session, tipRevision, tipContext, acceptedRequests, depositReceipt, publicTipTerms
- `earnings` — mine
- `activity` — mine, mineOnArticle, mineDirect, sent, tippedWords, wordsNow
- `supporters` — mine
- `tabActivity` — getTabSettlement, getMyTabTips, getMyTabEarnings
- `tabWithdraw` — status, request
- `tabs` — prepareTip, releasePrepare, submitTip, refreshAfterWalletConfirmation, checkTipRequests, prepareOpen, prepareDeposit, prepareRegisterKey, prepareRevokeKey, prepareWithdrawStart, prepareWithdraw, recentTipOutcomes, writerVoucherPage, readerKeyPage, readerPairPage, getMyTab, getWriterPending, getLatestVouchersForWriter

### Tips and settlement

Live for personal reads and instructions. Public terms and public aggregates remain public. Independent server settlement is a separate path.

- `tips` — getUserSentTips, listMySentTips, getUserReceivedTips, listMyReceivedTips, getAuthorEarnings, getMyEarningsSummary
- `tipsV2` — prepareDirectTip, prepareHighlightTip, prepareBatch, recordSubmitted, recordSendFailed, getTipStatus, getTipEligibility
- `walletTips` — terms, prepare, recordSubmitted, recordSendFailed, receipt
- `highlightTips` — getByTipper, listMySent, getByAuthor, listMyReceived, getOwnArticlePassageStats
- `thanks` — say, forReceipts, pending, received
- `firstTips` — hold, sign, release, state
- `savedTips` — save, sign, mine, drop, release, signedOut, seen

### Device consent and sponsorship

Live for personal eligibility, spending authority, authorization and retries. Public availability flags remain public.

- `practice` — warm, grantFirst, grantDaily, grantKey
- `practiceStore` — renewalChallenge, firstGateAgrees
- `practiceOffer` — offer
- `sponsor` — prepare, submit, prepareArticleRegistration, submitArticleRegistration
- `sponsorStore` — getSignerReadiness, passkeyTipAvailable, passkeyWriterAvailability

### Chain and operator views

Live for account and operator actions and private reads. Keep operator restrictions. Public configuration and availability only on explicitly public projections.

- `chain/config` — getChainConfig
- `chain/articles` — prepareRegistration, prepareContentUpdate, prepareAuthorProposal, prepareAuthorAccept, getRegistration, getArticleTipAvailability
- `chain/submissions` — recordSubmitted, recordSendFailed, getSubmissionStatus
- `chain/indexer` — getIndexerStatus
- `chain/review` — getFlaggedTips
- `chain/settlerStatus` — getSettlerFreshness
- `chain/tabOutside` — getOutsideTabActivity
- `chain/tabReadiness` — getTabReadiness
- `chain/tabReconcile` — getStaleReserves
- `chain/tokenReadiness` — getTokenReadiness

### Publishing and uploads

Live for drafts, edits, private previews, upload grants and attachment. Public article content and published assets stay public. OPTIONS is transport only.

- `articleCredits` — libraryOpen, libraryTexts
- `articles` — listArticles, scanReadingRoomSearch, loadReadingRoomSearchPage, loadReadingRoomWriterOptions, getReadNextArticles, listBrowseTags, listBrowseAuthors, getContinueReadingArticle, getArticleVersion, getArticleBySlug, listSitemapEntries, getArticleById, getUserDrafts, getCreatorRecentWork, getCreatorWorkspaceSummary, createArticle, updateArticle, deleteArticle, saveDraft
- `write` — desk, saveDraft, publish, deskDrafts, deskPublished
- `publishing` — registrationState
- `uploads` — generateUploadUrl, storeFileMetadata, getFileUrl, getUserUploads, deleteFile, updateUserAvatar, updateArticleCoverImage
- `uploadIngress` — issueTicket
- `uploadHttp` — options, upload

### Personal reading and social activity

Live for personal saves, private data and attributed changes. Public passages and public pages remain public. Preserve the separate rate-limited anonymous share flow.

- `counts` — article, mySharedLines
- `follows` — set, state
- `highlights` — getMyKeptLines, getArticleHighlights, getUserHighlights, createHighlight, updateHighlight, deleteHighlight, restoreHighlight, getPassageContext, setPassageAppreciation
- `passages` — forArticle, paidLines, byWriter
- `shares` — create, resolve
- `shelf` — keptLines, you
- `today` — opening, latestDraft, followedNew
- `writerLines` — forArticle, mine
- `writerPage` — page, isOwn

### Collectibles

Live for personal views, preparation and transfer. Public metadata and public ownership views remain public.

- `nfts` — getNFTsByOwner, getNFTsByOwnerPaginated, getNFTByArticle, getUserMintedNFTs, getUserMintedNFTsPaginated
- `nftsV2` — getMintEligibility, getMintProgress, prepareMint, prepareTransfer, getNftSubmissionStatus, getTokenMetadata
- `nftAutoMintStore` — deskStatus

### Discovery and contact

Public projections and explicit signed-out requests only. No inherited identity.

- `publicRoutes` — resolvePublicRoute, publicRouteExists
- `search` — find
- `permanentStorage` — isEnabled
- `waitlist` — join, volunteer
- `xlmPrice` — getCachedXlmPrice
