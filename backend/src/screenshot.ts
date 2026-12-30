import {
  buildFallbackCardData,
  detectResponseBlocker,
  extractDomain,
  extractOgMetadata,
  fetchTwitterOEmbed,
  isPdfContentType,
  isPdfUrl,
  isTwitterUrl,
  renderFallbackCardHtml,
  type StoryHint,
} from '../../agent/src/fallback-card.ts';

/** Declared locally: quickAction() postdates many published workers-types versions. */
export interface BrowserRunBinding {
  quickAction(action: 'screenshot', options: Record<string, unknown>): Promise<Response>;
}

export interface CaptureConfig {
  /** CSS viewport width (1164 @ 1.1x scale = 1280px output, matching 110% native Ctrl+ zoom). */
  width: number;
  /** CSS viewport height (655 @ 1.1x scale = 720px output, matching 110% native Ctrl+ zoom). */
  height: number;
  /** Full-page zoom factor applied via deviceScaleFactor. */
  deviceScaleFactor: number;
  quality: number;
  /** Hard ceiling on navigation. Every wasted second here is billed. */
  timeoutMs: number;
  /** Quiet period after DOMContentLoaded to let above-the-fold paint settle. */
  settleMs: number;
}

export interface CaptureResult {
  body: Uint8Array;
  /** Browser time actually billed, per the X-Browser-Ms-Used response header. */
  browserMs: number;
  tier: 'quick' | 'card';
}

export const DEFAULT_CAPTURE: CaptureConfig = {
  width: 1164,
  height: 655,
  deviceScaleFactor: 1.1,
  quality: 85,
  // networkidle on third-party pages often never settles (ad refresh loops,
  // beacons, websockets), which means paying the full timeout.
  timeoutMs: 8_000,
  settleMs: 1_500,
};

const CHROME_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36';

const FALLBACK_HTTP_STATUSES = new Set([403, 429, 503]);

const REJECT_RESOURCE_TYPES = ['media', 'websocket', 'eventsource', 'manifest'];

/** Hosts that are never public. The browser follows redirects itself, so preflight alone is not enough. */
export const PRIVATE_HOST_PATTERN =
  '^(https?|wss?):\\/\\/([^/?#]*@)?(\\[|\\d+\\.\\d+\\.\\d+\\.\\d+([:/?#]|$)|([^/?#]*\\.)?(localhost|local|internal)\\.?([:/?#]|$))';

/** Curated high-frequency ad, tracker, and CMP script hosts for Quick Actions. */
const REJECT_REQUEST_PATTERNS = [
  PRIVATE_HOST_PATTERN,
  '^https?:\\/\\/([^/]+\\.)?(doubleclick\\.net|googlesyndication\\.com|googleadservices\\.com|google-analytics\\.com|googletagmanager\\.com|adservice\\.google\\.com|amazon-adsystem\\.com|adnxs\\.com|criteo\\.com|taboola\\.com|outbrain\\.com|pubmatic\\.com|rubiconproject\\.com|openx\\.net|casalemedia\\.com|indexww\\.com|scorecardresearch\\.com|quantserve\\.com|hotjar\\.com|clarity\\.ms|segment\\.io|mixpanel\\.com|amplitude\\.com|fullstory\\.com|intercom\\.io|drift\\.com)\\/',
  '^https?:\\/\\/([^/]+\\.)?(cookielaw\\.org|onetrust\\.com|cookiebot\\.com|didomi\\.io|usercentrics\\.eu|trustarc\\.com|truste\\.com|osano\\.com|quantcast\\.mgr\\.consensu\\.org|privacy-mgmt\\.com|consentmanager\\.net|cookieyes\\.com|iubenda\\.com|evidon\\.com|transcend\\.io)\\/',
];

const KNOWN_CMP_SELECTOR = [
  '#onetrust-consent-sdk',
  '#onetrust-banner-sdk',
  '.onetrust-pc-dark-filter',
  '#CybotCookiebotDialog',
  '#CybotCookiebotDialogBodyUnderlay',
  '#didomi-host',
  '#didomi-notice',
  '#didomi-popup',
  '.didomi-popup-container',
  '.qc-cmp2-container',
  '#truste-consent-track',
  '.truste_overlay',
  '.truste_box_overlay',
  '#usercentrics-root',
  '.cky-consent-container',
  '.cky-overlay',
  '.osano-cm-window',
  '.osano-cm-dialog',
  '.klaro',
  '.cmplz-cookiebanner',
  '#sp_message_container_',
  '[id^="sp_message_container"]',
  '#cookie-law-info-bar',
  '.fc-consent-root',
  '.fc-dialog-overlay',
  '.evidon-banner',
  '#consent_blackbar',
  '[data-testid="cookie-policy-dialog"]',
  '.cc-window',
  '#cookie-banner',
  '#cookie-consent-banner',
].join(', ');

const KNOWN_ARIA_CONSENT_SELECTOR = [
  '[aria-label*="cookie" i]',
  '[aria-label*="consent" i]',
].join(', ');

/**
 * Shared in-page cleanup script matching agent/src/render.ts prepareCapture():
 * hides CMP/cookie/newsletter overlays, unlocks scroll, triggers instant lazy
 * image/font decode, and guarantees scrollY = 0 with instant scroll behavior.
 */
const PREPARE_SCRIPT = `(() => {
  const knownCmp = ${JSON.stringify(KNOWN_CMP_SELECTOR)};
  const knownAria = ${JSON.stringify(KNOWN_ARIA_CONSENT_SELECTOR)};
  const win = globalThis;
  const doc = win.document;
  if (!doc || !doc.body) return;

  const skipTags = new Set(['SCRIPT','STYLE','LINK','META','NOSCRIPT','BR','HR','PATH','G','DEFS','SYMBOL','USE','OPTION']);
  const consentRe = /\\b(cookies?|cookie\\s+(settings|policy|preferences|notice)|consent|gdpr|ccpa|your\\s+privacy|privacy\\s+(policy|preferences|settings|choices|notice)|accept\\s+all|reject\\s+all|manage\\s+preferences)\\b/i;
  const newsletterRe = /\\b(newsletter|sign\\s+up\\s+for|subscribe\\s+to|join\\s+our\\s+(newsletter|mailing\\s+list)|enter\\s+your\\s+email)\\b/i;
  const dialogNewsletterRe = /\\b(newsletter|subscribe|sign\\s+up)\\b/i;
  const rgbaRe = /^rgba\\(\\s*\\d+\\s*,\\s*\\d+\\s*,\\s*\\d+\\s*,\\s*([0-9.]+)\\s*\\)$/i;

  const isProtected = (el) => !el || el.matches('html, body, main, article') || Boolean(el.querySelector('body, main, article'));
  const isHidden = (css) => css.display === 'none' || css.visibility === 'hidden';

  let hidPopup = false;
  const hideConsent = () => {
    for (const el of doc.querySelectorAll(knownCmp)) {
      if (isProtected(el)) continue;
      if (!isHidden(win.getComputedStyle(el))) {
        el.style.setProperty('display', 'none', 'important');
        hidPopup = true;
      }
    }
    for (const el of doc.querySelectorAll(knownAria)) {
      if (isProtected(el)) continue;
      const css = win.getComputedStyle(el);
      if (isHidden(css)) continue;
      const overlay = css.position === 'fixed' || css.position === 'sticky' ||
        el.matches('dialog, [role="dialog"], [role="banner"], [aria-modal="true"]');
      if (overlay) {
        el.style.setProperty('display', 'none', 'important');
        hidPopup = true;
      }
    }
    for (const el of doc.querySelectorAll('body *')) {
      if (skipTags.has(el.tagName) || isProtected(el)) continue;
      const css = win.getComputedStyle(el);
      if (isHidden(css)) continue;
      const isDialog = el.matches('dialog, [role="dialog"], [aria-modal="true"]');
      const isFixedOrSticky = css.position === 'fixed' || css.position === 'sticky';
      const z = Number.parseInt(css.zIndex, 10);
      const hasHighZ = Number.isFinite(z) && z >= 10;
      if (!isDialog && !(isFixedOrSticky && (hasHighZ || el.matches('[role="banner"]')))) continue;

      const box = el.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) continue;
      const labelledBy = el.getAttribute('aria-labelledby');
      const label = ((el.getAttribute('aria-label') || '') + ' ' + (labelledBy ? (doc.getElementById(labelledBy)?.textContent || '') : '') + ' ' + (el.innerText || '')).trim();
      if (!label || (!isDialog && label.length > 2500)) continue;

      const isNavHeader = !isDialog && el.matches('header, nav');
      const matchesConsent = consentRe.test(label);
      const matchesNewsletter = isDialog ? dialogNewsletterRe.test(label) : !isNavHeader && newsletterRe.test(label);
      if (matchesConsent || matchesNewsletter) {
        el.style.setProperty('display', 'none', 'important');
        hidPopup = true;
      }
    }
    if (hidPopup) {
      for (const el of doc.querySelectorAll('body *')) {
        if (skipTags.has(el.tagName) || isProtected(el)) continue;
        const css = win.getComputedStyle(el);
        if (isHidden(css) || css.position !== 'fixed') continue;
        const z = Number.parseInt(css.zIndex, 10);
        if (!Number.isFinite(z) || z < 10) continue;
        const box = el.getBoundingClientRect();
        if (box.width < win.innerWidth * 0.9 || box.height < win.innerHeight * 0.9 || box.left > 10 || box.top > 10) continue;
        const bgMatch = rgbaRe.exec(css.backgroundColor || '');
        const bgAlpha = bgMatch ? Number.parseFloat(bgMatch[1]) : 0;
        const opacity = Number.parseFloat(css.opacity || '1');
        const isTranslucentBg = (bgAlpha > 0 && bgAlpha < 1) ||
          (Boolean(css.backgroundColor) && css.backgroundColor !== 'rgba(0, 0, 0, 0)' && css.backgroundColor !== 'transparent' && Number.isFinite(opacity) && opacity > 0 && opacity < 1);
        if (!isTranslucentBg || (el.innerText || '').trim().length > 0) continue;
        el.style.setProperty('display', 'none', 'important');
      }
      for (const root of [doc.documentElement, doc.body]) {
        if (!root) continue;
        const rootCss = win.getComputedStyle(root);
        if (rootCss.overflow === 'hidden' || rootCss.overflowY === 'hidden') {
          root.style.setProperty('overflow', 'visible', 'important');
          root.style.setProperty('overflow-y', 'visible', 'important');
        }
      }
    }
  };

  hideConsent();
  win.scrollTo({ top: Math.min(720, win.innerHeight), left: 0, behavior: 'instant' });
  win.setTimeout(() => {
    win.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    hideConsent();
    for (const img of doc.images) {
      const box = img.getBoundingClientRect();
      if (box.width > 0 && box.height > 0 && box.top < win.innerHeight && box.left < win.innerWidth) {
        img.loading = 'eager';
      }
    }
  }, 150);
  win.setTimeout(() => {
    hideConsent();
    win.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }, 600);
})();`;

export class CaptureError extends Error {
  readonly browserMs: number;
  readonly throttled: boolean;
  constructor(message: string, browserMs: number, throttled = false) {
    super(message);
    this.browserMs = browserMs;
    this.throttled = throttled;
    this.name = 'CaptureError';
  }
}

// actionTimeout limits the whole request, so no capture can use more than its reservation.
export const CAPTURE_RESERVATION_MS = 20_000;

function browserMsFrom(res: Response): number {
  const raw = res.headers.get('X-Browser-Ms-Used');
  const n = raw ? Number.parseInt(raw, 10) : NaN;
  if (Number.isFinite(n) && n >= 0) return n;
  return res.status === 429 ? 0 : CAPTURE_RESERVATION_MS;
}

async function readCapture(res: Response, tier: CaptureResult['tier']): Promise<CaptureResult> {
  const browserMs = browserMsFrom(res);
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 300);
    throw new CaptureError(
      `quickAction ${tier} ${res.status}: ${detail}`, browserMs, res.status === 429
    );
  }
  const body = new Uint8Array(await res.arrayBuffer());
  if (body.byteLength === 0) {
    throw new CaptureError(`quickAction ${tier} returned an empty body`, browserMs);
  }
  return { body, browserMs, tier };
}

interface PreflightResult {
  status: number;
  headers: Record<string, string>;
  finalUrl: string;
  contentType: string;
  html?: string;
}

function isSafePublicUrl(raw: string): URL | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  if (u.port && u.port !== '80' && u.port !== '443') return null;
  return new RegExp(PRIVATE_HOST_PATTERN).test(u.href) ? null : u;
}

/**
 * Free Worker fetch() preflight to detect PDFs, WAF/bot walls, auth walls, and
 * 403/429/503 responses before spending any metered Browser Run milliseconds.
 * Follows at most 5 redirects manually, validating each hop, and only reads
 * HTML body bytes (capped at 256 KB) when a fallback card needs OG metadata.
 */
async function preflight(url: string): Promise<PreflightResult | 'unsafe' | null> {
  try {
    let current = url;
    const deadline = AbortSignal.timeout(4_000);
    for (let hop = 0; hop <= 5; hop++) {
      const parsed = isSafePublicUrl(current);
      if (!parsed) return 'unsafe';
      const res = await fetch(parsed.href, {
        redirect: 'manual',
        signal: deadline,
        headers: {
          'User-Agent': CHROME_UA,
          'Accept-Language': 'en-US,en;q=0.9',
          Accept: 'text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.8',
        },
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        await res.body?.cancel().catch(() => undefined);
        if (!location || hop === 5) return null;
        current = new URL(location, parsed).href;
        continue;
      }
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
      const contentType = headers['content-type'] ?? '';
      const finalUrl = res.url || parsed.href;
      const needsBody =
        Boolean(detectResponseBlocker(res.status, headers, finalUrl)) ||
        FALLBACK_HTTP_STATUSES.has(res.status);
      let html: string | undefined;
      if (needsBody && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let text = '';
        let bytes = 0;
        const maxBytes = 262_144;
        try {
          while (bytes < maxBytes) {
            const { done, value } = await reader.read();
            if (done || !value) break;
            const slice =
              bytes + value.byteLength > maxBytes ? value.subarray(0, maxBytes - bytes) : value;
            bytes += slice.byteLength;
            text += decoder.decode(slice, { stream: true });
          }
          text += decoder.decode();
        } finally {
          await reader.cancel().catch(() => undefined);
        }
        html = text;
      } else {
        await res.body?.cancel().catch(() => undefined);
      }
      return {
        status: res.status,
        headers,
        finalUrl,
        contentType,
        html,
      };
    }
    return null;
  } catch {
    return null;
  }
}

/** Render a self-contained fallback card (PDF, Twitter oEmbed, or WAF OG card). */
async function captureCard(
  browser: BrowserRunBinding,
  html: string,
  quality: number
): Promise<CaptureResult> {
  const res = await browser.quickAction('screenshot', {
    html,
    gotoOptions: { timeout: DEFAULT_CAPTURE.timeoutMs, waitUntil: 'domcontentloaded' },
    actionTimeout: CAPTURE_RESERVATION_MS,
    viewport: { width: 1280, height: 720, deviceScaleFactor: 1 },
    screenshotOptions: {
      type: 'webp',
      quality,
      captureBeyondViewport: false,
    },
  });
  return readCapture(res, 'card');
}

/** Cheapest path: browser hours only, no concurrency charge. */
async function captureQuick(
  browser: BrowserRunBinding,
  url: string,
  cfg: CaptureConfig
): Promise<CaptureResult> {
  const res = await browser.quickAction('screenshot', {
    url,
    userAgent: CHROME_UA,
    setExtraHTTPHeaders: { 'Accept-Language': 'en-US,en;q=0.9' },
    viewport: {
      width: cfg.width,
      height: cfg.height,
      deviceScaleFactor: cfg.deviceScaleFactor,
    },
    gotoOptions: {
      waitUntil: 'domcontentloaded',
      timeout: cfg.timeoutMs,
    },
    rejectResourceTypes: REJECT_RESOURCE_TYPES,
    rejectRequestPattern: REJECT_REQUEST_PATTERNS,
    addStyleTag: [
      {
        content: `${KNOWN_CMP_SELECTOR} { display: none !important; visibility: hidden !important; }`,
      },
    ],
    addScriptTag: [{ content: PREPARE_SCRIPT }],
    waitForTimeout: cfg.settleMs,
    actionTimeout: CAPTURE_RESERVATION_MS,
    screenshotOptions: {
      type: 'webp',
      quality: cfg.quality,
      captureBeyondViewport: false,
    },
  });

  return readCapture(res, 'quick');
}

/**
 * Capture `url`, preferring the cheap path with Azure Hermes parity:
 * free preflight -> PDF/WAF/X.com fallback card or 110% Quick Action.
 */
export async function capture(
  browser: BrowserRunBinding,
  url: string,
  cfg: CaptureConfig
): Promise<CaptureResult> {
  // All stories with this URL share the image, so a card must not show the title or user of one of them.
  const effectiveHint: StoryHint = { url, domain: extractDomain(url) };

  // Free preflight avoids spending browser time on PDFs, Twitter walls, or WAF blocks.
  if (isPdfUrl(url)) {
    const cardData = buildFallbackCardData(effectiveHint, { kind: 'pdf' });
    return await captureCard(browser, renderFallbackCardHtml(cardData), cfg.quality);
  }

  if (isTwitterUrl(url)) {
    const tweet = await fetchTwitterOEmbed(url).catch(() => undefined);
    const cardData = buildFallbackCardData(effectiveHint, { kind: 'twitter', tweet: tweet ?? undefined });
    return await captureCard(browser, renderFallbackCardHtml(cardData), cfg.quality);
  }

  const probe = await preflight(url);
  if (probe === 'unsafe') throw new CaptureError('blocked target', 0);
  if (probe) {
    if (isPdfContentType(probe.contentType) || isPdfUrl(probe.finalUrl)) {
      const cardData = buildFallbackCardData(effectiveHint, { kind: 'pdf' });
      return await captureCard(browser, renderFallbackCardHtml(cardData), cfg.quality);
    }
    const blocker = detectResponseBlocker(probe.status, probe.headers, probe.finalUrl);
    if (blocker || FALLBACK_HTTP_STATUSES.has(probe.status)) {
      const og = probe.html ? extractOgMetadata(probe.html) : undefined;
      const cardData = buildFallbackCardData(effectiveHint, { kind: 'blocked', og });
      return await captureCard(browser, renderFallbackCardHtml(cardData), cfg.quality);
    }
  }

  return captureQuick(browser, url, cfg);
}
