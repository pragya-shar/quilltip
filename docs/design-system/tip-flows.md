# Tips paid from a wallet (payments v2)

An article takes a tip through the money layer (`lib/payments/README.md`,
`hooks/payments`) and the system's tip control. The wallet tip sheet
(`lib/walletTip/`) pays one tip straight from the reader's wallet. This page
covers the client code below that sheet.

The older article tip dialog, its passage form, the tip basket, the section
that sent from the tab, and their fixtures are gone. No page loaded them after
the legacy article page was removed. Their server functions stay for pages of
earlier releases that are still open.

- Client: `lib/stellar/v2/tip-calls.ts` (encoder and checks) and
  `lib/stellar/v2/tip-actions.ts` (the run: prepare, check, sign, send,
  record).
- Amounts in cents: `lib/tip/v2/amount.ts`.
- States and copy: [payment-states.md](payment-states.md).
- Lifecycle rules: [06-app-integration.md, section 6.1](../architecture/v2/06-app-integration.md#61-transaction-lifecycle).

## Before signing

The client checks the prepared values against its own configuration and the
request (`checkPreparedTip`): network, Core, token, tipper address, item count
and order, method, time bound, `article_id`, amount against the quote,
`client_ref` uniqueness, and `highlight_id` recomputed from the passage. A
mismatch is recorded as `wallet_rejected: client_check`, and nothing is
signed.

The run never reports a tip as confirmed. After the send, the sheet follows
the receipt (`walletTips.receipt`): the server alone says that it was paid.

## Storage of the removed dialog

`lib/tip/legacyTipStorage.ts` removes what the older dialogs kept in this
browser, at each account change: the tip a sign-in would resume, signed
receipts, a price hint, the basket and the pending tips.
