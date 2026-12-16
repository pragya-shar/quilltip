# Building a surface on the Quilltip application shell

The application is a second root layout, `app/(app)/`, beside the pages it
replaces in `app/(legacy)/`. A surface (Read, Money, Discover, Profile, Earn,
Write, ...) is built here from the design system and replaces its legacy
pages in the same pull request.

See the components in every state at `/system` (local: `bun run dev`, then
open `/system`). A sample public reading page is at `/system/reading`.

## The structure

Three places and a balance. The bar (phone) and the rail (desktop, from
1024 px) hold **Today** (`/`), **Shelf** (`/shelf`), **Write** (`/write`) and
the **balance**, labelled with the live amount or, signed out, a dark
"Sign in" pill of the same width. The balance is
not a place: it opens the **Pocket** over whatever the person is doing, as a
sheet on a phone and a right panel on a desktop (`/pocket` for links and
for no script). Articles (`/{username}/{slug}`), a shared line
(`/p/<code>`), a writer's page (`/{username}`, `/@handle` redirects there),
search, the editor (`/write/<id>`), You (`/you`) and the line pager
(`/lines`) are **pushed screens**. Every money act and the sign-in are
**sheets**.

- A place is a page under `app/(app)/`, listed in `shell/navigation.ts`.
- A pushed screen wraps its page in `PushedScreen` (`@/shell/PushedScreen`):
  the phone bar hides, and the screen slides in only when reached by
  navigation, never on a first load. Its URL, browser back and the edge
  swipe are the browser's own; add no horizontal touch handlers near the
  screen edges. The design asks for an article to expand in place from its
  card; that waits on view transitions (React `ViewTransition`), and no
  dependency is added for it. Until then pushed screens slide.
- A reader never sees the word "Pocket": the sheet's and the page's
  visible title is "Balance", and the bar shows the amount or "Balance".
  "Pocket" is the code's name only.
- The bar and the Pocket read the balance through `useBalanceReading()`
  (`@/shell/balance`); never subscribe to the balance again in a surface.
- The money layer is mounted by the shell: the bar reads its state
  (`paymentsStore`, state only, the one payments module a first load may
  hold), and its payments shell loads after hydration
  (`shell/DeferredPaymentsShell.tsx`), so nothing of it runs with no script.
  The first-load check refuses any other payments code on a shell route.
- While no amount is known, the item reads "Balance" (a plain word, not a
  product name), and the sheet's title is "Balance" too.

### Interfaces the shell gives a surface

| Need                                                                                                      | Use                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A sheet over everything (Add money, Withdraw, Receipt, Pay with, Amount)                                  | `registerSheet(id, Component)` from `@/shell/sheetRegistry`, once, in the surface's own module; then `sheetStack.open(id, props)` from `@/shell/sheetStack`. The component receives `{ open, onClose, props }` and renders `Sheet`. `sheetStack.close(id)` closes it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| A sheet another surface may open before your code loads (Add money from the tip bar)                      | Declare it in `shell/sheets/<package>.ts`: `'add-money': { title, load: () => import('@/components/pocket/sheets/AddMoney') }`; the module's default export is the body, `({ props, close })`. `sheetStack.open('add-money', props)` draws the sheet at once with its title, loads the body behind a placeholder, and shows "This did not load" with Try again on failure. Spread `warmSheet(id)` from `@/shell/sheets/preload` on the opener to load on hover and focus. Keep such bodies under `components/<area>/sheets/` (the first-load check refuses that path).                                                                                                                                                                                                                                                                                        |
| A sheet that offers choices instead of acting (the tip bar on a browser that cannot tip from the balance) | `Choices` (`@/system/components/Choices`) as the sheet's body: `lead`, `note`, then `Choice` (`./Choice`; `primary`, `cost` said above the button, `onSelect`) or `CopyLinkChoice` (`./CopyLinkChoice`; `href`, absolute, or null while it is made: presses ignored, a spinner after 300 ms; `make` makes it on the first press instead; `unavailable` gives the reason no link can be made, with no wait shown; `toast` defaults to "Link copied" / "It opens on this line."; `confirm="label"` says "Link copied" in the button for 2 s through a polite live region, with no toast; a refused copy shows the link in a read-only, selected field), then the full-width `dismissLabel` ("Keep reading") calling `onDismiss`. Nothing acts by itself. `copyText(text)` from `@/system/clipboard` returns whether it copied.                                  |
| A money figure                                                                                            | `MoneyFigure` with `size`: `xl` (52, Ready to tip), `l` (44, receipt), `m` (36, beside earnings), `pending` (26, On its way beside another figure), `s` (17, rows). Sizes are the `--qt-money-*` tokens; serif sizes raise the cents at half size. Never set a figure's size in pixels.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| A public page whose read is late                                                                          | Bound each server read with `withinReadLimit(read)` from `@/shell/public/boundedRead` (1.5 s, `READ_LIMIT_MS`); on timeout or failure render `ReadingUnavailable` (`what`, `retryHref` from `retryHrefFor(path, searchParams)`, `headingLevel`) from `@/system/components/ReadingUnavailable`. It answers 200 with `noindex`, reads with no script, and Try again is a plain link. Never answer "not found" for a late read.                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Keep a line                                                                                               | `KeepButton` (`kept`, `onChange`, `pending`, `showLabel`): a toggle (`aria-pressed`), the bookmark gains a check when kept.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| A bar docked at the foot of a pushed screen (the tip bar)                                                 | Wrap it in `Dock` (`@/shell/Dock`): it tells the shell how far its top edge is from the bottom of the viewport, so toasts sit above it and never cover it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Clear something from this browser on sign-out                                                             | Add `{ name, run: () => import(...).then((m) => m.clear()) }` to `shell/signOut/<package>.ts`; the shell runs every entry when the person goes from signed in to signed out.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Warn before sign-out strands something                                                                    | Add `{ name, check: ({ userId }) => Promise<string \| null> }` to the `warnings` list in `shell/signOut/<package>.ts`: one plain sentence, or null. `userId` is the signed-in user's id, asked by the shell when the sign-out starts (null when it is not known in time), so the check knows whose things to look for even when the package's own code has not run on this page. `SignOutControl` asks once and shows every sentence with "Sign out anyway" and "Stay"; a check, or the id, that throws or answers after 800 ms never blocks. The cleanups run after.                                                                                                                                                                                                                                                                                         |
| Act with the server just before the session ends                                                          | Add `{ name, run: ({ userId }) => Promise<void> }` to a `beforeSignOut` list in `shell/signOut/<package>.ts` (Pocket: revoke this browser's quick-tip keys). `signOutHere` runs every action at once while the session token is still held, each within 800 ms; one that throws or runs late is dropped, and sign-out never waits past the limit. `userId` may be null (not known in time): the action then returns at once and never guesses. The names of the actions that did not finish go to the cleanups as `{ unfinished }`, so the package can mark that work "not confirmed" and try again at the next sign-in. Not run when no session token is held, and not for a sign-out on a legacy page or in another tab: pair it with a cleanup for what this browser must forget either way.                                                               |
| Sign the person out from a shell page                                                                     | `signOutHere(useAuthActions().signOut, browserStorage(), { userId })` from `@/shell/signOut/session` (`SignOutControl` does this with the id it asked for): wallet records go before and after (and on `pagehide`), the cleanups run once the token is gone, and a page change midway is finished by the next shell page. The shell also finishes a sign-out made on a legacy page or another tab (a "signed in here" marker with no token held), and removes every wallet record whenever no token is held. Each cleanup's `run` gets `{ unfinished }`: the actions before sign-out that did not finish on this page, empty on a later page. A session that expired leaves the same marker with no token, so the cleanups run then too, with no warning; no package registers a cleanup yet, so a package that adds one must be safe to run after an expiry. |
| Send a signed-out reader to sign in (a guard)                                                             | `signInHref(currentPath)` (next row). While a sign-out runs it leaves the return path out: the reader asked to leave.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Know before paint whether a session token is held                                                         | `hasAuthToken(storage)` and `AUTH_TOKEN_PREFIX` from `@/shell/prePaint`; the root layout's pre-paint script sets `data-session="held"` on `<html>` (and the stored theme).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| A second fact on an activity row                                                                          | `ActivityRow` `detail` ("from a $2 tip", "A reader"), with `detailIcon="pending"` for the clock; apart from `time`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Ask the person to sign in                                                                                 | `openSignIn(intent)` from `@/shell/signIn`. It opens the sheet registered as `SIGN_IN_SHEET` (`'sign-in'`, built by the Account surface) and returns `true`; with none registered it returns `false`, and the caller follows its link to the sign-in page. An intent is shown again after sign-in and never sends money by itself. The sign-in sheet forgets the remembered wallet when the person is signed out, as `components/auth/ForgetWalletWhenSignedOut` does on the legacy sign-in pages (`forgetAllRememberedWallets` from `lib/wallet/remembered-wallet`).                                                                                                                                                                                                                                                                                         |
| Link to the sign-in page                                                                                  | `signInHref(returnTo?)` from `@/shell/signIn`, the one place the address is written: `/login` until the shell's sign-in page ships, then `/signin`, with `?returnTo=` a path on this site. Never write `/login`, `/signin` or `?next=` yourself.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Open the balance                                                                                          | `sheetStack.open('pocket')` (a sheet on a phone, a panel on a desktop).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| The balance's content                                                                                     | `components/pocket/PocketContent.tsx`, owned by the Pocket surface: export `PocketContent`, a client component with no props. The shell renders it in the phone sheet, the desktop panel and `/pocket`. The shell loads it when the sheet or panel opens (warmed on hover and focus of the balance item), never in a page's first load; no public route imports it (the first-load check refuses `components/pocket`).                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| A pushed screen                                                                                           | Wrap the page in `PushedScreen`; put `PushedHeader` (`fallbackHref`, `backLabel`, `actions`; `variant="close"` for a task screen such as the editor, with `onBack` to store work first, bounded at 800 ms) at its top. Back returns through history only when the entry behind is a page of the application, and is a link to `fallbackHref` otherwise (opened from outside, or after the browser's Back reached the first page): it never leaves the site.                                                                                                                                                                                                                                                                                                                                                                                                   |
| The balance figure                                                                                        | `useBalanceReading()`: `{ auth, available, status }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Link to another page                                                                                      | `AppLink` from `@/system/components/AppLink` (the same props as `next/link`), or `TextLink`, `Button` and `IconButton` with `href`, which use it. It never prefetches a legacy page and prefetches a writer's page or an article only on intent. A bare `next/link` import fails lint under `app/(app)`, `system/`, `shell/` and `components/<package>/`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Check a route for sideways scroll                                                                         | `horizontalOverflow(page)` from `e2e/helpers/systemAudit.ts`, at 360, 375 and 390: `{ scrollWidth, offenders }`; it works on any route, legacy pages included.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| A row that opens a sheet                                                                                  | `ActivityRow` with `onPress` (a button over the whole row); with `href` it navigates. Never both. `label` names that link or button when `name` alone does not say enough ("A reader, plus 98 cents, open receipt"); start it with the visible name.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| A control shown but not usable now                                                                        | `Button` or `IconButton` with `unavailable` (`true`, or the reason: "Not available yet"): it stays focusable, says `aria-disabled`, and a press does nothing; `IconButton` adds the reason to its name, `Button` gives it as the description. A caller's own `aria-disabled` counts too. Use `disabled` only for a control nobody should reach.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| A toast                                                                                                   | `showToast({ title, description, tone, action })` from `@/system/toast`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Focus to a title, status or result                                                                        | `focusDestination(el)` from `@/system/inputModality`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| A control with focus leaves by itself (a toast, a replaced control)                                       | Before it goes: `rescueFocus(leaving, to)` from `@/system/focusRescue`, from a layout-effect cleanup or before the state change. Focus moves to `to` (the control that caused it) when it can take focus, else to the page content, never to the page body. Toasts, the sheet's Try again, menu links and the balance item do this.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| A line's band and flood outside a `PassageMark` (text the page wraps itself)                              | `lineBand(marks, column, { ms, bleed, startedAt })` from `@/system/lineMotion` (load it with `loadLineMotion()` from `@/system/components/LineOverlay`, or a dynamic import: it is not in a page's first load) while the tip is on its way; `band.flood()` on the frame it is accepted, then show the mark's fill (`data-fresh` waits for the flood) and its check; `band.remove()` on a refusal. The bars sit in their own layer in the column (positioned and isolated, as `.qt-prose` is), never inside a paragraph, so nothing re-wraps.                                                                                                                                                                                                                                                                                                                  |

### A saved setting

`Switch` (`@/system/components/Switch`) with `useSwitchSetting(stored, save)`:
the switch moves at once, shows pending while `save` runs, ignores a second
press meanwhile, and on failure goes back to the value it had and says
"That did not save. Try again." Its row is the control (role `switch`,
Space or Enter), at least 44 px; "On" and "Off" are written beside the
track, so the state never rests on colour.

### The tip control's props

Wire `TipControl` to `useTip(target, meta)` from `hooks/payments`:

| Prop                | From                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `state`             | `controller.state`: `idle`, `holding` (the hold before sending, `{ phase: 'holding', amount }`), `sending`, `sent`, `failed`, `offline`, `needs-funds`, `unconfirmed` (a tip another tab ran whose outcome this tab cannot confirm, after the server's window: the usual button, and the note "This tip could not be confirmed here. Balance lists every tip that went through.", with "Balance" opening it through `onOpenBalance`; no promise about money either way, and a new tip takes a fresh press), and `other` (`{ phase: 'other', words, amount, busy, detail? }`, `detail` a second, smaller line inside the button) for one more phase the money layer adds |
| `amount`, `amounts` | `controller.amount`, `controller.amounts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `onAmountChange`    | `controller.setAmount`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `onTip`             | `controller.tip`; it is passed the amount the button states (`buttonAmount`), and the amount control shows only where the reader may choose it (`amountChoosable`: idle, failed, needs-funds)                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `onAddMoney`        | opens the add-money sheet (`sheetStack.open('add-money', props)`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `onNotNow`          | after a failure: back to idle ("Not now")                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `recipient`         | the writer's full name; the button says "Tip {first name} $1"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `target`            | `'passage'` while a line is chosen ("Tip this line $1"). Clear lives with the line (Keep, Share, Clear) in the surface, not in the control.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| (the amount chip)   | Drawn by the control: a chip that says the amount the button sends ("$1 ▾"), named "Change amount, 1 dollar"; it opens the amounts. There is no round "$" and no word "Amount".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `hold`              | while the controller holds the tip (the hold before sending): `{ projected?: { before, after }, onCancel, onAddOne, addOneBlocked?: reason, restartKey }`, with `before` and `after` money values ("≈ $18.40 → ≈ $17.40" drawn, "about 18 dollars 40, then about 17 dollars 40" heard). The control draws Cancel, the status with a countdown over `--qt-dur-hold` (3000 ms, not shortened by reduced motion), and "+$1" (disabled with its reason); Escape cancels while focus is in the control. It keeps no timer: the controller owns the hold, its timing, the caps and the sending.                                                                               |
| `unavailable`       | a few words when `controller.unavailable` is set (for example "Tipping paused"); hide the control on the writer's own article and page                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `balance`           | the reader's spendable figure (`controller.balance`): the tray shows "≈ $18.40 ready to tip"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `onOpenBalance`     | `() => sheetStack.open('pocket')`: the tray's caption becomes a control, the way to the balance on a pushed screen at phone width ("about 7 dollars ready to tip. Open balance")                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

Amounts on the button are the money layer's short text when it gives one (`short`: "$1"), else `display`. The words follow the design's tip moment: "Tip Tomás $1", "Tip this line $1", "Sending $1",
"Sent $1", "Checking your tip $1" (sent, the answer lost: no promise about
money, no new tip), "Try again $1" (heard "Try again: tip $1") with "Not now" and the reason "That
tip did not go through. You were not charged." (only for a refusal the
server confirmed, and one a retry can change), "Offline. You can tip
when you reconnect.", "Add money to tip $1". A refusal no retry can change
(the failed phase's `final: 'mismatch'`) has one button, "Keep reading" (it
calls `onNotNow`), and the reason "Tips on this article are not working
right now. This tip did not go through, and you were not charged.", said
once in the polite status: true whether the browser stopped the tip before
signing it or the server refused it after. For the rest of the page view the page draws the idle button with
`disabled` (its label, no press, no amount control) and says
`TIP_FINAL_REFUSAL_SHORT` in its own place. Nothing here says the balance
moved. A failure code's outcome comes
from one table, `tipOutcome` in system/money/tipOutcome.ts: refused or not known;
a code with no row is not known. Pass the money layer's `failed` phase as
`state` as it is: the control draws a coded failure by its outcome
(`phaseShown`), so a code that is not a confirmed refusal reads "Checking your
tip", never "not charged". No code reads a not-known tip's outcome back yet,
so it stays "Checking your tip" until the page changes it. A duplicate
reference is not known until the receipt accepted for it is read
(`phaseAfterReceipt`, which no page calls yet): the same tip reads
Sent; another is `found`: "Previous tip found: $2 to Mara, for “Twenty
grams”. Nothing more was sent.", with no Sent, nothing marked on this page,
and the usual button for a new tip after a fresh press. After a refusal, the button states the
amount chosen since, as the amount control does. Focus goes to the status when a tip is
held or sending, stays on "Sent", and moves to the reason on a failure; the
one live announcement is "Cancelled. Nothing was sent." A held key or a
double press asks for one tip: repeated keys are refused on every button of
the control, and a press waits up to a second for the phase to move. "Other"
takes a decimal point or a decimal comma ("2.50", "2,50"). Until the
controller has the hold, the tip sends at once and the hold shows only in
the gallery and the tests.

### Passage marks and reading

`PassageMark` takes a `state`, each with a cue that does not
rest on colour, or two that go together (`COMBINABLE`): a chosen line keeps
other readers' fill (`['others-top', 'chosen']`), and a line can be kept and
yours at once (`['mine', 'kept']`):

| `state`                     | Look                                                                             | Cue beyond colour                                              |
| --------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `others-top` (with `count`) | soft fill                                                                        | the tip count after the line, in marker-ink                    |
| `others`                    | faint fill                                                                       | none; the tip bar's row says "N tips on this line" when chosen |
| `mine`                      | full marker                                                                      | a check raised after the line                                  |
| `kept`                      | marker-ink underline                                                             | the underline                                                  |
| `chosen`                    | ink underline                                                                    | the underline and an ink tick in the margin                    |
| `holding` (with `holdKey`)  | a band filling the bottom of each line in turn over the hold                     | the band's growth and the "Sending $1" status                  |
| `mine` with `fresh`         | the band rises to full marker, line box by line box, then the fill and the check | the check, after the colour                                    |
| `place`                     | a marker-ink tick in the margin that fades                                       | the tick                                                       |
| `share-line`                | dashed marker-ink underline                                                      | the dash                                                       |

`bandMs` sets the band's length when the wait is longer than the hold. The band and the flood are
transforms on their own elements (`system/lineMotion`); with reduced motion the band keeps its growth
over the hold (a rule) and the flood fades in place.

Fills and underlines render with no script; the margin ticks and the band
need it. No state moves the text: marks have no padding or margin (the fill
bleeds by a shadow) and the check takes no width, so a line going from
chosen to holding to yours keeps every line break. `Prose leadIn` sets the first line a
little smaller and tracked, the same in every engine; figures run edge to edge on a phone (`figure` with
`figcaption`); a footnote reference is `a.qt-fn-ref` linking to the full
path with `#fn-N`, and the notes a `.qt-footnotes` list.

## Where things live

| Path                             | What                                                                          | Who changes it                                    |
| -------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------- |
| `system/tokens.css`              | Every value: color, type, space, radii, elevation, motion, layers, safe areas | Foundation; the design hand-over replaces values  |
| `system/components/`             | The primitives and their CSS                                                  | Foundation                                        |
| `system/icons.ts`                | The icon vocabulary (one icon per meaning)                                    | Foundation; add a meaning before using a new icon |
| `system/money/`                  | How a figure lays out a money string; tip control phases                      | Foundation                                        |
| `shell/`                         | Frame, navigation config, payments slot, providers                            | Foundation                                        |
| `shell/navigation.ts`            | The navigation destinations, as data                                          | Foundation, from the design session's structure   |
| `components/<area>/`             | A surface's components and its one CSS file                                   | That surface's session                            |
| `app/(app)/(public)/<route>/`    | Public routes: thin `page.tsx` files                                          | That surface's session                            |
| `app/(app)/(signed-in)/<route>/` | Routes that need an account                                                   | That surface's session                            |

A surface session owns `components/<area>/` (a new directory named for its
package: `read`, `pocket`, `today`, `shelf`, `write`, `writer`, `search`,
`you`, `signin`, `resources`), its routes, its hooks in
`hooks/<area>/`, its fixture suite and its specs. It does not edit `system/` or `shell/`: ask the foundation
for a missing token, component or state.

## What a surface may import

- Yes: `@/system/*`, `@/shell/*`, `hooks/payments`, `lib/payments` (types
  and the money layer), Convex queries through `hooks/` and `convex/react`,
  `lib/` logic (auth, routing, seo, articles, tiptap), `next/*`.
- No: `components/layout`, `components/dashboard`, `components/account`,
  `components/tipping`, `components/tab`, `components/articles`,
  `components/landing`, `components/ui`, `app/globals.css`,
  `app/shared-ui.css`, or anything under `app/(legacy)/`. Logic inside an old
  component is extracted into `hooks/<area>/` or `lib/<area>/` first (rebuild
  first), then imported.
- No new UI library, no Tailwind utility classes, no inline colors.
- Images: a person's image only through `Avatar` (this deployment's storage,
  or a file under `/images/`; no referrer). Lint refuses the common ways to
  draw an image from an address under the shell and the surfaces; it is a
  prompt, not the enforcement, which is the page policy's `img-src`
  (`lib/security/contentSecurityPolicy.ts`).

## Shared lists: add your own file, never edit another's

Each list that every surface adds to is a registry of files, one per
package (`read`, `pocket`, `today`, `shelf`, `write`, `writer`, `search`,
`you`, `signin`, `resources`, `ops`). Each file exists already, empty. A
surface edits only its own file; it never edits `proxy.ts`,
`scripts/fixture-suites.ts`, `ci.yml` or another package's file.

| List                                                                                                     | Your file                               | Shape                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------------------------------------------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Redirects from legacy paths (read by `proxy.ts`, 308)                                                    | `lib/routing/redirects/<package>.ts`    | `{ from, to, keepQuery? }`; `to` is a path, or `(url) => path or null`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| First path segments that are never a handle                                                              | `lib/routing/segments/<package>.ts`     | the top-level segment of each route you add                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Unit tests                                                                                               | `scripts/<package>/*.test.ts`           | picked up by `bun run test:unit` unless the directory has its own `*.config.mts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Deleted paths (`bun run check` fails if one comes back)                                                  | `scripts/rebuild/deleted/<package>.txt` | one path per line; every file gone from `app/(legacy)` (against `scripts/rebuild/legacy-files.txt`, the files at the split) must be listed, and no legacy file may be added                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Fixture suites (`bun run test:e2e:fixtures --suite @surfaces`; CI shard `surfaces`, Chromium and WebKit) | `e2e/suites/<package>.ts`               | `{ name, server, port, spec, config?, env, shard? }`; ports from 4200; a suite with `shard` runs in that CI shard instead, and `@surfaces` leaves it out: run it with `--suite <name>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Measured routes (first-load, page-load, font fallbacks)                                                  | `scripts/perf/routes/<package>.ts`      | `{ firstLoad?, pageLoad?, fontFallback?, noScript?, unmeasured? }`. A legacy entry (`scripts/perf/routes/legacy.ts`) drops out when its page is in your `deleted/<package>.txt` or your entry names the same route or path; never edit `legacy.ts` or the scripts. Every page open signed out (under `app/(app)/` but not `(signed-in)/`) needs a first-load entry and a `noScript` entry (a production-build check of yours covers its no-script response), or an `unmeasured` entry with the reason. A route's first-load budget is its first CI measurement plus 2 KB, at most 195 KB for now, public or signed-in (`FIRST_LOAD_CEILING_KB`; the public target is 150 KB); `pageLoad[].budget` is `{ htmlKb, cssKb, fontKb, cls?, lcpMobileMs? }`: `cls` gates both profiles, `lcpMobileMs` gates the phone profile (Moto G Power, throttled); public routes use `cls: 0.05, lcpMobileMs: 2000` |
| Checks that need a production build (redirects, CSP, a slow backend, the no-script response)             | `scripts/app-checks/<package>.ts`       | `{ name, command }`; run after `next build` against `next start` on the fixture backend, with `PLAYWRIGHT_BASE_URL` set (CI job "Production build checks"); run Playwright in Chromium and WebKit                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Sheets other surfaces open before your code loads                                                        | `shell/sheets/<package>.ts`             | `{ title, description?, load }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| What sign-out clears                                                                                     | `shell/signOut/<package>.ts`            | `{ name, run }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

## Adding a surface

1. Add the route under `app/(app)/(public)/` or `app/(app)/(signed-in)/`.
   Keep `page.tsx` thin: fetch on the server, render a component from
   `components/<area>/`.
2. In the same pull request, delete the legacy route it replaces, with its
   components, CSS, hooks only it used, specs, fixtures, fixture suite entry
   and `proxy.ts` font preloads; its budget entries leave by themselves once
   its page is in your `deleted/<package>.txt`. The same
   URL never exists in both groups. List every deleted path in
   `scripts/rebuild/deleted/<package>.txt`; `bun run check` fails if one comes
   back through a merge.
3. Add the top-level segment of each new route to
   `lib/routing/segments/<package>.ts`, or the proxy reads it as a writer's
   handle (`bun run check` fails until you do).
4. Point the destination in `shell/navigation.ts` at the new route, if it is
   one.
5. Add a fixture suite (in `e2e/suites/<package>.ts`) on the fake payments runtime (`PaymentsRuntime`
   from `lib/payments`) and specs at 390 (touch), 768 and 1440 in Chromium
   and WebKit; reuse `e2e/helpers/systemAudit.ts` for contrast, hit areas
   and overflow. Add a public route to `e2e/reading-no-script.spec.ts` and
   to `scripts/perf/routes/<package>.ts`.

## Public reading works with no script

- Public routes render their content on the server in the first response.
- No `loading.tsx` and no `Suspense` above reading content in
  `app/(app)/` or `app/(app)/(public)/`. Loading boundaries live only in
  `app/(app)/(signed-in)/` and around enhancements beside the text.
- Links are `next/link` or `TextLink`: real `<a href>` in the HTML.
- The tip control, menus, sheets and the payments runtime attach to text
  that is already there. They never wrap it.

## Reading faces never change inside a page view

- Literata (roman, italic and their Latin Extended faces) loads with
  `font-display: optional`. A page view that starts painting before a face
  arrives (the block period is about 100 ms) stays in the metric-matched
  fallback for the whole view: measured in Chromium and WebKit. A full load
  that finds the face in the cache paints in it from the first frame.
- The next page view upgrades (`system/readingFaceUpgrade.ts`). When the
  page is idle, each reading face the document asked for loads again under
  a second family name (`system/fonts.ts`, the same files, from the cache).
  At the next change of page, before it paints, the reading variables on
  `<html>` lead with those names, so that page reads in Literata, roman and
  italic. Never inside a page view, and not at a change of page while a
  sheet or the balance panel is up (the next change does it). The shell's
  own reading-face text changes face at that change of page too: the
  wordmark in the desktop rail and the balance figure in the navigation
  (the figure sits in a fixed slot; measured in Chromium and WebKit, no
  navigation item moves).
- For surface authors: the switch happens at every change of path. To
  change the address without a change of page (Write, once the account
  holds a draft: `/write/l-…` to `/write/<id>`), call
  `replaceAddressInView(url)` from `@/shell/renameAddress`. It replaces the
  address on this site, the router follows (`usePathname` reads the new
  path; `useParams` keeps the params the page was drawn with), and the
  shell treats it as the same page view: no
  face switch, no closing of the open sheets, the same history entry with a
  new path (Back still leaves to where the reader came from), and focus and
  scroll stay. It does not add a history entry, does not change the page
  that is drawn, and does not take another site's address. While the
  person is leaving the page (a link, Back or Forward, the header's back,
  or a surface's own push that calls `noteLeaving`), it does nothing until
  the navigation arrives, so it never cancels a navigation that is still
  loading. A surface that navigates with `router.push` or `router.back`
  calls `noteLeaving(href)` (`@/shell/address`) first. A
  `history.pushState`, `replaceState` or `router.replace` of your own is a
  change of page to the shell: it switches faces and closes the sheets.
  Filters and tabs belong in the query or the hash.
- Only the roman Latin file (60 KB) is preloaded. On a first view, Chromium
  uses a face that was not preloaded only from the cache, so italic text
  shows in the fallback italic beside the real roman for that view, and in
  Literata from the next page; WebKit uses the italic when it arrives within
  the block period. Nothing moves either way.
- Do not preload more font files from a surface: the italic and the two Latin
  Extended files would add about 160 KB to every page that loads them.
- Follow-up, not built: preloads a page asks for when its server-rendered
  text needs them (an italic mark, letters outside basic Latin), for example
  `readingFontPreloads({ italic, extended })` for the article view and Today.
  next/font does not expose a font file's address, so it needs either a
  second `localFont` call per route (a preload for the whole route, not per
  document) or the files at a stable path.
- `bun run perf:font-fallbacks` holds every package's `fontFallback` route
  to 0 px of movement when the fonts arrive late, also with the roman on time
  and the italic late, checks that the next page view reads in Literata, and
  reports each reading face's width against its fallback (within 2.5
  percent).

## Known bounds

- A list of articles (Today's "More to read", a writer's page) can show a
  hidden article's card for up to 60 seconds after it is hidden: the list
  cache keeps it that long, until the cache is fixed on the backend.

## Signed-in routes need no server guard

`app/(app)/(signed-in)/` has no server-side check, and needs none: no route
in the shell reads an auth cookie or queries account data on the server.
The rule is on the client: nothing with a name, a figure or a row renders
before auth answers (a neutral skeleton while it loads, the sign-in prompt
when signed out), and with no script a signed-in page asks the person to
sign in (`/pocket`). A route that ever reads account data on the server
needs a server guard first.

## Landmarks on a public page

What a test or an assistive technology finds, so selectors are written
once:

- **Every page:** one `main` (`#content`, the skip link's target). There is
  no `banner` landmark: the shell has no site header, by design (the bar or
  the rail carries the places).
- **Phone, a place (Today, Shelf, Write):** a `navigation` named "Main" (the
  bar) with links Today, Shelf, Write and the balance item. A 110 px paper
  fade sits behind the bar, solid up to its top edge. With large text, when
  the four items no longer fit, Today, Shelf and Write show their icons
  only and keep their names; nothing leaves the screen at 200%.
- **Phone, a pushed screen (an article, a writer's page, search):** no
  navigation landmark (the bar is hidden). The way home is the back link at
  the top of `main`, named "Back to …" (`PushedHeader`, a plain link to
  `fallbackHref` when the screen was opened from outside).
- **Desktop (1024 px and up), every page:** a `navigation` named "Main" (the
  rail) with the wordmark link "Quilltip" to `/`, Today, Shelf, Write and
  the balance item.

So a test that needs "a link home" uses
`getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Today' })`
on places and on desktop, and `getByRole('link', { name: /^Back to/ })` on a
pushed screen on a phone; never `role=banner`.

## The pushed header on scroll

`PushedHeader` slides away on a scroll down and comes back on the reader's own scroll up (`shell/headerOnScroll.ts`). What counts as the reader's:

1. **A gesture.** It starts with a wheel, a touch move, a scrolling key, or a press on the page's own scrollbar. It lasts until the scroll that input asked for has come and ended. A press on the page, or a key that does not scroll, ends it at once. The header carries `data-scrolling` while it lasts.
2. **Keys that do not scroll the page.** A key a control uses itself is not a gesture: typing in a field, text area, select or the editor; arrows in a list, menu, slider, radio group or tabs; Space on a button, disclosure or switch. Neither is a key a script already handled (`preventDefault`). Space and arrows on a link or on the page do scroll.
3. **The scrollbar.** Dragging a classic scrollbar (one that takes room beside the page) is the reader's scroll, so the header comes back when it is dragged up. Overlay scrollbars (macOS by default, phones) send the page no press. There the header comes back at the top, at the end, or on the next wheel or touch.
4. **Never by script.** A place restored, an anchor landing or a `scrollTo` has no gesture, so it never brings the header back over the line it placed.
5. **Focus.** Focus moved into the hidden header shows it at once, and the page does not move.

## Sheets, dialogs and focus

`Sheet` and `Dialog` follow these rules; a surface that moves focus itself
follows them too (use `focusDestination` from `@/system/inputModality`).

1. **Where a sheet or dialog opens.** Focus lands on its title, or on the
   first meaningful control when that control has `data-autofocus`; never on
   Close. Close is visible, reachable and last in the Tab order.
2. **Rings only for the keyboard.** A focus ring shows only after keyboard
   use. Opening by touch or pointer draws no ring, because Chrome carries
   `:focus-visible` into the next script focus.
3. **Tab wraps, in every engine.** Tab and Shift+Tab move through every
   control and wrap, and so do Option+Tab and Shift+Option+Tab in Safari
   (by default Safari's plain Tab reaches only text fields).
4. **Focus goes back.** On Escape or Close, focus returns to the element
   that opened the sheet (opened by a key, the focused control; opened by a
   tap or a click, the control pressed, since Safari focuses none), or to the page content (`#content`, else `main`)
   if that element is gone, never the page body. If the page has moved
   focus by the time a sheet goes (it unmounted mid-close), focus stays
   where the page put it. Lazily loaded sheets keep focus on the title after
   their body arrives. `e2e/helpers/modalFocus.ts` checks a modal by its role
   and its own `aria-labelledby`.
5. **Back closes what is on top.** An open sheet or dialog is one history
   entry at the same address (`useModal`, through `system/modalHistory.ts`).
   - The browser's Back closes the topmost one through its `onClose`. The
     page and its scroll position stay, the press hold applies, and focus
     goes back to the opener.
   - A close by its own controls (Close, Escape, an action, a drag) marks its
     entry closed at once, with no asynchronous step that could race a
     navigation started in the same task. Back steps over a closed entry, so
     one Back after it leaves the page, and Back from a page reached by the
     sheet's action returns to the page that was under the sheet.
   - A sheet opened from inside a sheet adds an entry, and Back closes them
     in order. A sheet that opens while the page is on a closed entry (one
     replacing another, or a quick close and open) takes that entry over, so
     repeats never grow the history.
   - A sheet opened before the person did anything on the page (a deep link)
     adds none. Forward after a Back-close reopens nothing. A page restored
     from the back-forward cache closes its sheets.
   - A sheet's own steps, changed by its state (Add money's steps), are not
     entries: Back closes the whole sheet. A surface that wants Back to step
     through its states asks the shell first.
   - A surface does nothing for this: every sheet and dialog built on
     `Sheet`, `Dialog` or `useModal` gets it. Never call `history.back()` to
     close a sheet.
6. **Focus after a payment starts.** Safari does not focus a button on
   click, so never rely on the pressed button holding focus. When a tip or
   any money act starts, move focus to its status ("Sending $1"); when it
   finishes, to the result ("Sent $1 to Tomás", or the reason it failed),
   always with `preventScroll`. When the status leaves, focus goes back to
   the control only if the control still holds it: track that (you moved
   focus there, and the person has not pressed elsewhere or tabbed away).
   "Focus is on the body" is no test: in Safari a press on plain text leaves
   it there too. The change is read once, by focus: no live region repeats
   it. `TipControl` does all of this; a surface's own money sheets must too.
7. **No pointer press lands for 400 ms after a modal closes.** What the
   shell guarantees, for every `Sheet`, `Dialog` and modal built on
   `useModal` (`@/system/pressGuard`), with no conditions on why it closed:
   - When any modal closes or unmounts, for any reason (its Close, a
     button, the scrim, a drag, Escape, a result, `sheetStack`, a change of
     page, an error boundary), a hold runs for 400 ms.
   - During the hold, a pointer click anywhere on the page does nothing,
     unless it is inside a modal that opened after that close. A sheet left
     open under the one that closed is held too.
   - Keyboard and assistive-technology clicks (`detail === 0`: Enter,
     Space, a screen reader) always work.
   - Holds extend: another close inside the hold moves its end to 400 ms
     after that close, and only a modal opened after it is let through.
   - The hold starts with the close itself, in the commit that removes the
     modal, so no click falls between the modal leaving the page and the
     hold.

   A pointer press in the 400 ms after a keyboard close is lost too: a lost
   press is safe, a doubled press can send money. Not covered: a control
   that acts on `pointerdown` instead of `click`; a change of content inside
   a modal that stays open (hold your own presses there); a second finger
   held down across the close on a touch screen (not checked on a phone);
   the balance item when its session state really changes under a press (a
   stored token the backend rejects, a sign-in or sign-out in another tab):
   its two links switch, and that one press is lost without acting.

   Drop a guard of your own; `pressesHeld()` says whether a hold is in
   force. The tests: `scripts/system/sheet-press-guard.test.ts` (the real
   `Sheet` and `Dialog`) and `scripts/system/press-guard.test.ts`.

8. **A new path closes the sheets.** When the path changes, every open
   sheet closes: a link followed from a sheet never leaves it over the new
   page. Open a sheet after navigating, not before.
9. **Toasts survive a modal.** The toast region is one element that moves
   into the top modal and back; a toast keeps its time and is announced
   once. Every tap passes through a toast to what is under it, except on
   its one action; focus on the action pauses it (no hover needed).

10. **A field error is read once.** On submit, move focus to the first
    invalid `TextField`; its error comes with it (`aria-describedby`,
    "invalid"). When focus stays elsewhere (a server answer while the reader
    is on the button), pass `errorAnnouncement="live"`: a polite live region,
    present from the start, says it. Never both.

11. **A list of choices opens on the first usable one.** A menu, a
    radio group or a list in a sheet puts focus on the first choice the
    reader can use, never a disabled or unavailable one (`Menu` items take
    `disabled`; arrow keys skip them too).

## Money

- Amounts come from the money layer (`hooks/payments`): a `Money` value
  `{ cents, display }`. Show it with `MoneyFigure`. Never format, round or
  add up money in a surface.
- Before the server answers, pass `value={null} status="loading"`: the
  figure holds its space. When payments are down, `status="unavailable"`.
  A placeholder zero is never drawn.
- A figure converted at today's price (the reader's balance, held in XLM)
  comes with `converted: true` on the value from the money layer: the
  figure writes "≈ $18.40" (two decimals) and a screen reader hears
  "about". A direction comes in the money layer's text ("−$1.00",
  "+$1.95", "≈ −$1.00") and is heard as "minus" or "plus". A label that says an
  amount in words uses `spokenValue(value)`: the money layer's `spoken`
  when it gives one, else the same words the layer uses ("9.75 cents",
  "1 dollar 95", "about 18 dollars 40"). "≈" and "→"
  are drawn in the platform face, which has both. The bar's balance item shows it in a fixed 86 px slot,
  with or without "≈". Everything fixed at tip time is exact and bare.
- Amounts are exact: two decimals, and up to six when the amount has
  fractions of a cent ("$1.95", "$0.0975", "$2.925"). An amount below the
  sixth decimal reads "$0.00" with the exact token amount one tap away.
  "<$0.01" is never used. "≈" appears only on a figure converted at today's
  price (held in a token, a wallet's holdings, the token picker), never on
  a tip, a row or a receipt. The money layer writes these; the figure lays
  them out and refuses anything else (it then says "Unavailable").
- Dollars only. Token names appear only in the token picker.
- The tip is `TipControl`, wired to `useTip(...)`: pass `state`, `amount`,
  `amounts`, `setAmount` and `tip`. It says "Sent" only after the server
  accepted. No swipe, no long press, no Undo.
- Full lime (marker) means money that is yours (your tip, accepted; Sent);
  other readers' tips are soft or faint; a chosen line is an ink underline,
  never a fill. Danger means failure
  only, never a negative amount. Money in uses `tone="in"`.
- One testnet line, in two forms. Long: "Quilltip runs on Stellar testnet.
  Tips have no cash value." Short (`<TestnetNote short />`, where room is
  tight, such as a dock or a receipt's foot): "Stellar testnet. No cash
  value." `TestnetNote` carries them and nothing else. A screen that shows a
  tip or balance amount in dollars says it once; a screen with no money
  figure says nothing. No screen says it twice. "Practice money" names only
  the gift, inside the first-tip sheet's notices.
- Counts say what they count: "132 tips", never "readers" unless the figure
  is a count of distinct readers.
- A failed tip says "You were not charged." only when the server refused
  it (`tipOutcome`); a tip whose answer was lost says "Checking your tip".
  Pending says "On its way".

## States every surface handles

| State                                | How                                                                                                                     |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Loading, public                      | Nothing: content is in the first response                                                                               |
| Loading, signed-in                   | `loading.tsx` in the signed-in segment, or `Skeleton` at final size inside a region with `aria-busy`                    |
| Empty                                | `EmptyState`: what is empty, and the one action that fills it; `headingLevel` (1 to 3) when it is a section of the page |
| Error                                | The route's `error.tsx` falls back to `app/(app)/error.tsx`; inline problems use `Notice tone="failure"`                |
| Offline                              | `Notice tone="offline"`; the tip control has its own offline phase                                                      |
| Payments unavailable                 | Figures `status="unavailable"`; reading is unaffected                                                                   |
| Long, missing and right-to-left text | Test with `system/gallery/samples.ts` `worst` values                                                                    |

## Naming

- Components: PascalCase, one per file, named for what they are
  (`BalanceFigure`, not `NewBalance` or `BalanceV3`).
- CSS: one file per surface, `components/<area>/<area>.css`, inside
  `@layer surfaces`. Classes `qt-<area>__<part>`; state in `data-*`
  attributes. Only tokens: no hex, no raw `oklch()`, no `z-index` outside the
  layer tokens, no `100vh` (use `100dvh`).
- Copy: second person, short, no jargon (no "tab", "voucher", "settle",
  "wallet address", "XLM", "USDC" outside the token picker). The product is
  "Quilltip"; published pieces are "articles"; their link says "Read more".

## Checklist before a surface pull request

- [ ] The legacy route and everything only it used are deleted in this pull request.
- [ ] Public routes: the article or list is in the server HTML; the no-script spec covers the route.
- [ ] Every state in the table above is reachable in the fixture suite.
- [ ] Every control is at least 44 by 44 px; contrast passes in light and dark (`systemAudit`).
- [ ] Focus order follows the page; focus is visible; sheets return focus.
- [ ] A control that leaves by itself while it has focus moves focus first; focus never falls to the page body.
- [ ] Reduced motion: nothing travels; meaning is carried in words.
- [ ] No horizontal scroll at 360, 375 and 390.
- [ ] Money: only `MoneyFigure` and `TipControl` show amounts; no surface math; testnet said once.
- [ ] First-load JavaScript within the route's budget: the first CI measurement plus 2 KB (public routes at most 195 KB gzip for now, target 150).
- [ ] `bun run check` passes.
