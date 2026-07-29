import puppeteer, { type BrowserWorker } from '@cloudflare/puppeteer';

/**
 * Two ways to reach the same Browser Run binding, with different billing.
 *
 *  Tier 1 - Quick Actions (`env.BROWSER.quickAction('screenshot', ...)`)
 *    Stateless. Billed for browser hours ONLY. No concurrency dimension.
 *    Cloudflare launches, navigates, captures and tears down for us.
 *
 *  Tier 2 - Browser Sessions (`puppeteer.launch(env.BROWSER)`)
 *    Full CDP control. Billed for browser hours PLUS concurrent browsers
 *    ($2/browser/month above 10 on Paid; hard cap of 3 on Free, and only one
 *    new instance every 20s on Free). Only worth paying for when we actually
 *    need to interact with the page.
 *
 * Tier 1 handles the overwhelming majority of HN links. Tier 2 exists for the
 * pages Tier 1 cannot get: cookie walls, lazy-loaded hero images, anything
 * needing a scroll or a click before the viewport is worth capturing.
 *
 * Because a fallback *doubles* the browser time spent on a bad URL, it is only
 * safe in combination with the tombstoning in store.ts. Never enable the
 * fallback without a retry cap.
 */

/**
 * Minimal shape of the Browser Run binding. Declared locally rather than
 * relying on the ambient type: quickAction() postdates many published versions
 * of @cloudflare/workers-types, so importing it would break the typecheck on
 * older type packages.
 */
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
  // 8s, not 15-30s. `networkidle2` on third-party pages frequently never
  // settles (ad refresh loops, analytics beacons, websockets), so the old
  // config paid the full timeout on a large slice of URLs. A bounded
  // domcontentloaded + short settle costs ~2.5s instead of 15-30s.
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

/** Tier 1: cheapest path. Browser hours only, no concurrency charge. */
async function captureQuick(
  browser: BrowserRunBinding,
  url: string,
  cfg: CaptureConfig
): Promise<CaptureResult> {
  const res = await browser.quickAction('screenshot', {
    url,
    viewport: {
      width: cfg.width,
      height: cfg.height,
      // Was 1.5, which silently rendered 1920x1080 and rasterized 2.25x the
      // pixels for a card thumbnail nobody views above 640px wide.
      deviceScaleFactor: 1,
    },
    gotoOptions: {
      waitUntil: 'domcontentloaded',
      timeout: cfg.timeoutMs,
    },
    waitForTimeout: cfg.settleMs,
    screenshotOptions: {
      type: 'webp',
      quality: cfg.quality,
      captureBeyondViewport: false,
    },
  });

  const browserMs = browserMsFrom(res);

  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 300);
    // 429 is our own rate limit (1 req/10s on Free, 10/s on Paid), not the
    // target's fault. Always worth retrying and never worth tombstoning.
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

/** Tier 2: full CDP. Costs more (concurrency is billed) so it is opt-in. */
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

      // The whole reason to be on this tier: nudge the page before capturing.
      // This callback is serialized and runs inside the page, not in the
      // Worker, so it sees DOM globals the Worker's lib config does not declare.
      await page
        .evaluate(() => {
          const doc = (globalThis as { document?: any }).document;
          if (!doc) return;
          const kill = [
            '[id*="cookie" i]',
            '[class*="cookie" i]',
            '[id*="consent" i]',
            '[class*="consent" i]',
            '[aria-label*="cookie" i]',
          ].join(',');
          doc.querySelectorAll(kill).forEach((el: { remove(): void }) => el.remove());
          (globalThis as { scrollTo?: (x: number, y: number) => void }).scrollTo?.(0, 0);
        })
        .catch(() => undefined);

      await new Promise((r) => setTimeout(r, cfg.settleMs));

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
 * Capture `url`, preferring the cheap tier.
 *
 * `allowSessionFallback` should only be true on a URL's final attempt,
 * otherwise every transient failure costs two renders instead of one.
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

    // Never escalate a rate-limit into a second, more expensive render.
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
