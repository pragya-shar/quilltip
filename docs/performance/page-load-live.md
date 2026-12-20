# Page-Load Performance

- **Captured:** 2026-12-19T13:51:11.425Z
- **Commit:** unknown (not passed with --commit)
- **Base URL:** https://www.quilltip.me
- **Tool:** Playwright chromium (headless) with Navigation Timing, Paint Timing and LCP APIs
- **Runs:** 3 cold loads per page and device; tables show the median
- **LCP target:** median largest contentful paint (LCP) at or under 2000 ms
- **Full load target:** the later of the median load event and, where measured, the median content ready at or under 4000 ms
- **Exit code:** the verdicts are reported only; a page over a target does not fail the run
- **Content ready:** time until the page can be used: Today’s opening is shown, or the dashboard stats have loaded

## Devices and networks

- **desktop:** Desktop Chromium, 1280x900 viewport; Unthrottled connection from the measuring machine
- **mobile:** Mobile emulation, 375x812 viewport, 2x DPR, touch; Slow 4G (150 ms RTT, 1.6 Mbps down, 750 kbps up), 4x CPU slowdown

## Desktop

| Page    | Path               | Load event (ms) | FCP (ms) | LCP (ms) | Content ready (ms) | DOM content loaded (ms) | Network idle (ms) | LCP    | Full load |
| ------- | ------------------ | --------------: | -------: | -------: | -----------------: | ----------------------: | ----------------: | ------ | --------- |
| today   | `/`                |             797 |      776 |      776 |                836 |                     750 |              1973 | within | within    |
| article | `/joys/of-gardens` |            1990 |      708 |     1732 |                n/a |                     854 |              2854 | within | within    |
| profile | `/joys`            |            1095 |      760 |      760 |                n/a |                     733 |              2555 | within | within    |

## Throttled mobile

| Page    | Path               | Load event (ms) | FCP (ms) | LCP (ms) | Content ready (ms) | DOM content loaded (ms) | Network idle (ms) | LCP    | Full load |
| ------- | ------------------ | --------------: | -------: | -------: | -----------------: | ----------------------: | ----------------: | ------ | --------- |
| today   | `/`                |            2275 |     1084 |     1084 |               2388 |                    1002 |              4075 | within | within    |
| article | `/joys/of-gardens` |            5090 |     1280 |     1280 |                n/a |                    1121 |              6744 | within | over      |
| profile | `/joys`            |            4387 |     1120 |     1120 |                n/a |                     886 |              5732 | within | over      |

## Console and network watch

### today (`/`, desktop)

- HTTP status: 200
- Final path: `/`
- Document transfer size (median): 12091 bytes
- Console errors:
  - None
- Failed or >=400 requests:
  - None

### article (`/joys/of-gardens`, desktop)

- HTTP status: 200
- Final path: `/joys/of-gardens`
- Document transfer size (median): 13815 bytes
- Console errors:
  - None
- Failed or >=400 requests:
  - None

### profile (`/joys`, desktop)

- HTTP status: 200
- Final path: `/joys`
- Document transfer size (median): 8281 bytes
- Console errors:
  - None
- Failed or >=400 requests:
  - None

### today (`/`, mobile)

- HTTP status: 200
- Final path: `/`
- Document transfer size (median): 12091 bytes
- Console errors:
  - None
- Failed or >=400 requests:
  - None

### article (`/joys/of-gardens`, mobile)

- HTTP status: 200
- Final path: `/joys/of-gardens`
- Document transfer size (median): 13815 bytes
- Console errors:
  - None
- Failed or >=400 requests:
  - None

### profile (`/joys`, mobile)

- HTTP status: 200
- Final path: `/joys`
- Document transfer size (median): 8282 bytes
- Console errors:
  - None
- Failed or >=400 requests:
  - None

## Notes

- The signed-in dashboard was not measured: no saved session was given (`--auth-state`).
- The site runs on Stellar testnet. Measured signed out.
- The measuring machine was heavily loaded during the run (load average 81 to 87). The 4x CPU slowdown applies on top of that, so the mobile timings are more likely high than low. Treat this run as indicative.
- Run before the two targets were split; the LCP and Full load columns and the Result section judge its medians against the two targets.

## Result

- **LCP:** every measured page is within 2000 ms in this run.
- **Full load:** these pages are over 4000 ms in this run:
  - article (`/joys/of-gardens`, mobile): median load event 5090 ms
  - profile (`/joys`, mobile): median load event 4387 ms
