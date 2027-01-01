import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { CaptureError, DEFAULT_RENDER, Renderer, classifyDocument, prepareCapture, renderPdfPageOneWebp } from './render.ts';

test('classifier keeps articles about CAPTCHA and ordinary sign-in navigation', () => {
  const state = { title: 'CAPTCHA research', heading: 'CAPTCHA is broken', text: 'An article about CAPTCHA and cookies. '.repeat(10),
    challenge: true, password: false, visual: false };
  assert.equal(classifyDocument(state), undefined);
  assert.equal(classifyDocument({ ...state, title: 'Just a moment in computing history', heading: '', challenge: false }), undefined);
  assert.equal(classifyDocument({ ...state, title: 'GitHub repository', text: 'Sign in\nRepository documentation. '.repeat(10) }), undefined);
  assert.equal(classifyDocument({ ...state, title: 'Just a moment...', text: 'Checking your browser' }), 'bot_wall');
  assert.equal(classifyDocument({ ...state, title: 'Sign in', heading: 'Sign in', password: true }), 'auth_required');
});

test('PDF pages of any size give a small image', async () => {
  const webpSize = (webp: Buffer) => [webp.readUInt16LE(26) & 0x3fff, webp.readUInt16LE(28) & 0x3fff];
  for (const [box, size] of [['612 792', [1280, 1657]], ['14400 14400', [1280, 1280]], ['10 14400', [1280, 2000]]] as const) {
    const pdf = `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n` +
      `3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${box}]>>endobj\ntrailer<</Root 1 0 R>>\n`;
    const webp = await renderPdfPageOneWebp(Buffer.from(pdf), 80, AbortSignal.timeout(60_000));
    assert.deepEqual(webpSize(webp), size, box);
  }
});

test('real local captures preserve articles, settle fonts and images, reject walls and bound navigation', async (t) => {
  const font = await readFile('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf').catch(() => undefined);
  const article = '<article id="cookie-research" class="consent-analysis"><h1>CAPTCHA research</h1><p>' +
    'Public article about cookies, consent and CAPTCHA. '.repeat(20) + '</p></article>';
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="160"><rect width="320" height="160" fill="blue"/></svg>';
  const sockets = new Set<import('node:net').Socket>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let pdfRequests = 0;
  let cardRequests = 0;
  const server = createServer((req, res) => {
    const path = req.url!;
    if (path === '/missing.pdf') {
      pdfRequests++;
      res.writeHead(404).end();
      return;
    }
    if (path === '/card') cardRequests++;
    if (path === '/image.svg' || path === '/font.ttf') {
      res.setHeader('Content-Type', path.endsWith('.svg') ? 'image/svg+xml' : 'font/ttf');
      const timer = setTimeout(() => { timers.delete(timer); res.end(path.endsWith('.svg') ? svg : font); }, 400);
      timers.add(timer);
      return;
    }
    if (path === '/hang.js') return;
    if (path.startsWith('/status/')) res.statusCode = Number(path.split('/').pop());
    res.setHeader('Content-Type', 'text/html');
    const body = path === '/blank' || path === '/timeout-blank' ? '' : path === '/challenge' ?
      '<h1>Verify you are human</h1><form id="challenge-form"><input name="cf-turnstile-response"></form>' :
      path === '/login' ? '<h1>Sign in</h1><form><input type="password"></form>' :
      path === '/paywall' ? '<h1>Subscription required</h1><p>Subscribe to read this article.</p>' : article;
    const title = path === '/challenge' ? 'Security check' : path === '/login' ? 'Sign in' : 'Public fixture';
    res.end(`<!doctype html><title>${title}</title><style>
      @font-face {font-family: Fixture;src:url('/font.ttf')} article {font-family: ${font ? 'Fixture' : 'sans-serif'};}
      #onetrust-banner-sdk, [role=dialog] {position:fixed;bottom:0;background:red;width:100%;height:100px}
      </style>${body}${path === '/ready' ? `
      <div id="onetrust-banner-sdk">Cookie settings</div><div role="dialog" aria-label="Cookie preferences">Consent</div>
      <img id="hero" loading="lazy" src="/image.svg" width="320" height="160">
      <div style="height:10000px"></div><img id="distant" loading="lazy" src="/image.svg?distant" width="320" height="160">` : ''}
      ${path.startsWith('/timeout') ? '<script src="/hang.js"></script>' : ''}`);
  });
  server.on('connection', (socket) => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
  const executablePath = process.env.BETTERHACKER_CHROMIUM_PATH;
  const renderer = new Renderer({ ...DEFAULT_RENDER, channel: undefined, executablePath,
    timeoutMs: 700, settleMs: 30, captureTimeoutMs: 5_000, rejectBotWalls: true, publicOnly: false });
  const browser = await chromium.launch({ executablePath });
  try {
    await t.test('narrow overlay cleanup and real font/image readiness', async () => {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await page.route('**/*', (route) => route.request().url().startsWith(origin) ? route.continue() : route.abort());
      await page.goto(`${origin}/ready`, { waitUntil: 'domcontentloaded' });
      await prepareCapture(page, 30);
      const result = await page.evaluate(() => {
        const win = globalThis as any;
        const doc = win.document;
        return { article: doc.getElementById('cookie-research').innerText,
          banner: win.getComputedStyle(doc.getElementById('onetrust-banner-sdk')).display,
          dialog: win.getComputedStyle(doc.querySelector('[role=dialog]')).display,
          loaded: doc.getElementById('hero').complete && doc.getElementById('hero').naturalWidth > 0,
          distant: doc.getElementById('distant').loading, fonts: doc.fonts.status, scroll: win.scrollY,
          textSize: win.getComputedStyle(doc.querySelector('article p')).fontSize,
          headingSize: win.getComputedStyle(doc.querySelector('h1')).fontSize,
          imageWidth: win.getComputedStyle(doc.getElementById('hero')).width,
          imageHeight: win.getComputedStyle(doc.getElementById('hero')).height };
      });
      assert.match(result.article, /Public article about cookies/);
      assert.equal(result.banner, 'none');
      assert.equal(result.dialog, 'none');
      assert.equal(result.loaded, true);
      assert.equal(result.fonts, 'loaded');
      assert.equal(result.distant, 'lazy');
      assert.equal(result.scroll, 0);
      assert.equal(result.textSize, '16px');
      assert.equal(result.headingSize, '32px');
      assert.equal(result.imageWidth, '320px');
      assert.equal(result.imageHeight, '160px');
      await page.close();
    });
    await t.test('native WebP has the unchanged viewport contract', async () => {
      const image = await renderer.render(`${origin}/ready`);
      assert.equal(image.toString('ascii', 0, 4), 'RIFF');
      assert.equal(image.toString('ascii', 8, 12), 'WEBP');
      assert.equal(image.toString('ascii', 12, 16), 'VP8X');
      assert.equal(image.readUIntLE(24, 3) + 1, 1280);
      assert.equal(image.readUIntLE(27, 3) + 1, 720);
    });
    await t.test('a failed PDF downloads once and a metadata card never navigates to the target', async () => {
      const pdf = await renderer.render(`${origin}/missing.pdf`);
      assert.equal(pdf.toString('ascii', 8, 12), 'WEBP');
      assert.equal(pdfRequests, 1);
      const url = `${origin}/card`;
      const card = await renderer.render(url, { url, title: 'Example story' }, true);
      assert.equal(card.toString('ascii', 8, 12), 'WEBP');
      assert.equal(cardRequests, 0);
    });
    await t.test('error responses never become successful captures', async () => {
      for (const status of [401, 403, 404, 429, 500, 503]) {
        await assert.rejects(renderer.render(`${origin}/status/${status}`), (error: unknown) =>
          error instanceof CaptureError && error.code === 'http_error' && error.status === status);
      }
    });
    await t.test('CAPTCHA, login, paywall and empty documents fail with reason codes', async () => {
      for (const [path, code] of [['challenge', 'bot_wall'], ['login', 'auth_required'], ['paywall', 'auth_required'], ['blank', 'empty_document']]) {
        await assert.rejects(renderer.render(`${origin}/${path}`), (error: unknown) => error instanceof CaptureError && error.code === code);
      }
    });
    await t.test('a navigation timeout can keep a meaningful document', async () => {
      assert.ok((await renderer.render(`${origin}/timeout-article`)).length > 0);
      await assert.rejects(renderer.render(`${origin}/timeout-blank`), (error: unknown) =>
        error instanceof CaptureError && error.code === 'timeout');
    });
  } finally {
    await renderer.close();
    await browser.close();
    for (const timer of timers) clearTimeout(timer);
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
