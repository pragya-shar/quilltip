# Smaller copies of article covers

An article's cover is up to 1,600 px wide, and on a slow phone the first words
wait beside it. Each published cover gets one smaller copy, 1,100 px wide, for
a phone held upright. The cover and its address stay as they are.

- **Where:** the `coverCopies` table and one JPEG in file storage for each row
  (`convex/lib/coverCopy.ts`). No article is changed, so its version, its
  signed text and its permanent copy stay the same.
- **Shown:** on the article page, on a screen at most 480 px wide, and only
  while the article is published and still has the cover the copy was made
  from. Wider screens, share previews and cards use the cover itself.
- **Gone:** when the cover is changed or removed, or the article is deleted,
  the row and its file are deleted in the same step. An article that is taken
  down keeps its copy, and no page gives out its address.
- **Drafts:** a draft's cover is not read and gets no copy.

## Make the copies

Run it after the release that holds `convex/coverCopies.ts` is live, and again
when articles with covers have been published since. The script reads one cover
at a time, makes the copy on your machine and stores it only if the published
article still has that cover. It prints counts and sizes, no title, address or
id. A cover with its copy is left alone.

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
   bun --no-env-file scripts/covers/small-cover-copies.ts
   ```

3. Make the copies. The last line counts them.

   ```bash
   bun --no-env-file scripts/covers/small-cover-copies.ts --apply
   ```

4. Unset the approval: `unset QUILLTIP_LIVE_BACKEND_OPERATIONAL_APPROVAL`.

If a step fails, the script stops and names the function. Run it again: it
goes on with the covers that have no copy.

A cover gets no copy when it has a transparent part, when it moves, when it
cannot be read, or when the copy would save less than half. Phones go on
showing the cover itself. The script counts each kind.

## Never delete the file of a copy in use

A phone that was given a copy's address does not fall back to the cover: the
picture stays empty. A page kept on the server gives out the same address for
up to 60 seconds. So change or remove the cover, which deletes the copy with
it, and do not delete a copy's file by hand.

## Going back

An older release does not read the table, and shows the covers. Its schema
must still name `coverCopies` while the table has rows, or the push is
refused. So keep the table in `convex/schema.ts` when you go back, or empty
the table and delete its files first.
