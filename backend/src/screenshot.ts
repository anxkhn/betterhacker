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

      // Runs inside the page, so it sees DOM globals the Worker lib omits.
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
