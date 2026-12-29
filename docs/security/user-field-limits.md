# User field limits

Lengths use UTF-16 code units, counted after the field is cleaned or folded.

| Stored field              | Limit     |
| ------------------------- | --------- |
| Display name              | 50 units  |
| Bio                       | 500 units |
| Handle and lookup handle  | 30 units  |
| Account and profile email | 254 units |
| Profile photo URL         | 512 units |
| Profile links             | 4 of 200  |

The limits apply when a source field is created or changed, including
authentication and internal writes. Password signup trims the email and
cleans the display name before account lookup or reservation. Passkey
signup takes no email or display name and assigns a bounded handle.
Profile editing uses the same name limit. A profile photo requires a
verified image upload owned by the caller. The storage URL is trimmed
and checked before creating a reference or updating the profile.

A profile link is a full `https:` address of a public host, without a user
name, a password or a port. The form, `users.updateProfile` and the writer
page use one rule (`lib/profile/writerLinks.ts`). `writerPage.page` returns
the links only with a published article, as it does the payout address; no
other public read returns them. No server opens a link.

Sign-in, reset and session renewal leave unchanged legacy values in place.
Reset mail goes to the stored password account address. A redeemed code
updates the profile's verification time only when the delivery address
matches its current email exactly. The profile and account email strings,
verification records and attempt-limit keys keep their existing roles.

The credential flows inherit a difference in work by account state. A wrong
password for a resolved account runs the verifier and updates its attempt
counter. A missing account returns the same public error without either
step. Reset requests share a public response and the application limiter.
Only a resolved account creates and schedules a code, and only that path
can run the SDK's wrong-code verification work. The configured password
provider has no signup verification or OAuth linking.

## Presentation copies

The source profile stays as it is when copied. A name, including a handle
used as a name, is cut to 50 UTF-16 units. The final character is dropped
if the limit falls inside a surrogate pair. A photo URL over 512 units is
omitted. The profile is the only row that stores a bio.

| Writer                                                                                                        | Treatment                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `articles.createArticle`, `articles.saveDraft`, `write.saveDraft`                                             | New article rows take a bounded name and photo from the stored author. Draft updates bound the article's existing copies.                        |
| `articles.updateArticle`, `write.publish`, `handles.syncAuthorHandle`                                         | Content updates, publication and link rewrites bound the article's existing name and photo.                                                      |
| `syncReadingRoomArticle`                                                                                      | Insert and update bound the stored article's name. Search tokens follow the existing indexing rules.                                             |
| `highlights.createHighlight`                                                                                  | Bounds the reader name and photo copied from their stored profile.                                                                               |
| `highlights.updateHighlight`, `highlights.restoreHighlight`                                                   | Bound the row's stored name and photo on edits and restores. Selecting an already saved passage again uses the same restore when it was removed. |
| `tipsV2.prepareDirectTip`, `tipsV2.prepareHighlightTip`, `tipsV2.prepareBatch` through `prepareTipSubmission` | Bounds the reader and author names and photos in both tip tables. A missing name falls back to the stored handle and uses the same name limit.   |
| `tabs.prepareTip` through `prepareTabTip`                                                                     | Uses the same rules for both balance tip snapshots.                                                                                              |

## Link and lookup keys

Key copies use stored values. Link copies that can be written repeatedly
use the stored handle exactly up to 254 UTF-16 units. If it is longer,
the write tells the writer to choose a new handle. A rename can still
retire the old handle and redirect its existing links.

| Writer                                                                                                         | Key and bound                                                                                                                                                                                                                                                                   |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `handles.changeHandle` and `handles.keepFirstProfile` through `applyHandle`                                    | The retired handle and its lowercase key use the full stored old handle. One history row per retired handle preserves redirects, even above 254 units. New chosen handles are checked before saving.                                                                            |
| `articles.createArticle`, `articles.saveDraft`, `write.saveDraft`                                              | Article links copy the stored author handle. Existing draft edits use the stored article handle. The ceiling is 254 units.                                                                                                                                                      |
| `articles.updateArticle`, `write.publish`                                                                      | Content or publication rewrites keep the stored article handle, with the same ceiling.                                                                                                                                                                                          |
| `handles.syncAuthorHandle`                                                                                     | Copies the current stored author handle to existing articles, with the same ceiling.                                                                                                                                                                                            |
| `syncReadingRoomArticle` during publication, article edits, handle sync, discovery refresh, and index backfill | Copies the stored article link handle, with the same ceiling.                                                                                                                                                                                                                   |
| `highlights.createHighlight`                                                                                   | Copies the stored article handle for its link, with the same ceiling.                                                                                                                                                                                                           |
| `auth.endSignUp` and `auth.applyEmailKey`                                                                      | One lookup key per password account, from its full stored identifier under the existing ASCII folding rule. A cut key could collide with another account and change sign-in equality or ambiguity. Legacy keys have no copy ceiling. Signup validates the new identifier first. |

A discovery refresh, index backfill or scheduled handle sync counts and
skips an upsert when its link would exceed 254 units. It still cleans up
unlistable rows. An index backfill advances its checkpoint and continues
with the next page. Renaming to a valid handle lets handle sync repair
skipped articles and their discovery rows.

The lowercase-handle backfill continues to skip invalid new keys and
reports the count. The copy audit counts stored exceptions by table and
field, including approved key copies above the source limit.

## Auditing stored values

Two internal actions take no arguments and return counts.

- `userFieldLimits:countUserFieldsOverLimit` counts rows whose stored values
  exceed each limit and separately counts profile photo URLs with surrounding
  whitespace.
- `userFieldLimits:countUserCopiesOverLimit` counts over-limit name, avatar
  and handle copies in articles, the Reading Room index, highlights, handle
  history, tips, passage tips and their legacy intent tables. It also counts
  long password-account identifiers, verified email copies, and lookup keys.
  The verified email count includes every provider. Passkey credential IDs
  have their own format and stay outside the email counts.

Both actions stop if a page requires or recommends splitting. Search tokens
and generated passkey challenge handles are outside the copy count.
