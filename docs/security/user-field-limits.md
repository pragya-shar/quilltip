# User row text limits

Every text field that a request can write to a user row (`users` in
`convex/schema.ts`), with its limit and where the limit is held (#930).
Values are trimmed before the check and stored trimmed, unless the table
says otherwise.

| Field                           | Limit                                                                                     | Written by                                                                                                      | Where the limit is held                                                 |
| ------------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `name`                          | 50 characters                                                                             | `users:updateProfile`                                                                                           | `PROFILE_NAME_MAX_LENGTH`, `lib/profile/profileRules.ts`                |
| `name`                          | 50 characters                                                                             | sign-up (`auth:signIn`, flow `signUp`)                                                                          | `PROFILE_NAME_MAX_LENGTH`, the same file; the sign-up form holds 50 too |
| `bio`                           | 500 characters                                                                            | `users:updateProfile`                                                                                           | `PROFILE_BIO_MAX_LENGTH`, the same file                                 |
| `avatar`                        | 512 characters, and an address in the deployment's own storage                            | `users:updateProfile`                                                                                           | `PROFILE_AVATAR_MAX_LENGTH`, the same file; `isOwnStorageAddress`       |
| `avatar`                        | the address storage gives (`https://<deployment>/api/storage/<id>`, about 100 characters) | `uploads:updateUserAvatar`                                                                                      | Not a request value: `ctx.storage.getUrl` builds it                     |
| `username`, `usernameLower`     | 3 to 30 characters, letters, digits and `_`                                               | `handles:changeHandle`; sign-up generates a 20-character handle                                                 | `HANDLE_MAX_LENGTH`, `lib/profile/handleRules.ts`                       |
| `email`                         | 254 characters                                                                            | sign-up                                                                                                         | `EMAIL_MAX_LENGTH`, `convex/lib/email.ts`                               |
| `stellarAddress`                | a 56-character account address                                                            | `walletLink:verifyWalletChallenge` (the address the wallet signed for); `users:updateProfile` can only clear it | The challenge's strkey check                                            |
| `stellarAddressVerifiedNetwork` | the backend's network passphrase                                                          | `walletLink:verifyWalletChallenge`                                                                              | Not a request value                                                     |

The other fields of the row are numbers, booleans or set by internal
functions only.

At sign-up, the name and email limits are checked before the check for an
email that already has an account. A refusal for length therefore says
nothing about whether an account exists. This order is intended.

## Existing rows

`userFieldLimits:countUserFieldsOverLimit` is a read-only check. It counts
the rows whose stored value is above each limit, and the profile photo
addresses stored with spaces at either end. It prints counts and the limits
only: no value, id, name, email or address.

It runs through the read-only tool (see [Running the counts](#running-the-counts)).
The owner decides who runs it and on which deployment.

What to do with a count above zero:

- `avatar` or `avatarUntrimmed`: the next save of the profile photo stores a
  value within the limit. To fix a row now, upload the photo again or clear
  it (`users:clearAvatar` as that user, or an approved data step).
- `name` (above 50): a name stored when sign-up allowed up to 80. It stays
  readable and shows as given. The profile form checks and sends only the
  fields that changed, so the account can still save its bio, photo and
  handle. Only when the name itself is edited does the form show "Display
  name can be up to 50 characters." until it is shorter. It does not block a
  release step; see [Running the counts](#running-the-counts).
- Any other count: report it before any change; no write path can produce
  it today.

## Copies in other tables

Some rows keep a copy of a user's profile photo address, name or handle,
taken from the user row, or from an article's copy, when the row is
written. A copy is never written from a request value.

| Table                                      | Copied fields                                                    | Written by                                                                                                                                                                          |
| ------------------------------------------ | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `articles`                                 | `authorAvatar`, `authorName`, `authorUsername`                   | `articles:createArticle` and `articles:saveDraft`, from the author's row; `handles:changeHandle` rewrites `authorUsername`                                                          |
| `readingRoomArticles`                      | `authorName`, `authorUsername`                                   | `convex/lib/readingRoomIndex.ts`, from the article's copies                                                                                                                         |
| `highlights`                               | `userAvatar`, `userName`, `articleAuthor` (the article's handle) | `highlights:createHighlight`, from the reader's row and the article's copy                                                                                                          |
| `tips`, `highlightTips`                    | `tipperAvatar`, `tipperName`, `authorAvatar`, `authorName`       | tip preparation (`convex/lib/chain/tipPrepare.ts`) and tab tips (`convex/lib/chain/tabLedger.ts`), from both users' rows; a name copy is the name, or the handle when there is none |
| `articleTipIntents`, `highlightTipIntents` | the same four                                                    | No current write path; older rows only                                                                                                                                              |
| `usernameHistory`                          | `username`, `usernameLower`                                      | `handles:changeHandle`: the handle a writer had before a rename, kept after the user row changes                                                                                    |

`userFieldLimits:countUserCopiesOverLimit` is a read-only check of these
copies. Per table, it counts the rows and the rows whose copy is above the
limit: 512 characters for a photo address, 50 for a name and 30 for a
handle. It prints counts and the
limits only: no value, id, name or address.

It runs through the read-only tool too, under the same rules as the user
row check.

Derived text, not counted:

- `readingRoomArticles.grams` and `readingRoomWriters.grams` are search
  tokens built from the title, the name and the handle
  (`convex/lib/readingRoomIndex.ts`). Text above 1,024 characters gives no
  grams and marks the row `oversized`, so they are capped at 1,024.

Outside this check:

- `authAccounts.providerAccountId` and the sign-up and reset rate-limit keys
  hold the email as typed at sign-in, written by the auth library from the
  request, not copied from the user row.
- The Arweave record of a published article carries `authorUsername`. It
  is stored outside the database and is permanent.

### Are new copies bounded?

Only when the source they come from is. Every copy site reads the current
user row, or an article's copy of it, and the limits apply when a user row
is written. A user row stored before the limits can still hold a longer
photo address, name or handle, and a copy taken from it today is as long.
`usernameHistory` keeps old handles by design, so a user row within the
limit now does not bound it. New copies are bounded once no user row is
above a limit: run `countUserFieldsOverLimit` first.

The smallest fix, if that count is above zero: one approved data step that
clears each user row's photo address above the limit (the user uploads it
again). Names above 50 and handles above 30 are changed only with the
owner's decision. A copy already stored keeps its value until its row is
written again.

### What to do with the copy counts

- Two copies are read back where a reader sees them:
  `readingRoomArticles.authorName` is copied from the article's copy, and
  `highlights.userName` is shown when the user row has no name
  (`convex/highlights.ts`, where highlights are listed). Both counts must be
  zero, and that holds only after the limits are deployed and the user row
  counts are zero; check them in that order.
- A name copy (`authorName`, `tipperName`, `userName`) keeps a name of 51 to
  80 after its source is shortened, until the copy's own row is written
  again. So a name copy count can stay above zero after the user row's
  `name` count is zero.
- Any other count above zero: report it before any change.

## Running the counts

Both counts are in the read-only tool's list
([chain runbook](../operations/chain-runbook.md#read-only-operations-on-the-live-deployment)).
Each takes no argument; the tool refuses any argument before it takes the
lock, builds or runs anything, and its log names the function only. The
tool prints what the function returns: the counts and the limits.

The order:

1. Deploy the limits: a deployed commit that contains the limits, both
   count actions and their entries in the read-only tool. A commit of
   staging from before this change has neither the copy count nor the
   entries, so the tool refuses both functions there.
2. Run the user row count, `countUserFieldsOverLimit`.
3. Run the copy count, `countUserCopiesOverLimit`.

For each count, the dry mode first, then the run, in the shell set up as
the runbook shows. `check` evaluates the approval and the operation from
local state and sends nothing; `run` calls the function.

```bash
CONVEX_DEPLOY_KEY="$LIVE_READ_KEY" QUILLTIP_LIVE_BACKEND_OPERATIONAL_APPROVAL=upbeat-mockingbird-579 \
  npx bun@1.4.4 scripts/live-read.ts check userFieldLimits:countUserFieldsOverLimit
CONVEX_DEPLOY_KEY="$LIVE_READ_KEY" QUILLTIP_LIVE_BACKEND_OPERATIONAL_APPROVAL=upbeat-mockingbird-579 \
  npx bun@1.4.4 scripts/live-read.ts run userFieldLimits:countUserFieldsOverLimit
CONVEX_DEPLOY_KEY="$LIVE_READ_KEY" QUILLTIP_LIVE_BACKEND_OPERATIONAL_APPROVAL=upbeat-mockingbird-579 \
  npx bun@1.4.4 scripts/live-read.ts check userFieldLimits:countUserCopiesOverLimit
CONVEX_DEPLOY_KEY="$LIVE_READ_KEY" QUILLTIP_LIVE_BACKEND_OPERATIONAL_APPROVAL=upbeat-mockingbird-579 \
  npx bun@1.4.4 scripts/live-read.ts run userFieldLimits:countUserCopiesOverLimit
```

Which numbers must be zero:

- In the user row count, every number in `counts` except `rows` and
  `name`.
- In the copy count, every number in each table's `over` except the name
  copies (`authorName`, `tipperName`, `userName`).
- `rows`, in either count, is the number of rows read, not a count above a
  limit, and is expected to be above zero.

A non-zero `name`, or a non-zero name copy, means a name of 51 to 80
characters stored when sign-up still allowed 80, or a copy of one. Nothing
breaks: the name stays readable and shows as given, the account saves its
other fields, and an edit of the name is held to 50. It does not block a
release step; report the count before any change to those rows.

The counts have no separate number for names above 80. A deployment that
was never counted before the single limit can hold such a name. Count it
first with the earlier release, which reported names above 80 apart
(`nameSignUp`), or read its name lengths by hand.

No step that corrects existing values exists. One is built only if a count
is above zero after the limits are deployed, and it then gets its own
window. The offline read of a live snapshot on 30 November found zero for
every count. It held name copies to 80 characters, the limit then; at the
limit of 50 the result holds, because the longest name it found was 32
characters.

If a count prints "A page was not read in full, so the count stops without
a result." instead of the counts and limits, it gave no result. Convex read
too much data for one page and could not promise the page was complete, so
the count stopped rather than report numbers that might miss rows. Treat it
as not zero: report it, and do not go on as if the count were clean.
