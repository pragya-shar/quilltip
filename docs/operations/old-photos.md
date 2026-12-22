# Files of old profile photos

When a person changes or removes their profile photo, the old file is deleted
in the same step, and its address answers 404 from then on
(`deleteOldPhoto` in `convex/lib/uploadReferences.ts`). The file stays when
something else can still show it, or when that cannot be told:

- an article, or another account, is recorded as using it;
- it was uploaded before 23 October 2026, when uses were not recorded;
- its upload names no owner or another account;
- it was also stored as a picture for an article, or no record says what it was
  stored for.

A copy can remain outside storage: in a browser that showed the photo (up to 30
days), in another service's link preview, and in a snapshot of the backend.

## Count the files that are left

Photos changed or removed before this rule left their files. This script counts
them. It prints numbers only, and it cannot delete: it has no such option.

1. Name the target as in [photo copies](photo-copies.md#make-the-copies), step 1.
2. Count: `bun --no-env-file scripts/profile/old-photo-count.ts`
3. Unset the approval: `unset QUILLTIP_LIVE_BACKEND_OPERATIONAL_APPROVAL`.

| Line                                                        | Meaning                                              |
| ----------------------------------------------------------- | ---------------------------------------------------- |
| Shown by an account now                                     | A photo in use                                       |
| Not a profile photo now, but used by an article             | A picture in use                                     |
| Recorded as used, with no page that shows it                | Look at these by hand                                |
| Used by nothing, and every use since the upload is recorded | Left over                                            |
| Used by nothing today, from before uses were recorded       | Left over: the script read every account and article |
| Already deleted                                             | Only the record is left                              |

Deleting left-over files is a separate decision. A deleted file does not come
back.
