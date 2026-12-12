# User field limits

| Stored field             | Limit          |
| ------------------------ | -------------- |
| Display name             | 50 characters  |
| Bio                      | 500 characters |
| Handle and lookup handle | 30 characters  |
| Password account email   | 254 characters |
| Profile photo URL        | 512 characters |

Password signup trims the email and cleans the display name before storing
them. The length checks run before account lookup or reservation. Passkey
signup takes no email or display name and assigns a bounded handle. Profile
editing uses the same name limit. A profile photo still requires a verified
image upload owned by the caller. The storage URL is trimmed and checked
before creating a reference or updating the profile.

The limits apply at every write a person can reach through the app or its
public API. The count-only audits find over-limit operator writes and legacy
rows, and existing accounts above a limit can still sign in.

## Auditing stored values

The [read-only operator tool](../operations/chain-runbook.md#read-only-operations-on-the-live-deployment)
lists two counts, each without arguments. Run the user count first, then the
copy count, after the audited functions are deployed and the target is
approved.

- `userFieldLimits:countUserFieldsOverLimit` counts rows whose stored values
  exceed each limit and separately counts profile photo URLs with surrounding
  whitespace.
- `userFieldLimits:countUserCopiesOverLimit` counts long name, avatar and
  handle copies in articles, the Reading Room index, highlights, handle
  history, tips, passage tips and their legacy intent tables.

The actions return numbers only and stop if a page requires or recommends
splitting. Search tokens and generated passkey challenge handles are outside
the copy count. A nonzero count identifies a field to review. The audits
leave stored values as they are.
