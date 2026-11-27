# Greenagonia mobile storefront

A phone-sized version of the storefront in `site/`. It fires the same `bad-payment-deploy`
incident into PagerDuty, with the same URL parameters, the same browser storage keys and the same
dedup keys, so an incident started on a phone can be resolved from the desktop site or the other
way round.

Plain HTML, CSS and JS. No build step.

## Use it

Open your link from `./greenagonia urls`, pointed at the mobile site:

```
https://greenagonia.apps.fintonlabs.com/?pdkey=<routing-key>&pdchangekey=<github-key>&pdldkey=<ld-key>
```

The keys are saved in the browser and removed from the address bar. Then:

1. Tap **Checkout**, then **Pay**. The order stops at "Charging payment" and the alert cascade
   starts (2 change events, then 12 alerts over 58 seconds).
2. Open the **Operations console** (link in the footer, or triple-tap the footer brand, or add
   `?ops=1`) to watch each alert go out, fire again without a checkout, send a test alert, or
   **Resolve all**.

To make every admin's link point here: `./greenagonia site-url https://greenagonia.apps.fintonlabs.com`.

| Parameter | Stored as | Purpose |
|---|---|---|
| `?pdkey=` | `gn_pd_routing_key` | Events API v2 routing key for alerts |
| `?pdchangekey=` | `gn_pd_change_key` | change events, GitHub deploys |
| `?pdldkey=` | `gn_pd_ld_key` | change events, LaunchDarkly flags |
| `?pdenv=` | not stored | environment segment of the dedup key (default `demo`) |
| `?ops=1` | not stored | open the operations console |

With no routing key saved, checkout succeeds and nothing is sent. Double-tap the header wordmark to
paste a key by hand.

## What differs from the desktop site

- If the phone locks or the tab is hidden mid-cascade, the remaining alerts are sent as soon as the
  page is visible again. The screen is also kept awake while a cascade is running, where the
  browser allows it.
- **Resolve all** keeps any alert PagerDuty did not accept, so it can be retried.
- One page: no separate shop page, no category filters.

## Run it locally

```bash
docker compose up --build mobile     # http://localhost:8097
```

`products.js` and `scenarios.json` are copied from `site/` when the image is built, so there is one
copy of each. Never edit `site/scenarios.json` by hand; `make build` regenerates it.

## Deploy

Coolify application `greenagonia`, Dockerfile build pack, Dockerfile location `/mobile/Dockerfile`
with the repo root as build context, port 80.
