# Tab screens (`components/tab/`)

Reader tab home and the writer's collect panel
(issue #449). Stellar testnet only. Every state renders through the payment
kit (`components/payments/`, `docs/design-system/payment-states.md`).

| Entry                | Where              | Loads with `import()` |
| -------------------- | ------------------ | --------------------- |
| `TabPageLoader`      | `/dashboard/tab`   | `TabHomeLive`         |
| `CollectPanelLoader` | `/dashboard/stats` | `CollectPanelLive`    |

Nothing here may enter the first load of `/`, `/login`, `/articles` or the
article page: mount only the two entries above, never the components they
load.

## Services seam

The screens read and act only through `TabServices`
(`lib/tab-ui/types.ts`): Convex reads and prepares, Stellar RPC, the wallet,
and the session-key store. `hooks/tab/useLiveTabServices.ts` is the app's;
`e2e/fixtures/tab-ui/services.ts` is the fixture's (port 4183).
