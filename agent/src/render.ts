import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, errors, type BrowserContext, type Page } from 'playwright';
import { EXTENSION_PATH, ZOOM_EXTENSION_PATH, blocksHostname, configureBlocker, loadHosts, setCaptureZoom } from './blocker.ts';

export const RENDERER_VERSION = 4;
export type CaptureErrorCode = 'http_error' | 'bot_wall' | 'auth_required' | 'empty_document' | 'timeout' | 'navigation_failed' | 'capture_failed';
export class CaptureError extends Error {
  readonly code: CaptureErrorCode;
  readonly status?: number;
  constructor(code: CaptureErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'CaptureError';
    this.code = code;
    this.status = status;
  }
}

export function classifyCaptureFailure(error: unknown): CaptureErrorCode {
  if (error instanceof CaptureError) return error.code;
  return error instanceof errors.TimeoutError ? 'timeout' : 'capture_failed';
}

interface DocumentState {
  title: string;
  heading: string;
  text: string;
  challenge: boolean;
  password: boolean;
  visual: boolean;
}

export function classifyDocument(state: DocumentState): CaptureErrorCode | undefined {
  const short = state.text.length < 4_000;
  const wall = /^(?:just a moment|access denied|attention required|verify (?:you are|you're|that you)(?: (?:human|a human|not a robot))?|checking your browser|robot check|security verification|please unblock|enable javascript and cookies|captcha)\s*(?:[.!…]+\s*)?(?:$|[|:-]\s*\S)/i;
  if (short && (wall.test(state.title.trim()) ||
      (state.challenge && (wall.test(state.heading.trim()) || wall.test(state.text.trim()))))) return 'bot_wall';
  const auth = /^(?:sign in|log in|login|authentication required|sign in required|subscribe to (?:read|continue)|subscription required)(?:\b|[.!])/i;
  if (short && ((state.password && (auth.test(state.title.trim()) || auth.test(state.heading.trim()) || auth.test(state.text.trim()))) ||
      /^(?:subscription required|subscribe to (?:read|continue))\s*[.!]?$/i.test(state.heading.trim()) ||
      /^(?:please |you must |you need to )?(?:sign in|log in|subscribe) to (?:read|continue|access|view)\b/i.test(state.text.trim()))) return 'auth_required';
  if (state.text.trim().length < 80 && !state.visual) return 'empty_document';
  return undefined;
}

async function documentState(page: Page): Promise<DocumentState> {
  return page.evaluate(() => {
    const win = globalThis as any;
    const doc = win.document;
    const visible = (el: any) => {
      const box = el.getBoundingClientRect();
      const css = win.getComputedStyle(el);
      return box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < win.innerHeight &&
        box.right > 0 && box.left < win.innerWidth && css.visibility !== 'hidden' && css.display !== 'none' && css.opacity !== '0';
    };
    return {
      title: doc.title,
      heading: [...doc.querySelectorAll('h1')].find(visible)?.innerText ?? '',
      text: doc.body?.innerText ?? '',
      challenge: !!doc.querySelector('form[action*="challenge"], #challenge-form, .cf-turnstile, .g-recaptcha, iframe[src*="recaptcha"], iframe[src*="hcaptcha"], input[name="cf-turnstile-response"], input[name="g-recaptcha-response"]'),
      password: [...doc.querySelectorAll('input[type="password"]')].some(visible),
      visual: [...doc.querySelectorAll('img, svg, canvas')].some((el: any) => {
        const box = el.getBoundingClientRect();
        return visible(el) && box.width >= 100 && box.height >= 60 &&
          (el.tagName !== 'IMG' || (el.complete && el.naturalWidth > 0));
      }),
    };
  });
}

/** Narrow, visual-only consent cleanup. No clicks, cookies or page reconstruction. */
export async function prepareCapture(page: Page, settleMs: number): Promise<void> {
  await page.waitForTimeout(settleMs);
  await page.evaluate(async () => {
    const win = globalThis as any;
    const doc = win.document;
    const hideConsent = () => {
      const known = '#onetrust-banner-sdk, #onetrust-consent-sdk, #CybotCookiebotDialog, #CybotCookiebotDialogBodyUnderlay, #didomi-notice, #didomi-popup, .qc-cmp2-container, .osano-cm-dialog, .cc-window, #cookie-banner, #cookie-consent-banner';
      const labeled = '[role="dialog"], [role="banner"], dialog';
      for (const el of doc.querySelectorAll(`${known}, ${labeled}`)) {
        if (el.matches('article, main') || el.querySelector('article, main')) continue;
        const css = win.getComputedStyle(el);
        const label = `${el.getAttribute('aria-label') ?? ''} ${doc.getElementById(el.getAttribute('aria-labelledby'))?.textContent ?? ''} ${el.innerText ?? ''}`;
        const overlay = ['fixed', 'sticky'].includes(css.position) || el.matches('dialog, [role="dialog"]');
        if (overlay && (el.matches(known) || /\bcookies?\b/i.test(label))) el.style.setProperty('display', 'none', 'important');
      }
    };
    hideConsent();
    win.scrollTo(0, Math.min(720, win.innerHeight));
    await new Promise((resolve) => win.setTimeout(resolve, 150));
    win.scrollTo(0, 0);
    hideConsent();
    const bounded = (promise: Promise<unknown>, ms: number) => Promise.race([
      promise.catch(() => undefined), new Promise((resolve) => win.setTimeout(resolve, ms)),
    ]);
    const images = [...doc.images].filter((img: any) => {
      const box = img.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < win.innerHeight && box.right > 0 && box.left < win.innerWidth;
    });
    for (const img of images) img.loading = 'eager';
    await Promise.all([
      bounded(doc.fonts.ready, 1_500),
      bounded(Promise.all(images.map((img: any) => img.decode().catch(() => undefined))), 2_000),
    ]);
    hideConsent();
    win.scrollTo(0, 0);
  });
}

export interface RenderConfig {
  width: number;
  height: number;
  quality: number;
  /** Hard ceiling on navigation. */
  timeoutMs: number;
  /** Quiet period after DOMContentLoaded to let above-the-fold paint settle. */
  settleMs: number;
  /** Playwright browser channel. 'chrome' uses the system install, no download. */
  channel?: string;
  executablePath?: string;
  proxy?: { server: string; bypass?: string };
  publicOnly?: boolean;
  captureTimeoutMs?: number;
  rejectBotWalls?: boolean;
}

export const DEFAULT_RENDER: RenderConfig = {
  width: 1280,
  height: 720,
  quality: 90,
  // Deliberately not `networkidle`. Third-party pages with ad refresh loops,
  // analytics beacons and websockets frequently never reach network idle, so
  // waiting for it means paying the full timeout on a large slice of URLs.
  timeoutMs: 12_000,
  settleMs: 1_200,
  channel: 'chromium',
};

/** Never affects an above-the-fold screenshot. */
const BLOCKED_TYPES = new Set(['media', 'websocket', 'eventsource', 'manifest']);

/** Each extension-enabled capture owns an ephemeral profile. Limit Chrome memory use. */
export class Renderer {
  #contexts = new Set<BrowserContext>();
  #active = 0;
  #waiting: (() => void)[] = [];
  #closed = false;
  #lastUsed = Date.now();
  // A plain field rather than a constructor parameter property: Node's
  // --experimental-strip-types runs in strip-only mode and cannot desugar
  // parameter properties, which is what lets this agent run without a build.
  #cfg: RenderConfig;

  constructor(cfg: RenderConfig = DEFAULT_RENDER) {
    this.#cfg = cfg;
  }

  /** Idle Chrome is a real battery draw on a laptop; relaunch costs ~1s. */
  async closeIfIdle(idleMs: number): Promise<boolean> {
    return this.#active === 0 && Date.now() - this.#lastUsed >= idleMs;
  }

  async close(): Promise<void> {
    this.#closed = true;
    for (const resume of this.#waiting.splice(0)) resume();
    await Promise.all([...this.#contexts].map((context) => context.close().catch(() => undefined)));
  }

  async render(url: string): Promise<Buffer> {
    this.#lastUsed = Date.now();
    if (this.#active >= 2) await new Promise<void>((resolve) => this.#waiting.push(resolve));
    if (this.#closed) throw new CaptureError('capture_failed', 'Renderer closed');
    this.#active++;
    let profile: string | undefined;
    let context: BrowserContext | null = null;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    try {
      const hosts = await loadHosts();
      profile = await mkdtemp(join(tmpdir(), 'betterhacker-capture-'));
      context = await chromium.launchPersistentContext(profile, {
        channel: this.#cfg.channel ?? 'chromium',
        executablePath: this.#cfg.executablePath,
        proxy: this.#cfg.proxy,
        timeout: 10_000,
        args: [
          `--disable-extensions-except=${EXTENSION_PATH},${ZOOM_EXTENSION_PATH}`,
          `--load-extension=${EXTENSION_PATH},${ZOOM_EXTENSION_PATH}`,
          '--disable-blink-features=AutomationControlled',
          '--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check',
          ...(this.#cfg.proxy ? ['--proxy-bypass-list=<-loopback>', '--disable-quic',
            '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'] : []),
        ],
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
        locale: 'en-US',
        extraHTTPHeaders: { 'Accept-Language': 'en-US,en;q=0.9' },
        viewport: { width: this.#cfg.width, height: this.#cfg.height },
        deviceScaleFactor: 1,
        ignoreHTTPSErrors: true,
        reducedMotion: 'reduce',
        serviceWorkers: 'block',
      });
      await context.addInitScript(() => {
        Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
      });
      this.#contexts.add(context);
      if (this.#closed) throw new CaptureError('capture_failed', 'Renderer closed');
      deadline = setTimeout(() => {
        timedOut = true;
        void context?.close().catch(() => undefined);
      }, 10_000);
      await configureBlocker(context);
      clearTimeout(deadline);
      if (this.#cfg.captureTimeoutMs) {
        deadline = setTimeout(() => {
          timedOut = true;
          void context?.close().catch(() => undefined);
        }, this.#cfg.captureTimeoutMs);
      }
      if (this.#cfg.publicOnly) await context.routeWebSocket('**/*', (socket) => socket.close());

      await context.route('**/*', (route) => {
        if (this.#cfg.publicOnly) {
          const target = new URL(route.request().url());
          if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password ||
              (target.port && !['80', '443'].includes(target.port))) return route.abort();
        }
        if (blocksHostname(hosts, new URL(route.request().url()).hostname)) return route.abort('blockedbyclient');
        if (BLOCKED_TYPES.has(route.request().resourceType())) return route.abort();
        return route.continue();
      });

      const page = await context.newPage();
      let status: number | undefined;
      page.on('response', (response) => {
        if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) status = response.status();
      });
      try {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: this.#cfg.timeoutMs });
      } catch (error) {
        if (status && status >= 400) throw new CaptureError('http_error', `HTTP ${status}`, status);
        if (!(error instanceof errors.TimeoutError)) throw new CaptureError('navigation_failed', String(error));
        // A stalled resource may delay DOMContentLoaded after useful HTML arrived.
        if (!status || classifyDocument(await documentState(page))) throw new CaptureError('timeout', 'Navigation timed out without a meaningful document');
      }
      if (status && status >= 400) throw new CaptureError('http_error', `HTTP ${status}`, status);
      await setCaptureZoom(context, page);
      await prepareCapture(page, this.#cfg.settleMs);
      if (status && status >= 400) throw new CaptureError('http_error', `HTTP ${status}`, status);
      const reason = classifyDocument(await documentState(page));
      if (reason && (reason === 'empty_document' || this.#cfg.rejectBotWalls)) throw new CaptureError(reason, reason.replaceAll('_', ' '));

      // Playwright's screenshot() only emits png/jpeg; CDP gives WebP directly,
      // matching what the backstop produces so R2 holds one content type.
      const client = await context.newCDPSession(page);
      const { data } = await client.send('Page.captureScreenshot', {
        format: 'webp',
        quality: this.#cfg.quality,
        captureBeyondViewport: false,
      });

      const buf = Buffer.from(data, 'base64');
      if (buf.byteLength === 0) throw new CaptureError('capture_failed', 'empty screenshot');
      return buf;
    } catch (error) {
      if (timedOut) throw new CaptureError('timeout', 'Capture deadline exceeded');
      throw error;
    } finally {
      clearTimeout(deadline);
      await context?.close().catch(() => undefined);
      if (context) this.#contexts.delete(context);
      if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 120 }).catch(() => undefined);
      this.#active--;
      this.#waiting.shift()?.();
    }
  }
}
