# The Quilltip Library

The Library (`/library`) holds texts in the public domain that Quilltip put up
itself. Each names its real author and its source, and says that a tip on it
goes to Quilltip. The sample pieces, written to test Quilltip, are marked in the
same way and are in no list.

- **The list:** `lib/library/texts.ts`, with the Library's texts and the sample
  pieces.
- **The credits:** one row for each of them in the `articleCredits` table. The
  Library is open while the credits are there.
- **The accounts** they stand under carry the test-account mark, so they are not
  in Today, the topics, the sitemap or any count. Their texts are also out of
  the search index.
- **The articles' words** are never changed. A tip is tied to the exact text it
  was given for.

Run one call at a time, with `CONVEX_DEPLOYMENT` set to the backend you mean.
Each call is a dry run first: the three in the table write only with
`"apply":true`, the one below it only with `"dryRun":false`.

## Open and close

| Step                                                       | Open                           | Close                           |
| ---------------------------------------------------------- | ------------------------------ | ------------------------------- |
| The accounts' texts in the search index, for each account  | third: `"inSearch":false`      | first: `"inSearch":true`        |
| The mark (`testAccounts:setTestAccountByHandle`), each     | second: `"isTestAccount":true` | second: `"isTestAccount":false` |
| The credits (`articleCredits:setCredits`), all in one call | first: `{}`                    | third: `"remove":true`          |

The credit step must find exactly one article for each entry, and none with a
permanent copy. Otherwise it writes nothing. After each step a second dry run
must answer `changed: 0`.

`/library` and "Read next" follow within a minute, the sitemap within an hour.

## Take one text down

1. Look the article up in the `articles` table: its `_id`, `title` and
   `updatedAt`.
2. Run the dry run, compare the title, then run it with `"dryRun":false`:

   ```bash
   bunx convex run articles:hideReviewedArticles \
     '{"articles":[{"id":"<id>","expectedTitle":"<title>","expectedUpdatedAt":<updatedAt>}]}'
   ```

   It refuses when the article changed since you looked. The text's page is gone
   and search leaves it out at once. `/library` and "Read next" follow within a
   minute, and no longer name it.

3. Leave its credit alone. `setCredits` with `remove` takes off every credit and
   closes the whole Library. The receipts of its tips still name the author from
   it.
4. Take its entry out of `LIBRARY_TEXTS` in the next release. Until then the row
   on Today still counts it. Afterwards the credit step matches one entry less.
   Closing the Library later takes this credit off too.
