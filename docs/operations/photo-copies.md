# Small copies of stored profile photos

New profile photos are made small in the browser before they are uploaded
(`lib/imageShrink.ts`). Photos stored before that are up to a few hundred KB,
drawn at 42 to 56 px, and the article and writer pages wait for them on a slow
phone (#405). Each of those photos gets one small copy beside it. The photo and
its address stay as they are.

- **Where:** the `photoCopies` table and one JPEG in file storage for each row
  (`convex/lib/photoCopy.ts`). No article, highlight or tip is changed.
- **Shown:** on the article, share-link and writer pages, and only while the
  account still has the photo the copy was made from. The writer page's preview
  on other sites, You, Shelf and the menu use the photo itself.
- **Gone:** when the person changes or removes the photo, the row and its file
  are deleted in the same step.
- **Going back:** an older release does not read the table, and shows the
  photos. The rows can stay.

## Make the copies

Run it once, after the release that holds `convex/photoCopies.ts` is live. The
script reads one photo at a time, makes the copy on your machine and stores it
only if the account still has that photo. It prints counts and sizes, no name,
address or id. It can run again: a photo with its copy is left alone.

1. Name the target. For a local backend, set `CONVEX_SELF_HOSTED_URL` and
   `CONVEX_SELF_HOSTED_ADMIN_KEY` instead of the two `tacit-salmon-216` values.

   ```bash
   unset CONVEX_DEPLOY_KEY CONVEX_DEPLOYMENT_TOKEN CONVEX_SELF_HOSTED_URL CONVEX_SELF_HOSTED_ADMIN_KEY
   export NEXT_PUBLIC_STELLAR_NETWORK=TESTNET QUILLTIP_NETWORK_GUARD_OPT_IN=testnet
   export CONVEX_DEPLOYMENT=dev:tacit-salmon-216
   export QUILLTIP_LIVE_BACKEND_OPERATIONAL_APPROVAL=tacit-salmon-216
   ```

2. Dry run. It writes nothing. The first line names the target.

   ```bash
   bun --no-env-file scripts/profile/small-photo-copies.ts
   ```

3. Make the copies. The last line counts them.

   ```bash
   bun --no-env-file scripts/profile/small-photo-copies.ts --apply
   ```

4. Unset the approval: `unset QUILLTIP_LIVE_BACKEND_OPERATIONAL_APPROVAL`.

If a step fails, the script stops and names the function. Run it again: it
goes on with the photos that have no copy.

Some photos get no copy, and the pages go on showing the photo: one with a
transparent part or a moving one would look different as a JPEG, and a copy
that saves less than half is not worth a second file. The script counts each
kind.
