import { execFile } from 'node:child_process';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { chromium, errors, type BrowserContext, type Page } from 'playwright';
import { EXTENSION_PATH, ZOOM_EXTENSION_PATH, blocksHostname, configureBlocker, loadHosts, setCaptureZoom } from './blocker.ts';
import {
  RENDERER_VERSION,
  buildFallbackCardData,
  classifyDocument,
  detectResponseBlocker,
  extractOgMetadata,
  fetchTwitterOEmbed,
  isPdfContentType,
  isPdfUrl,
  isTwitterUrl,
  renderFallbackCardHtml,
  type CaptureErrorCode,
  type DocumentState,
  type StoryHint,
} from './fallback-card.ts';
import { publicTarget, resolvePublic } from './public-proxy.ts';

const execFileAsync = promisify(execFile);

export {
  RENDERER_VERSION,
  classifyDocument,
  detectResponseBlocker,
  isPdfContentType,
  isPdfUrl,
  type CaptureErrorCode,
  type DocumentState,
  type StoryHint,
};

const PDF_MAX_BYTES = 15 * 1024 * 1024;
const PDF_FETCH_TIMEOUT_MS = 12_000;
const PDFTOPPM_TIMEOUT_MS = 10_000;
const FALLBACK_HTTP_STATUSES = new Set([403, 429, 503]);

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

const CHALLENGE_SELECTOR = [
  'form[action*="challenge"]',
  '#challenge-form',
  '#cf-wrapper',
  '#cf-error-details',
  '#challenge-running',
  '#challenge-stage',
  '#turnstile-wrapper',
  '.cf-turnstile',
  'iframe[src*="challenges.cloudflare.com"]',
  'script[src*="/cdn-cgi/challenge-platform/"]',
  '#px-captcha',
  'iframe[src*="captcha-delivery.com"]',
  '#captcha-container',
  'aws-waf-captcha',
  '.g-recaptcha',
  'iframe[src*="recaptcha"]',
  'iframe[src*="hcaptcha"]',
  'input[name="cf-turnstile-response"]',
  'input[name="g-recaptcha-response"]',
].join(', ');

async function documentState(page: Page): Promise<DocumentState> {
  return page.evaluate((challengeSelector: string) => {
    const win = globalThis as any;
    const doc = win.document;
    const visible = (el: any) => {
      const box = el.getBoundingClientRect();
      const css = win.getComputedStyle(el);
      return box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < win.innerHeight &&
        box.right > 0 && box.left < win.innerWidth && css.visibility !== 'hidden' && css.display !== 'none' && css.opacity !== '0';
    };
    return {
      url: win.location.href,
      title: doc.title,
      heading: [...doc.querySelectorAll('h1')].find(visible)?.innerText ?? '',
      text: doc.body?.innerText ?? '',
      challenge: !!doc.querySelector(challengeSelector),
      password: [...doc.querySelectorAll('input[type="password"]')].some(visible),
      visual: [...doc.querySelectorAll('img, svg, canvas')].some((el: any) => {
        const box = el.getBoundingClientRect();
        return visible(el) && box.width >= 100 && box.height >= 60 &&
          (el.tagName !== 'IMG' || (el.complete && el.naturalWidth > 0));
      }),
    };
  }, CHALLENGE_SELECTOR);
}

async function fetchPdfBytes(rawUrl: string, publicOnly: boolean): Promise<Buffer> {
  let current = rawUrl;
  const deadline = AbortSignal.timeout(PDF_FETCH_TIMEOUT_MS);

  for (let hop = 0; hop <= 5; hop++) {
    const parsed = publicOnly ? publicTarget(current) : new URL(current);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('unsupported PDF protocol');
    if (publicOnly) await resolvePublic(parsed.hostname);

    const res = await fetch(parsed.href, {
      redirect: 'manual',
      signal: deadline,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
        Accept: 'application/pdf,*/*;q=0.8',
      },
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location || hop === 5) throw new Error('too many PDF redirects');
      current = new URL(location, parsed).href;
      continue;
    }

    if (!res.ok) throw new Error(`PDF HTTP ${res.status}`);
    const contentLength = Number(res.headers.get('content-length') ?? '0');
    if (Number.isFinite(contentLength) && contentLength > PDF_MAX_BYTES) {
      throw new Error('PDF exceeds size limit');
    }
    if (!res.body) throw new Error('empty PDF body');

    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = res.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > PDF_MAX_BYTES) {
          await reader.cancel().catch(() => undefined);
          throw new Error('PDF exceeds size limit');
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }

    const buffer = Buffer.concat(chunks, total);
    const hasMagic = buffer.subarray(0, 1024).includes('%PDF-');
    if (!hasMagic && !isPdfContentType(res.headers.get('content-type') ?? undefined)) {
      throw new Error('response is not a PDF');
    }
    return buffer;
  }

  throw new Error('too many PDF redirects');
}

async function renderPdfPageOneWebp(pdfBytes: Buffer, quality: number): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), 'betterhacker-pdf-'));
  try {
    const inputPath = join(dir, 'input.pdf');
    const outputPrefix = join(dir, 'page');
    const pngPath = `${outputPrefix}.png`;
    const webpPath = `${outputPrefix}.webp`;
    await writeFile(inputPath, pdfBytes);
    try {
      await execFileAsync(
        'pdftoppm',
        ['-png', '-f', '1', '-l', '1', '-singlefile', '-r', '144', inputPath, outputPrefix],
        { timeout: PDFTOPPM_TIMEOUT_MS }
      );
    } catch {
      await execFileAsync(
        'gs',
        ['-q', '-dSAFER', '-dBATCH', '-dNOPAUSE', '-sDEVICE=png16m', '-r144', '-dFirstPage=1', '-dLastPage=1', `-sOutputFile=${pngPath}`, inputPath],
        { timeout: PDFTOPPM_TIMEOUT_MS }
      );
    }
    try {
      await execFileAsync(
        'ffmpeg',
        ['-y', '-loglevel', 'error', '-i', pngPath, '-vf', "scale='min(1280,iw)':-1", '-c:v', 'libwebp', '-quality', String(quality), webpPath],
        { timeout: PDFTOPPM_TIMEOUT_MS }
      );
    } catch {
      await execFileAsync(
        'cwebp',
        ['-quiet', '-q', String(quality), '-resize', '1280', '0', pngPath, '-o', webpPath],
        { timeout: PDFTOPPM_TIMEOUT_MS }
      );
    }
    const webp = await readFile(webpPath);
    if (webp.byteLength === 0) throw new Error('empty PDF webp output');
    return webp;
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined);
  }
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

/** Narrow, visual-only consent cleanup. No clicks, cookies or page reconstruction. */
export async function prepareCapture(page: Page, settleMs: number): Promise<void> {
  await page.waitForTimeout(settleMs);
  await page.evaluate(async ({ knownCmp, knownAria }: { knownCmp: string; knownAria: string }) => {
    const win = globalThis as any;
    const doc = win.document;
    const skipTags = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'NOSCRIPT', 'BR', 'HR', 'PATH', 'G', 'DEFS', 'SYMBOL', 'USE', 'OPTION']);
    const consentRe = /\b(cookies?|cookie\s+(settings|policy|preferences|notice)|consent|gdpr|ccpa|your\s+privacy|privacy\s+(policy|preferences|settings|choices|notice)|accept\s+all|reject\s+all|manage\s+preferences)\b/i;
    const newsletterRe = /\b(newsletter|sign\s+up\s+for|subscribe\s+to|join\s+our\s+(newsletter|mailing\s+list)|enter\s+your\s+email)\b/i;
    const dialogNewsletterRe = /\b(newsletter|subscribe|sign\s+up)\b/i;
    const rgbaRe = /^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)$/i;

    const isProtected = (el: any) =>
      !el || el.matches('html, body, main, article') || Boolean(el.querySelector('body, main, article'));
    const isHidden = (css: any) => css.display === 'none' || css.visibility === 'hidden';

    let anyPopupHidden = false;

    const hideConsent = () => {
      for (const el of doc.querySelectorAll(knownCmp)) {
        if (isProtected(el)) continue;
        if (!isHidden(win.getComputedStyle(el))) {
          el.style.setProperty('display', 'none', 'important');
          anyPopupHidden = true;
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
          anyPopupHidden = true;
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
        const label = `${el.getAttribute('aria-label') ?? ''} ${labelledBy ? (doc.getElementById(labelledBy)?.textContent ?? '') : ''} ${el.innerText ?? ''}`.trim();
        if (!label || (!isDialog && label.length > 2500)) continue;

        const isNavHeader = !isDialog && el.matches('header, nav');
        const matchesConsent = consentRe.test(label);
        const matchesNewsletter = isDialog
          ? dialogNewsletterRe.test(label)
          : !isNavHeader && newsletterRe.test(label);

        if (matchesConsent || matchesNewsletter) {
          el.style.setProperty('display', 'none', 'important');
          anyPopupHidden = true;
        }
      }

      if (anyPopupHidden) {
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
    };
    hideConsent();
    win.scrollTo({ top: Math.min(720, win.innerHeight), left: 0, behavior: 'instant' });
    await new Promise((resolve) => win.setTimeout(resolve, 150));
    win.scrollTo({ top: 0, left: 0, behavior: 'instant' });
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
    win.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    await new Promise((resolve) => win.requestAnimationFrame(() => resolve(undefined)));
  }, { knownCmp: KNOWN_CMP_SELECTOR, knownAria: KNOWN_ARIA_CONSENT_SELECTOR });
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
  useBlocker?: boolean;
  requireBlocker?: boolean;
  maxConcurrent?: number;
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
  readonly activeNavigationHosts = new Set<string>();
  #activeNavigationHostCounts = new Map<string, number>();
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

  isActiveNavigationHost(hostname: string): boolean {
    const normalized = hostname.toLowerCase().replace(/\.$/, '');
    return Boolean(normalized) && this.activeNavigationHosts.has(normalized);
  }

  #trackNavigationHost(hostname: string, tracked: Set<string>): void {
    const normalized = hostname.toLowerCase().replace(/\.$/, '');
    if (!normalized || tracked.has(normalized)) return;
    tracked.add(normalized);
    this.#activeNavigationHostCounts.set(normalized, (this.#activeNavigationHostCounts.get(normalized) ?? 0) + 1);
    this.activeNavigationHosts.add(normalized);
  }

  #releaseNavigationHosts(tracked: Set<string>): void {
    for (const host of tracked) {
      const next = (this.#activeNavigationHostCounts.get(host) ?? 1) - 1;
      if (next <= 0) {
        this.#activeNavigationHostCounts.delete(host);
        this.activeNavigationHosts.delete(host);
      } else {
        this.#activeNavigationHostCounts.set(host, next);
      }
    }
    tracked.clear();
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

  async #capturePage(context: BrowserContext, page: Page): Promise<Buffer> {
    // Playwright's screenshot() only emits png/jpeg; CDP gives WebP directly,
    // matching what the backstop produces so R2 holds one content type.
    const client = await context.newCDPSession(page);
    try {
      const { data } = await client.send('Page.captureScreenshot', {
        format: 'webp',
        quality: this.#cfg.quality,
        captureBeyondViewport: false,
      });
      const buf = Buffer.from(data, 'base64');
      if (buf.byteLength === 0) throw new CaptureError('capture_failed', 'empty screenshot');
      return buf;
    } finally {
      await client.detach().catch(() => undefined);
    }
  }

  async #captureHtml(context: BrowserContext, html: string): Promise<Buffer> {
    const cardPage = await context.newPage();
    try {
      await cardPage.setContent(html, { waitUntil: 'load', timeout: 5_000 });
      return await this.#capturePage(context, cardPage);
    } finally {
      await cardPage.close().catch(() => undefined);
    }
  }

  async #renderPdf(context: BrowserContext, url: string, hint?: StoryHint): Promise<Buffer> {
    const pdfHint: StoryHint = hint ?? { url };
    try {
      const pdfBytes = await fetchPdfBytes(url, Boolean(this.#cfg.publicOnly));
      return await renderPdfPageOneWebp(pdfBytes, this.#cfg.quality);
    } catch {
      const cardData = buildFallbackCardData(pdfHint, { kind: 'pdf' });
      return await this.#captureHtml(context, renderFallbackCardHtml(cardData));
    }
  }

  async #renderFallback(context: BrowserContext, url: string, hint: StoryHint, pageHtml?: string): Promise<Buffer> {
    if (isTwitterUrl(url)) {
      const tweet = await fetchTwitterOEmbed(url);
      const cardData = buildFallbackCardData(hint, { kind: 'twitter', tweet });
      return await this.#captureHtml(context, renderFallbackCardHtml(cardData));
    }
    const og = pageHtml ? extractOgMetadata(pageHtml) : undefined;
    const cardData = buildFallbackCardData(hint, { kind: 'blocked', og });
    return await this.#captureHtml(context, renderFallbackCardHtml(cardData));
  }

  async render(url: string, hint?: StoryHint): Promise<Buffer> {
    this.#lastUsed = Date.now();
    const maxConcurrent = Math.max(1, this.#cfg.maxConcurrent ?? 2);
    while (this.#active >= maxConcurrent && !this.#closed) {
      await new Promise<void>((resolve) => this.#waiting.push(resolve));
    }
    if (this.#closed) throw new CaptureError('capture_failed', 'Renderer closed');
    this.#active++;
    let profile: string | undefined;
    let context: BrowserContext | null = null;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const trackedHosts = new Set<string>();
    try {
      try {
        this.#trackNavigationHost(new URL(url).hostname, trackedHosts);
      } catch {
        // Invalid URLs fail downstream during navigation.
      }
      const directPdf = isPdfUrl(url);
      if (directPdf) {
        try {
          const pdfBytes = await fetchPdfBytes(url, Boolean(this.#cfg.publicOnly));
          return await renderPdfPageOneWebp(pdfBytes, this.#cfg.quality);
        } catch {
          // Fall back to Chromium card only if direct PDF rendering fails.
        }
      }
      const wantBlocker = !directPdf && (this.#cfg.useBlocker ?? true);
      const requireBlocker = !directPdf && (this.#cfg.requireBlocker ?? false);
      let hosts = new Set<string>();
      let hasUbol = false;
      if (wantBlocker) {
        try {
          hosts = await loadHosts();
        } catch (error) {
          if (requireBlocker || (error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
        }
        hasUbol = await access(join(EXTENSION_PATH, 'manifest.json')).then(() => true, () => false);
        if (!hasUbol && requireBlocker) {
          throw new CaptureError('capture_failed', `uBOL extension missing at ${EXTENSION_PATH}`);
        }
      }
      const extensions = hasUbol ? `${EXTENSION_PATH},${ZOOM_EXTENSION_PATH}` : ZOOM_EXTENSION_PATH;
      profile = await mkdtemp(join(tmpdir(), 'betterhacker-capture-'));
      context = await chromium.launchPersistentContext(profile, {
        channel: this.#cfg.channel ?? 'chromium',
        executablePath: this.#cfg.executablePath,
        proxy: this.#cfg.proxy,
        timeout: 10_000,
        args: [
          `--disable-extensions-except=${extensions}`,
          `--load-extension=${extensions}`,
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
      if (hasUbol) {
        deadline = setTimeout(() => {
          timedOut = true;
          void context?.close().catch(() => undefined);
        }, 10_000);
        await configureBlocker(context);
        clearTimeout(deadline);
      }
      if (this.#cfg.captureTimeoutMs) {
        deadline = setTimeout(() => {
          timedOut = true;
          void context?.close().catch(() => undefined);
        }, this.#cfg.captureTimeoutMs);
      }
      if (this.#cfg.publicOnly) await context.routeWebSocket('**/*', (socket) => socket.close());

      await context.route('**/*', (route) => {
        let target: URL;
        try {
          target = new URL(route.request().url());
        } catch {
          return route.abort();
        }
        const isNavigation = route.request().isNavigationRequest();
        if (isNavigation && target.hostname && ['http:', 'https:'].includes(target.protocol)) {
          this.#trackNavigationHost(target.hostname, trackedHosts);
        }
        const safeSubresource = ['chrome-extension:', 'blob:', 'data:'].includes(target.protocol) && !isNavigation;
        if (this.#cfg.publicOnly && !safeSubresource) {
          if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password ||
              (target.port && !['80', '443'].includes(target.port))) return route.abort();
        }
        if (!isNavigation && hosts.size && target.hostname && blocksHostname(hosts, target.hostname)) {
          return route.abort('blockedbyclient');
        }
        if (BLOCKED_TYPES.has(route.request().resourceType())) return route.abort();
        return route.continue();
      });

      if (directPdf) {
        return await this.#renderPdf(context, url, hint);
      }

      const page = await context.newPage();
      let status: number | undefined;
      let responseHeaders: Record<string, string> = {};
      page.on('response', (response) => {
        if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) {
          status = response.status();
          responseHeaders = response.headers();
        }
      });

      const handleBlockedOrError = async (code: CaptureErrorCode, message: string, httpStatus?: number): Promise<Buffer> => {
        const canFallback = Boolean(hint) && (
          code === 'bot_wall' ||
          code === 'auth_required' ||
          (code === 'http_error' && httpStatus !== undefined && FALLBACK_HTTP_STATUSES.has(httpStatus))
        );
        if (canFallback && hint) {
          const html = await page.content().catch(() => '');
          return await this.#renderFallback(context!, url, hint, html);
        }
        throw new CaptureError(code, message, httpStatus);
      };

      const isDownloadPdf = (error: unknown) => {
        const msg = String(error);
        if (!msg.includes('Download is starting')) return false;
        const disposition = responseHeaders['content-disposition']?.toLowerCase() ?? '';
        return isPdfUrl(url) || isPdfUrl(page.url()) || isPdfContentType(responseHeaders['content-type']) || disposition.includes('.pdf');
      };

      try {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: this.#cfg.timeoutMs });
      } catch (error) {
        if (isDownloadPdf(error)) {
          const targetUrl = page.url() && page.url() !== 'about:blank' ? page.url() : url;
          return await this.#renderPdf(context, targetUrl, hint);
        }
        const responseBlocker = detectResponseBlocker(status, responseHeaders, page.url() || url);
        if (responseBlocker && this.#cfg.rejectBotWalls) {
          return await handleBlockedOrError(responseBlocker, responseBlocker.replaceAll('_', ' '), status);
        }
        if (status && status >= 400) {
          return await handleBlockedOrError('http_error', `HTTP ${status}`, status);
        }
        if (!(error instanceof errors.TimeoutError)) throw new CaptureError('navigation_failed', String(error));
        // A stalled resource may delay DOMContentLoaded after useful HTML arrived.
        let state: DocumentState | undefined;
        if (status) {
          try { state = await documentState(page); } catch { state = undefined; }
        }
        if (!state || classifyDocument(state)) throw new CaptureError('timeout', 'Navigation timed out without a meaningful document');
      }

      const finalUrl = page.url() || url;
      if (isPdfContentType(responseHeaders['content-type']) || isPdfUrl(finalUrl)) {
        return await this.#renderPdf(context, finalUrl, hint);
      }

      const initialBlocker = detectResponseBlocker(status, responseHeaders, finalUrl);
      if (initialBlocker && this.#cfg.rejectBotWalls) {
        return await handleBlockedOrError(initialBlocker, initialBlocker.replaceAll('_', ' '), status);
      }
      if (status && status >= 400) {
        return await handleBlockedOrError('http_error', `HTTP ${status}`, status);
      }

      await setCaptureZoom(context, page);
      await prepareCapture(page, this.#cfg.settleMs);

      const settledUrl = page.url() || url;
      if (isPdfContentType(responseHeaders['content-type']) || isPdfUrl(settledUrl)) {
        return await this.#renderPdf(context, settledUrl, hint);
      }
      const settledBlocker = detectResponseBlocker(status, responseHeaders, settledUrl);
      if (settledBlocker && this.#cfg.rejectBotWalls) {
        return await handleBlockedOrError(settledBlocker, settledBlocker.replaceAll('_', ' '), status);
      }
      if (status && status >= 400) {
        return await handleBlockedOrError('http_error', `HTTP ${status}`, status);
      }
      const reason = classifyDocument(await documentState(page));
      if (reason && (reason === 'empty_document' || this.#cfg.rejectBotWalls)) {
        return await handleBlockedOrError(reason, reason.replaceAll('_', ' '));
      }

      return await this.#capturePage(context, page);
    } catch (error) {
      if (timedOut) throw new CaptureError('timeout', 'Capture deadline exceeded');
      throw error;
    } finally {
      this.#releaseNavigationHosts(trackedHosts);
      clearTimeout(deadline);
      await context?.close().catch(() => undefined);
      if (context) this.#contexts.delete(context);
      if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 120 }).catch(() => undefined);
      this.#active--;
      this.#waiting.shift()?.();
    }
  }
}
