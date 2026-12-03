import puppeteer, { type BrowserWorker } from '@cloudflare/puppeteer';

/**
 * Quick Actions bill browser hours only. Browser Sessions bill browser hours
 * plus concurrent browsers, so they are used only as a fallback for pages that
 * need interaction. A fallback doubles the time spent on a bad URL, so it is
 * only safe alongside the retry cap in store.ts.
 */

/** Declared locally: quickAction() postdates many published workers-types versions. */
export interface BrowserRunBinding extends BrowserWorker {
  quickAction(action: 'screenshot', options: Record<string, unknown>): Promise<Response>;
}

export interface CaptureConfig {
  width: number;
  height: number;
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
  tier: 'quick' | 'session';
}

export const DEFAULT_CAPTURE: CaptureConfig = {
  width: 1280,
  height: 720,
  quality: 80,
  // networkidle on third-party pages often never settles (ad refresh loops,
  // beacons, websockets), which means paying the full timeout.
  timeoutMs: 8_000,
  settleMs: 1_200,
};

class CaptureError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message);
    this.name = 'CaptureError';
  }
}

function browserMsFrom(res: Response): number {
  const raw = res.headers.get('X-Browser-Ms-Used');
  const n = raw ? Number.parseInt(raw, 10) : NaN;
  return Number.isFinite(n) ? n : 0;
}

/** Cheapest path: browser hours only, no concurrency charge. */
async function captureQuick(
  browser: BrowserRunBinding,
  url: string,
  cfg: CaptureConfig
): Promise<CaptureResult> {
  const res = await browser.quickAction('screenshot', {
    url,
    viewport: { width: cfg.width, height: cfg.height, deviceScaleFactor: 1 },
    gotoOptions: {
      waitUntil: 'domcontentloaded',
      timeout: cfg.timeoutMs,
    },
    waitForTimeout: cfg.settleMs,
    addStyleTag: [
      {
        content: `${KNOWN_CMP_SELECTOR} { display: none !important; visibility: hidden !important; }`,
      },
    ],
    screenshotOptions: {
      type: 'webp',
      quality: cfg.quality,
      captureBeyondViewport: false,
    },
  });

  const browserMs = browserMsFrom(res);

  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 300);
    // 429 is our own rate limit (1 req/10s on Free), not the target's fault.
    throw new CaptureError(
      `quickAction ${res.status}: ${detail}`,
      res.status === 429 || res.status >= 500
    );
  }

  const body = new Uint8Array(await res.arrayBuffer());
  if (body.byteLength === 0) {
    throw new CaptureError('quickAction returned an empty body', true);
  }
  return { body, browserMs, tier: 'quick' };
}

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

/** Full CDP. Concurrency is billed, so this is opt-in. */
async function captureSession(
  browser: BrowserRunBinding,
  url: string,
  cfg: CaptureConfig
): Promise<CaptureResult> {
  const startedAt = Date.now();
  const session = await puppeteer.launch(browser);
  try {
    const page = await session.newPage();
    try {
      await page.setViewport({
        width: cfg.width,
        height: cfg.height,
        deviceScaleFactor: 1,
      });
      await page.goto(url, {
        waitUntil: 'domcontentloaded',
        timeout: cfg.timeoutMs,
      });

      await new Promise((r) => setTimeout(r, cfg.settleMs));

      // Runs inside the page, so it sees DOM globals the Worker lib omits.
      await page
        .evaluate(
          ({ knownCmp, knownAria }: { knownCmp: string; knownAria: string }) => {
            const win = globalThis as any;
            const doc = win.document;
            if (!doc) return;

            const skipTags = new Set([
              'SCRIPT',
              'STYLE',
              'LINK',
              'META',
              'NOSCRIPT',
              'BR',
              'HR',
              'PATH',
              'G',
              'DEFS',
              'SYMBOL',
              'USE',
              'OPTION',
            ]);
            const consentRe =
              /\b(cookies?|cookie\s+(settings|policy|preferences|notice)|consent|gdpr|ccpa|your\s+privacy|privacy\s+(policy|preferences|settings|choices|notice)|accept\s+all|reject\s+all|manage\s+preferences)\b/i;
            const newsletterRe =
              /\b(newsletter|sign\s+up\s+for|subscribe\s+to|join\s+our\s+(newsletter|mailing\s+list)|enter\s+your\s+email)\b/i;
            const dialogNewsletterRe = /\b(newsletter|subscribe|sign\s+up)\b/i;
            const rgbaRe = /^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)$/i;

            const isProtected = (el: any) =>
              !el ||
              el.matches('html, body, main, article') ||
              Boolean(el.querySelector('body, main, article'));
            const isHidden = (css: any) =>
              css.display === 'none' || css.visibility === 'hidden';

            let hidPopup = false;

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
              const overlay =
                css.position === 'fixed' ||
                css.position === 'sticky' ||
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
              const isFixedOrSticky =
                css.position === 'fixed' || css.position === 'sticky';
              const z = Number.parseInt(css.zIndex, 10);
              const hasHighZ = Number.isFinite(z) && z >= 10;
              if (
                !isDialog &&
                !(isFixedOrSticky && (hasHighZ || el.matches('[role="banner"]')))
              ) {
                continue;
              }

              const box = el.getBoundingClientRect();
              if (box.width <= 0 || box.height <= 0) continue;
              const labelledBy = el.getAttribute('aria-labelledby');
              const label = `${el.getAttribute('aria-label') ?? ''} ${labelledBy ? (doc.getElementById(labelledBy)?.textContent ?? '') : ''} ${el.innerText ?? ''}`.trim();
              if (!label || (!isDialog && label.length > 2500)) continue;

              const isNavHeader = !isDialog && el.matches('header, nav');
              const matchesConsent = consentRe.test(label);
              const matchesNewsletter = isDialog
                ? dialogNewsletterRe.test(label)
                : !isNavHeader && newsletterRe.test(label);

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
                const coversViewport =
                  box.width >= win.innerWidth * 0.9 &&
                  box.height >= win.innerHeight * 0.9 &&
                  box.left <= 10 &&
                  box.top <= 10;
                if (!coversViewport) continue;
                const bgMatch = rgbaRe.exec(css.backgroundColor ?? '');
                const bgAlpha = bgMatch ? Number.parseFloat(bgMatch[1]) : 0;
                const opacity = Number.parseFloat(css.opacity ?? '1');
                const isTranslucentBg =
                  (bgAlpha > 0 && bgAlpha < 1) ||
                  (Boolean(css.backgroundColor) &&
                    css.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
                    css.backgroundColor !== 'transparent' &&
                    Number.isFinite(opacity) &&
                    opacity > 0 &&
                    opacity < 1);
                if (!isTranslucentBg || (el.innerText ?? '').trim().length > 0) continue;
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

            win.scrollTo?.({ top: 0, left: 0, behavior: 'instant' });
          },
          { knownCmp: KNOWN_CMP_SELECTOR, knownAria: KNOWN_ARIA_CONSENT_SELECTOR }
        )
        .catch(() => undefined);

      const shot = await page.screenshot({ type: 'webp', quality: cfg.quality });
      const body =
        typeof shot === 'string'
          ? new TextEncoder().encode(shot)
          : Uint8Array.from(shot as ArrayLike<number>);

      if (body.byteLength === 0) {
        throw new CaptureError('session returned an empty body', false);
      }
      // No X-Browser-Ms-Used on this path, so charge wall clock to the budget.
      return { body, browserMs: Date.now() - startedAt, tier: 'session' };
    } finally {
      await page.close().catch(() => undefined);
    }
  } finally {
    // Docs are explicit: a session left open keeps burning browser time until
    // it idles out (60s default). Always close, even on the error path.
    await session.close().catch(() => undefined);
  }
}

/**
 * Capture `url`, preferring the cheap path. `allowSessionFallback` should only
 * be true on a URL's final attempt, or every transient failure costs two renders.
 */
export async function capture(
  browser: BrowserRunBinding,
  url: string,
  cfg: CaptureConfig,
  allowSessionFallback: boolean
): Promise<CaptureResult> {
  try {
    return await captureQuick(browser, url, cfg);
  } catch (err) {
    const quickError = err instanceof Error ? err.message : String(err);

    // Never escalate a rate limit into a second, more expensive render.
    const rateLimited = err instanceof CaptureError && quickError.includes('429');
    if (!allowSessionFallback || rateLimited) throw err;

    try {
      return await captureSession(browser, url, cfg);
    } catch (fallbackErr) {
      const msg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
      throw new CaptureError(`quick[${quickError}] session[${msg}]`, false);
    }
  }
}
