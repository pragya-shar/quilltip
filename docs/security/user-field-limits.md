# User field limits

Lengths use UTF-16 code units, counted after the field is cleaned or folded.

| Stored field              | Limit     |
| ------------------------- | --------- |
| Display name              | 50 units  |
| Bio                       | 500 units |
| Handle and lookup handle  | 30 units  |
| Account and profile email | 254 units |
| Profile photo URL         | 512 units |

The limits apply when a source field is created or changed, including
authentication and internal writes. Password signup trims the email and
cleans the display name before account lookup or reservation. Passkey
signup takes no email or display name and assigns a bounded handle.
Profile editing uses the same name limit. A profile photo requires a
verified image upload owned by the caller. The storage URL is trimmed
and checked before creating a reference or updating the profile.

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

Article, discovery, saved-passage, tip and handle-history copies take their
values from the stored source as it is. Handle and email lookup keys keep
their existing case-folding rules and derive from the full stored source.
Copying applies no second limit, so authors with legacy values can publish,
receive tips and be found. A new or changed source is validated first.
The lowercase-handle backfill skips invalid new keys and reports the count.

## Auditing stored values

Two internal actions take no arguments and return counts.

- `userFieldLimits:countUserFieldsOverLimit` counts rows whose stored values
  exceed each limit and separately counts profile photo URLs with surrounding
  whitespace.
- `userFieldLimits:countUserCopiesOverLimit` counts over-limit name, avatar
  and handle copies in articles, the Reading Room index, highlights, handle
  history, tips, passage tips and their legacy intent tables. It also counts
  long password-account identifiers, verified email copies, and lookup keys.

Both actions stop if a page requires or recommends splitting. Search tokens
and generated passkey challenge handles are outside the copy count.
