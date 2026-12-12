/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as activity from "../activity.js";
import type * as articleImageHosts from "../articleImageHosts.js";
import type * as articles from "../articles.js";
import type * as arweave from "../arweave.js";
import type * as arweaveHelpers from "../arweaveHelpers.js";
import type * as auth from "../auth.js";
import type * as authorEarningsBackfill from "../authorEarningsBackfill.js";
import type * as balance from "../balance.js";
import type * as balanceBackfill from "../balanceBackfill.js";
import type * as betaMetrics from "../betaMetrics.js";
import type * as chain_articles from "../chain/articles.js";
import type * as chain_backfill from "../chain/backfill.js";
import type * as chain_config from "../chain/config.js";
import type * as chain_indexer from "../chain/indexer.js";
import type * as chain_review from "../chain/review.js";
import type * as chain_settlerStatus from "../chain/settlerStatus.js";
import type * as chain_submissions from "../chain/submissions.js";
import type * as chain_tabClaims from "../chain/tabClaims.js";
import type * as chain_tabOutside from "../chain/tabOutside.js";
import type * as chain_tabReadiness from "../chain/tabReadiness.js";
import type * as chain_tabReconcile from "../chain/tabReconcile.js";
import type * as chain_tabStateWatch from "../chain/tabStateWatch.js";
import type * as chain_tokenReadiness from "../chain/tokenReadiness.js";
import type * as confirm from "../confirm.js";
import type * as counts from "../counts.js";
import type * as crons from "../crons.js";
import type * as earnings from "../earnings.js";
import type * as earningsTotalsBackfill from "../earningsTotalsBackfill.js";
import type * as feedback from "../feedback.js";
import type * as handles from "../handles.js";
import type * as highlightTips from "../highlightTips.js";
import type * as highlights from "../highlights.js";
import type * as http from "../http.js";
import type * as legacyTipCleanup from "../legacyTipCleanup.js";
import type * as lib_articleBrowseSort from "../lib/articleBrowseSort.js";
import type * as lib_articleContent from "../lib/articleContent.js";
import type * as lib_articleImages from "../lib/articleImages.js";
import type * as lib_articleListing from "../lib/articleListing.js";
import type * as lib_articleListingReady from "../lib/articleListingReady.js";
import type * as lib_articlePreview from "../lib/articlePreview.js";
import type * as lib_articleSearch from "../lib/articleSearch.js";
import type * as lib_articleSlug from "../lib/articleSlug.js";
import type * as lib_articleTitle from "../lib/articleTitle.js";
import type * as lib_authorEarnings from "../lib/authorEarnings.js";
import type * as lib_chain_articleEvents from "../lib/chain/articleEvents.js";
import type * as lib_chain_articleStore from "../lib/chain/articleStore.js";
import type * as lib_chain_balanceFigures from "../lib/chain/balanceFigures.js";
import type * as lib_chain_balanceRecount from "../lib/chain/balanceRecount.js";
import type * as lib_chain_canonicalJson from "../lib/chain/canonicalJson.js";
import type * as lib_chain_coreEventHandlers from "../lib/chain/coreEventHandlers.js";
import type * as lib_chain_env from "../lib/chain/env.js";
import type * as lib_chain_events from "../lib/chain/events.js";
import type * as lib_chain_fees from "../lib/chain/fees.js";
import type * as lib_chain_ids from "../lib/chain/ids.js";
import type * as lib_chain_keyProtection from "../lib/chain/keyProtection.js";
import type * as lib_chain_indexerStore from "../lib/chain/indexerStore.js";
import type * as lib_chain_lease from "../lib/chain/lease.js";
import type * as lib_chain_nftEventHandlers from "../lib/chain/nftEventHandlers.js";
import type * as lib_chain_nftEvents from "../lib/chain/nftEvents.js";
import type * as lib_chain_nftSchema from "../lib/chain/nftSchema.js";
import type * as lib_chain_nftStore from "../lib/chain/nftStore.js";
import type * as lib_chain_practiceMatch from "../lib/chain/practiceMatch.js";
import type * as lib_chain_rpc from "../lib/chain/rpc.js";
import type * as lib_chain_settleSchedule from "../lib/chain/settleSchedule.js";
import type * as lib_chain_settlementStore from "../lib/chain/settlementStore.js";
import type * as lib_chain_settlementSubmitter from "../lib/chain/settlementSubmitter.js";
import type * as lib_chain_settler from "../lib/chain/settler.js";
import type * as lib_chain_splits from "../lib/chain/splits.js";
import type * as lib_chain_submissionStore from "../lib/chain/submissionStore.js";
import type * as lib_chain_tabEventHandlers from "../lib/chain/tabEventHandlers.js";
import type * as lib_chain_tabLedger from "../lib/chain/tabLedger.js";
import type * as lib_chain_tabOutside from "../lib/chain/tabOutside.js";
import type * as lib_chain_tabReadiness from "../lib/chain/tabReadiness.js";
import type * as lib_chain_tipPlan from "../lib/chain/tipPlan.js";
import type * as lib_chain_tipPrepare from "../lib/chain/tipPrepare.js";
import type * as lib_chain_tokenShares from "../lib/chain/tokenShares.js";
import type * as lib_chain_tokenTabState from "../lib/chain/tokenTabState.js";
import type * as lib_chain_tokens from "../lib/chain/tokens.js";
import type * as lib_chain_verify from "../lib/chain/verify.js";
import type * as lib_chain_voucher from "../lib/chain/voucher.js";
import type * as lib_counts_public from "../lib/counts/public.js";
import type * as lib_counts_shareSource from "../lib/counts/shareSource.js";
import type * as lib_counts_sync from "../lib/counts/sync.js";
import type * as lib_constants from "../lib/constants.js";
import type * as lib_email from "../lib/email.js";
import type * as lib_enrich from "../lib/enrich.js";
import type * as lib_fixedWindowLimit from "../lib/fixedWindowLimit.js";
import type * as lib_freshSession from "../lib/freshSession.js";
import type * as lib_handleOwner from "../lib/handleOwner.js";
import type * as lib_highlightHash from "../lib/highlightHash.js";
import type * as lib_imageUpload from "../lib/imageUpload.js";
import type * as lib_internalAccounts from "../lib/internalAccounts.js";
import type * as lib_lifetimeEarnings from "../lib/lifetimeEarnings.js";
import type * as lib_lifetimeTotalsFields from "../lib/lifetimeTotalsFields.js";
import type * as lib_moneyViews from "../lib/moneyViews.js";
import type * as lib_networkGuard from "../lib/networkGuard.js";
import type * as lib_passkey_account from "../lib/passkey/account.js";
import type * as lib_passkey_accountOf from "../lib/passkey/accountOf.js";
import type * as lib_passkey_callerGate from "../lib/passkey/callerGate.js";
import type * as lib_passkey_config from "../lib/passkey/config.js";
import type * as lib_passkey_deploy from "../lib/passkey/deploy.js";
import type * as lib_passkey_messages from "../lib/passkey/messages.js";
import type * as lib_passkey_signInChallenge from "../lib/passkey/signInChallenge.js";
import type * as lib_passkey_webauthn from "../lib/passkey/webauthn.js";
import type * as lib_passwordResetEmail from "../lib/passwordResetEmail.js";
import type * as lib_practiceConfig from "../lib/practiceConfig.js";
import type * as lib_practiceTotals from "../lib/practiceTotals.js";
import type * as lib_publishedArticle from "../lib/publishedArticle.js";
import type * as lib_readingRoomIndex from "../lib/readingRoomIndex.js";
import type * as lib_signInAgain from "../lib/signInAgain.js";
import type * as lib_sponsor_clientError from "../lib/sponsor/clientError.js";
import type * as lib_sponsor_policy from "../lib/sponsor/policy.js";
import type * as lib_sponsor_run from "../lib/sponsor/run.js";
import type * as lib_stellarNetwork from "../lib/stellarNetwork.js";
import type * as lib_testAccounts from "../lib/testAccounts.js";
import type * as lib_tipArticleSummary from "../lib/tipArticleSummary.js";
import type * as lib_tipReads from "../lib/tipReads.js";
import type * as lib_tiptapContent from "../lib/tiptapContent.js";
import type * as lib_todayOpening from "../lib/todayOpening.js";
import type * as lib_uploadReferences from "../lib/uploadReferences.js";
import type * as lib_v2Earnings from "../lib/v2Earnings.js";
import type * as lib_verifiedTips from "../lib/verifiedTips.js";
import type * as lib_walletChallenge from "../lib/walletChallenge.js";
import type * as lib_walletVerification from "../lib/walletVerification.js";
import type * as lib_write_clientIds from "../lib/write/clientIds.js";
import type * as lib_write_clock from "../lib/write/clock.js";
import type * as lib_write_deskRow from "../lib/write/deskRow.js";
import type * as lib_write_document from "../lib/write/document.js";
import type * as lib_xlmPrice from "../lib/xlmPrice.js";
import type * as nfts from "../nfts.js";
import type * as nftsV2 from "../nftsV2.js";
import type * as passages from "../passages.js";
import type * as passkeyAccountStore from "../passkeyAccountStore.js";
import type * as passkeyDeploy from "../passkeyDeploy.js";
import type * as passkeys from "../passkeys.js";
import type * as passwordReset from "../passwordReset.js";
import type * as practice from "../practice.js";
import type * as practiceOffer from "../practiceOffer.js";
import type * as practiceStore from "../practiceStore.js";
import type * as permanentStorage from "../permanentStorage.js";
import type * as publicRoutes from "../publicRoutes.js";
import type * as publishing from "../publishing.js";
import type * as readingRoomIndex from "../readingRoomIndex.js";
import type * as schema_confirmations from "../schema/confirmations.js";
import type * as schema_counts from "../schema/counts.js";
import type * as schema_passages from "../schema/passages.js";
import type * as schema_passkeys from "../schema/passkeys.js";
import type * as schema_practice from "../schema/practice.js";
import type * as schema_sponsor from "../schema/sponsor.js";
import type * as schema_tokens from "../schema/tokens.js";
import type * as schema_write from "../schema/write.js";
import type * as search from "../search.js";
import type * as shares from "../shares.js";
import type * as shelf from "../shelf.js";
import type * as sponsor from "../sponsor.js";
import type * as sponsorStore from "../sponsorStore.js";
import type * as tabActivity from "../tabActivity.js";
import type * as tabSettlement from "../tabSettlement.js";
import type * as tabSettler from "../tabSettler.js";
import type * as tabWithdraw from "../tabWithdraw.js";
import type * as tabs from "../tabs.js";
import type * as testAccounts from "../testAccounts.js";
import type * as tipEarnings from "../tipEarnings.js";
import type * as tips from "../tips.js";
import type * as tipsV2 from "../tipsV2.js";
import type * as today from "../today.js";
import type * as unpublishedRows from "../unpublishedRows.js";
import type * as uploadHttp from "../uploadHttp.js";
import type * as uploadIngress from "../uploadIngress.js";
import type * as uploadTickets from "../uploadTickets.js";
import type * as uploads from "../uploads.js";
import type * as users from "../users.js";
import type * as waitlist from "../waitlist.js";
import type * as walletLink from "../walletLink.js";
import type * as windowCounts from "../windowCounts.js";
import type * as write from "../write.js";
import type * as writerLines from "../writerLines.js";
import type * as writerPage from "../writerPage.js";
import type * as xlmPrice from "../xlmPrice.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  activity: typeof activity;
  articleImageHosts: typeof articleImageHosts;
  articles: typeof articles;
  arweave: typeof arweave;
  arweaveHelpers: typeof arweaveHelpers;
  auth: typeof auth;
  authorEarningsBackfill: typeof authorEarningsBackfill;
  balance: typeof balance;
  balanceBackfill: typeof balanceBackfill;
  betaMetrics: typeof betaMetrics;
  "chain/articles": typeof chain_articles;
  "chain/backfill": typeof chain_backfill;
  "chain/config": typeof chain_config;
  "chain/indexer": typeof chain_indexer;
  "chain/review": typeof chain_review;
  "chain/settlerStatus": typeof chain_settlerStatus;
  "chain/submissions": typeof chain_submissions;
  "chain/tabClaims": typeof chain_tabClaims;
  "chain/tabOutside": typeof chain_tabOutside;
  "chain/tabReadiness": typeof chain_tabReadiness;
  "chain/tabReconcile": typeof chain_tabReconcile;
  "chain/tabStateWatch": typeof chain_tabStateWatch;
  "chain/tokenReadiness": typeof chain_tokenReadiness;
  confirm: typeof confirm;
  counts: typeof counts;
  crons: typeof crons;
  earnings: typeof earnings;
  earningsTotalsBackfill: typeof earningsTotalsBackfill;
  feedback: typeof feedback;
  handles: typeof handles;
  highlightTips: typeof highlightTips;
  highlights: typeof highlights;
  http: typeof http;
  legacyTipCleanup: typeof legacyTipCleanup;
  "lib/articleBrowseSort": typeof lib_articleBrowseSort;
  "lib/articleContent": typeof lib_articleContent;
  "lib/articleImages": typeof lib_articleImages;
  "lib/articleListing": typeof lib_articleListing;
  "lib/articleListingReady": typeof lib_articleListingReady;
  "lib/articlePreview": typeof lib_articlePreview;
  "lib/articleSearch": typeof lib_articleSearch;
  "lib/articleSlug": typeof lib_articleSlug;
  "lib/articleTitle": typeof lib_articleTitle;
  "lib/authorEarnings": typeof lib_authorEarnings;
  "lib/chain/articleEvents": typeof lib_chain_articleEvents;
  "lib/chain/articleStore": typeof lib_chain_articleStore;
  "lib/chain/balanceFigures": typeof lib_chain_balanceFigures;
  "lib/chain/balanceRecount": typeof lib_chain_balanceRecount;
  "lib/chain/canonicalJson": typeof lib_chain_canonicalJson;
  "lib/chain/coreEventHandlers": typeof lib_chain_coreEventHandlers;
  "lib/chain/env": typeof lib_chain_env;
  "lib/chain/events": typeof lib_chain_events;
  "lib/chain/fees": typeof lib_chain_fees;
  "lib/chain/ids": typeof lib_chain_ids;
  "lib/chain/keyProtection": typeof lib_chain_keyProtection;
  "lib/chain/indexerStore": typeof lib_chain_indexerStore;
  "lib/chain/lease": typeof lib_chain_lease;
  "lib/chain/nftEventHandlers": typeof lib_chain_nftEventHandlers;
  "lib/chain/nftEvents": typeof lib_chain_nftEvents;
  "lib/chain/nftSchema": typeof lib_chain_nftSchema;
  "lib/chain/nftStore": typeof lib_chain_nftStore;
  "lib/chain/practiceMatch": typeof lib_chain_practiceMatch;
  "lib/chain/rpc": typeof lib_chain_rpc;
  "lib/chain/settleSchedule": typeof lib_chain_settleSchedule;
  "lib/chain/settlementStore": typeof lib_chain_settlementStore;
  "lib/chain/settlementSubmitter": typeof lib_chain_settlementSubmitter;
  "lib/chain/settler": typeof lib_chain_settler;
  "lib/chain/splits": typeof lib_chain_splits;
  "lib/chain/submissionStore": typeof lib_chain_submissionStore;
  "lib/chain/tabEventHandlers": typeof lib_chain_tabEventHandlers;
  "lib/chain/tabLedger": typeof lib_chain_tabLedger;
  "lib/chain/tabOutside": typeof lib_chain_tabOutside;
  "lib/chain/tabReadiness": typeof lib_chain_tabReadiness;
  "lib/chain/tipPlan": typeof lib_chain_tipPlan;
  "lib/chain/tipPrepare": typeof lib_chain_tipPrepare;
  "lib/chain/tokenShares": typeof lib_chain_tokenShares;
  "lib/chain/tokenTabState": typeof lib_chain_tokenTabState;
  "lib/chain/tokens": typeof lib_chain_tokens;
  "lib/chain/verify": typeof lib_chain_verify;
  "lib/chain/voucher": typeof lib_chain_voucher;
  "lib/counts/public": typeof lib_counts_public;
  "lib/counts/shareSource": typeof lib_counts_shareSource;
  "lib/counts/sync": typeof lib_counts_sync;
  "lib/constants": typeof lib_constants;
  "lib/email": typeof lib_email;
  "lib/enrich": typeof lib_enrich;
  "lib/fixedWindowLimit": typeof lib_fixedWindowLimit;
  "lib/freshSession": typeof lib_freshSession;
  "lib/handleOwner": typeof lib_handleOwner;
  "lib/highlightHash": typeof lib_highlightHash;
  "lib/imageUpload": typeof lib_imageUpload;
  "lib/internalAccounts": typeof lib_internalAccounts;
  "lib/lifetimeEarnings": typeof lib_lifetimeEarnings;
  "lib/lifetimeTotalsFields": typeof lib_lifetimeTotalsFields;
  "lib/moneyViews": typeof lib_moneyViews;
  "lib/networkGuard": typeof lib_networkGuard;
  "lib/passkey/account": typeof lib_passkey_account;
  "lib/passkey/accountOf": typeof lib_passkey_accountOf;
  "lib/passkey/callerGate": typeof lib_passkey_callerGate;
  "lib/passkey/config": typeof lib_passkey_config;
  "lib/passkey/deploy": typeof lib_passkey_deploy;
  "lib/passkey/messages": typeof lib_passkey_messages;
  "lib/passkey/signInChallenge": typeof lib_passkey_signInChallenge;
  "lib/passkey/webauthn": typeof lib_passkey_webauthn;
  "lib/passwordResetEmail": typeof lib_passwordResetEmail;
  "lib/practiceConfig": typeof lib_practiceConfig;
  "lib/practiceTotals": typeof lib_practiceTotals;
  "lib/publishedArticle": typeof lib_publishedArticle;
  "lib/readingRoomIndex": typeof lib_readingRoomIndex;
  "lib/signInAgain": typeof lib_signInAgain;
  "lib/sponsor/clientError": typeof lib_sponsor_clientError;
  "lib/sponsor/policy": typeof lib_sponsor_policy;
  "lib/sponsor/run": typeof lib_sponsor_run;
  "lib/stellarNetwork": typeof lib_stellarNetwork;
  "lib/testAccounts": typeof lib_testAccounts;
  "lib/tipArticleSummary": typeof lib_tipArticleSummary;
  "lib/tipReads": typeof lib_tipReads;
  "lib/tiptapContent": typeof lib_tiptapContent;
  "lib/todayOpening": typeof lib_todayOpening;
  "lib/uploadReferences": typeof lib_uploadReferences;
  "lib/v2Earnings": typeof lib_v2Earnings;
  "lib/verifiedTips": typeof lib_verifiedTips;
  "lib/walletChallenge": typeof lib_walletChallenge;
  "lib/walletVerification": typeof lib_walletVerification;
  "lib/write/clientIds": typeof lib_write_clientIds;
  "lib/write/clock": typeof lib_write_clock;
  "lib/write/deskRow": typeof lib_write_deskRow;
  "lib/write/document": typeof lib_write_document;
  "lib/xlmPrice": typeof lib_xlmPrice;
  nfts: typeof nfts;
  nftsV2: typeof nftsV2;
  passages: typeof passages;
  passkeyAccountStore: typeof passkeyAccountStore;
  passkeyDeploy: typeof passkeyDeploy;
  passkeys: typeof passkeys;
  passwordReset: typeof passwordReset;
  practice: typeof practice;
  practiceOffer: typeof practiceOffer;
  practiceStore: typeof practiceStore;
  permanentStorage: typeof permanentStorage;
  publicRoutes: typeof publicRoutes;
  publishing: typeof publishing;
  readingRoomIndex: typeof readingRoomIndex;
  "schema/confirmations": typeof schema_confirmations;
  "schema/counts": typeof schema_counts;
  "schema/passages": typeof schema_passages;
  "schema/passkeys": typeof schema_passkeys;
  "schema/practice": typeof schema_practice;
  "schema/sponsor": typeof schema_sponsor;
  "schema/tokens": typeof schema_tokens;
  "schema/write": typeof schema_write;
  search: typeof search;
  shares: typeof shares;
  shelf: typeof shelf;
  sponsor: typeof sponsor;
  sponsorStore: typeof sponsorStore;
  tabActivity: typeof tabActivity;
  tabSettlement: typeof tabSettlement;
  tabSettler: typeof tabSettler;
  tabWithdraw: typeof tabWithdraw;
  tabs: typeof tabs;
  testAccounts: typeof testAccounts;
  tipEarnings: typeof tipEarnings;
  tips: typeof tips;
  tipsV2: typeof tipsV2;
  today: typeof today;
  unpublishedRows: typeof unpublishedRows;
  uploadHttp: typeof uploadHttp;
  uploadIngress: typeof uploadIngress;
  uploadTickets: typeof uploadTickets;
  uploads: typeof uploads;
  users: typeof users;
  waitlist: typeof waitlist;
  walletLink: typeof walletLink;
  windowCounts: typeof windowCounts;
  write: typeof write;
  writerLines: typeof writerLines;
  writerPage: typeof writerPage;
  xlmPrice: typeof xlmPrice;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
