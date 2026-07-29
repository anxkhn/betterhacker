import { chromium, type Browser, type BrowserContext } from 'playwright';

export interface RenderConfig {
  width: number;
  height: number;
  quality: number;
  /** Hard ceiling on navigation. */
  timeoutMs: number;
  /** Quiet period after DOMContentLoaded to let above-the-fold paint settle. */
  settleMs: number;
  /** Playwright browser channel. 'chrome' uses the system install, no download. */
  channel: string;
}

export const DEFAULT_RENDER: RenderConfig = {
  width: 1280,
  height: 720,
  quality: 80,
  // Deliberately not `networkidle`. Third-party pages with ad refresh loops,
  // analytics beacons and websockets frequently never reach network idle, so
  // waiting for it means paying the full timeout on a large slice of URLs.
  timeoutMs: 12_000,
  settleMs: 1_200,
  channel: 'chrome',
};

/** Resource types that never affect an above-the-fold screenshot. */
const BLOCKED_TYPES = new Set(['media', 'websocket', 'eventsource', 'manifest']);

/**
 * Owns one long-lived browser process and hands out isolated contexts.
 *
 * A fresh context per job keeps cookies, storage and service workers from
 * leaking between unrelated sites, which matters when the input is arbitrary
 * URLs from the internet. Contexts are cheap; browser launches are not, so the
 * process is reused until it dies or goes idle.
 */
export class Renderer {
  #browser: Browser | null = null;
  #launching: Promise<Browser> | null = null;
  #lastUsed = Date.now();
  // A plain field rather than a constructor parameter property: Node's
  // --experimental-strip-types runs in strip-only mode and cannot desugar
  // parameter properties, which is what lets this agent run without a build.
  #cfg: RenderConfig;

  constructor(cfg: RenderConfig = DEFAULT_RENDER) {
    this.#cfg = cfg;
  }

  /**
   * Memoizes the in-flight *launch promise*, not just the resulting browser.
   *
   * render() is called concurrently. Checking `#browser === null` and then
   * awaiting a launch is a race: every concurrent caller sees null and starts
   * its own Chrome, all but the last handle gets overwritten and orphaned, and
   * the orphans keep the event loop alive so the process never exits.
   */
  async #browserInstance(): Promise<Browser> {
    const existing = this.#browser;
    if (existing?.isConnected()) return existing;

    if (!this.#launching) {
      this.#launching = chromium
        .launch({
          channel: this.#cfg.channel,
          args: [
            '--disable-dev-shm-usage',
            '--no-first-run',
            '--no-default-browser-check',
          ],
        })
        .then((browser) => {
          this.#browser = browser;
          // If Chrome crashes or is killed, drop both handles so the next
          // call relaunches cleanly.
          browser.on('disconnected', () => {
            this.#browser = null;
            this.#launching = null;
          });
          return browser;
        })
        .catch((err) => {
          this.#launching = null;
          throw err;
        });
    }
    return this.#launching;
  }

  /**
   * Shut the browser down after a period with no work.
   *
   * This agent is expected to run on a laptop. An idle Chrome process is a
   * measurable battery draw for no benefit, and relaunching costs ~1s.
   */
  async closeIfIdle(idleMs: number): Promise<boolean> {
    if (!this.#browser || Date.now() - this.#lastUsed < idleMs) return false;
    await this.close();
    return true;
  }

  async close(): Promise<void> {
    const browser = this.#browser;
    this.#browser = null;
    this.#launching = null;
    await browser?.close().catch(() => undefined);
  }

  async render(url: string): Promise<Buffer> {
    this.#lastUsed = Date.now();
    const browser = await this.#browserInstance();

    let context: BrowserContext | null = null;
    try {
      context = await browser.newContext({
        viewport: { width: this.#cfg.width, height: this.#cfg.height },
        // deviceScaleFactor stays at 1. These are card thumbnails displayed
        // well under 1280px; rendering at 2x doubles cost for no visible gain.
        deviceScaleFactor: 1,
        ignoreHTTPSErrors: true,
        reducedMotion: 'reduce',
        serviceWorkers: 'block',
      });

      await context.route('**/*', (route) => {
        if (BLOCKED_TYPES.has(route.request().resourceType())) return route.abort();
        return route.continue();
      });

      const page = await context.newPage();
      await page.goto(url, {
        waitUntil: 'domcontentloaded',
        timeout: this.#cfg.timeoutMs,
      });

      // Best-effort cleanup of the two things that most often ruin a capture.
      // This callback is serialized and executed inside the page, so it sees
      // DOM globals that this project's Node lib config does not declare.
      await page
        .evaluate(() => {
          const doc = (globalThis as { document?: any }).document;
          if (!doc) return;
          const selectors = [
            '[id*="cookie" i]',
            '[class*="cookie" i]',
            '[id*="consent" i]',
            '[class*="consent" i]',
            '[aria-label*="cookie" i]',
          ].join(',');
          doc.querySelectorAll(selectors).forEach((el: { remove(): void }) => el.remove());
          (globalThis as { scrollTo?: (x: number, y: number) => void }).scrollTo?.(0, 0);
        })
        .catch(() => undefined);

      await page.waitForTimeout(this.#cfg.settleMs);

      // Playwright's own screenshot() only emits png/jpeg. Going through CDP
      // gets WebP directly, which matches what the Cloudflare backstop
      // produces and keeps a single content type in R2.
      const client = await context.newCDPSession(page);
      const { data } = await client.send('Page.captureScreenshot', {
        format: 'webp',
        quality: this.#cfg.quality,
        captureBeyondViewport: false,
      });

      const buf = Buffer.from(data, 'base64');
      if (buf.byteLength === 0) throw new Error('empty screenshot');
      return buf;
    } finally {
      await context?.close().catch(() => undefined);
    }
  }
}
