# User row text limits

Every text field that a request can write to a user row (`users` in
`convex/schema.ts`), with its limit and where the limit is held (#930).
Values are trimmed before the check and stored trimmed, unless the table
says otherwise.

| Field                           | Limit                                                                                     | Written by                                                                                                      | Where the limit is held                                                 |
| ------------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `name`                          | 50 characters                                                                             | `users:updateProfile`                                                                                           | `PROFILE_NAME_MAX_LENGTH`, `lib/profile/profileRules.ts`                |
| `name`                          | 80 characters                                                                             | sign-up (`auth:signIn`, flow `signUp`)                                                                          | `SIGN_UP_NAME_MAX_LENGTH`, the same file; the sign-up form holds 80 too |
| `bio`                           | 500 characters                                                                            | `users:updateProfile`                                                                                           | `PROFILE_BIO_MAX_LENGTH`, the same file                                 |
| `avatar`                        | 512 characters, and an address in the deployment's own storage                            | `users:updateProfile`                                                                                           | `PROFILE_AVATAR_MAX_LENGTH`, the same file; `isOwnStorageAddress`       |
| `avatar`                        | the address storage gives (`https://<deployment>/api/storage/<id>`, about 100 characters) | `uploads:updateUserAvatar`                                                                                      | Not a request value: `ctx.storage.getUrl` builds it                     |
| `username`, `usernameLower`     | 3 to 30 characters, letters, digits and `_`                                               | `handles:changeHandle`; sign-up generates a 20-character handle                                                 | `HANDLE_MAX_LENGTH`, `lib/profile/handleRules.ts`                       |
| `email`                         | 254 characters                                                                            | sign-up                                                                                                         | `EMAIL_MAX_LENGTH`, `convex/lib/email.ts`                               |
| `stellarAddress`                | a 56-character account address                                                            | `walletLink:verifyWalletChallenge` (the address the wallet signed for); `users:updateProfile` can only clear it | The challenge's strkey check                                            |
| `stellarAddressVerifiedNetwork` | the backend's network passphrase                                                          | `walletLink:verifyWalletChallenge`                                                                              | Not a request value                                                     |

The other fields of the row are numbers, booleans or set by internal
functions only.

## Existing rows

`userFieldLimits:countUserFieldsOverLimit` is a read-only check. It counts
the rows whose stored value is above each limit, and the profile photo
addresses stored with spaces at either end. It prints counts and the limits
only: no value, id, name, email or address.

```bash
npx convex run userFieldLimits:countUserFieldsOverLimit
```

It runs on the deployment the CLI points at. The owner decides who runs it
and on which deployment.

What to do with a count above zero:

- `avatar` or `avatarUntrimmed`: the next save of the profile photo stores a
  value within the limit. To fix a row now, upload the photo again or clear
  it (`users:clearAvatar` as that user, or an approved data step).
- `name` (above 50, at most 80): a name from sign-up. It shows as given; the
  profile form asks for a shorter one at the next save.
- Any other count: report it before any change; no write path can produce
  it today.
