# Public website captures

The agent captures the actual website in an isolated ephemeral Playwright Chromium profile (`launchPersistentContext`). It keeps the site's URL, scripts, styles and layout. Output is a native 1280 by 720 WebP at quality 90 and device scale 1, captured at 110% native per-tab browser zoom (`chrome.tabs.setZoom(tab.id, 1.1)`). There is no HTML reconstruction or screenshot service.

## Readiness and limits

Navigation waits for DOMContentLoaded, with a 12-second navigation budget. The Azure runner closes each capture context after 16 seconds, runs four workers, and stops its batch after 220 seconds. It does not wait for network idle, which advertising and analytics can prevent indefinitely.

After the 1.2-second settle period, the renderer hides known consent overlays only when they are fixed, sticky or dialogs. Cookie-labeled dialogs and banners receive the same treatment. Article and main containers remain intact, including article IDs or classes containing `cookie` or `consent`. Cleanup changes visibility only. It does not click consent buttons or set consent cookies.

One small instant scroll (`behavior: 'instant'`), at most 720 pixels, triggers nearby lazy content, then jumps straight back to the top and waits one animation frame so pages with CSS `scroll-behavior: smooth` always capture from `scrollY = 0`. Above-fold images become eager and receive a shared two-second decode budget. Document fonts receive a 1.5-second readiness budget in parallel. Distant lazy images remain lazy. The screenshot stays viewport-only.

HTTP error responses, including 401, 403, 429 and server errors, cannot produce successful captures. A navigation timeout can continue only after a successful main-document response and meaningful document content. Blank documents fail. Strong challenge titles, or challenge markup paired with an anchored challenge heading on a short page, fail as bot walls. Articles mentioning CAPTCHA remain eligible. Dominant login forms and explicit subscription requirements fail as authentication walls. A normal sign-in navigation link does not reject an article.

These checks are conservative heuristics. Unknown challenge layouts can still require new signatures. The renderer does not solve CAPTCHA, bypass login or subscription requirements, import credentials, or add stealth patches. Existing public-target proxy protections, request checks, WebSocket blocking and service-worker blocking remain in place.

## Browser and cache

`BETTERHACKER_CHROMIUM_PATH` selects a locally installed full Chromium executable. `BETTERHACKER_CHROMIUM_CHANNEL` can select an installed channel instead. Chromium runs headless in a temporary profile directory per capture, loading two extensions: official uBlock Origin Lite (`.runtime/ubol/`, configured in complete filtering mode at level 3 with default plus all `annoyances` rulesets) and the local native-zoom extension (`zoom-extension/`, which applies 110% per-tab zoom via `chrome.tabs.setZoom`). Request routing also blocks hosts matching the 1Hosts Xtra list (`.runtime/1hosts-xtra.txt`). Run `scripts/install-blocker.sh` to install the uBOL extension and 1Hosts Xtra list into `.runtime/`.

Successful cache metadata includes `renderer_version: 4`. Older captures become eligible for one quality refresh even within the normal daily freshness window. Existing retry backoff still applies. Failed attempts preserve the last good image and its capture time and renderer version. Failure metadata includes a machine-readable `code`, such as `http_error`, `bot_wall`, `auth_required`, `empty_document` or `timeout`, alongside the error message. A failed refresh never replaces a good image with an error wall.

## Verification

From `agent`, use Node 24 selected with nvm:

```sh
npm run typecheck
BETTERHACKER_CHROMIUM_PATH=/path/to/chrome-linux64/chrome node --experimental-strip-types --test src/render.test.ts src/public-proxy.test.ts src/blocker.test.ts
```

Capture fixtures use a supervised loopback HTTP server with `publicOnly: false`. They do not contact external sites. They verify consent/article preservation, delayed font and image readiness, native WebP dimensions, HTTP errors, CAPTCHA/login/subscription rejection, and meaningful versus blank navigation timeouts. The four proxy tests separately verify the public-network boundary. `src/blocker.test.ts` verifies 1Hosts domain-boundary matching, installed 1Hosts Xtra filtering, uBOL complete-mode and annoyances rulesets, 110% native zoom, and isolated capture profiles. The delayed font fixture uses a local DejaVu font when available.

## Upstream research

Reviewed upstream source on November 7, 2026:

* [Playwright navigation documentation](https://github.com/microsoft/playwright/blob/main/docs/src/api/class-page.md) confirms HTTP errors do not throw from `goto`, so the renderer checks response status explicitly. DOMContentLoaded avoids an unbounded dependency on background requests.
* [Crawlee consent guidance](https://github.com/apify/crawlee/blob/master/docs/guides/cookie-modals.mdx) uses known consent-manager rules and bounded waits. This implementation borrows the narrow targeting approach without importing cookies or adding consent libraries.
* [Crawlee Playwright utilities](https://github.com/apify/crawlee/blob/master/packages/playwright-crawler/src/internals/utils/playwright-utils.ts) expose bounded scrolling and snapshot controls. We use a single short scroll for viewport capture rather than an infinite/full-page scroll.
* [Browserless screenshot implementation](https://github.com/browserless/browserless/blob/main/src/shared/screenshot.http.ts) exposes separate navigation, readiness, scroll and response-status controls and closes pages on every exit path. We retain those responsibilities inside the existing renderer without a remote service.
* [curl_cffi](https://github.com/lexiforest/curl_cffi/blob/main/README.md) is an HTTP client with TLS and HTTP fingerprint support. It is not a JavaScript-rendered screenshot replacement. Adding it would not improve font, layout or image readiness, so no dependency was added.
