import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { EXTENSION_PATH, ZOOM_EXTENSION_PATH, blocksHostname, configureBlocker, loadHosts, parseHosts, setCaptureZoom } from './blocker.ts';

test('1Hosts matches domain boundaries and descendants, with no silently dropped syntax', () => {
  const hosts = parseHosts('! fixture\n||ads.example.com^\n');
  assert.equal(blocksHostname(hosts, 'Sub.Ads.Example.Com.'), true);
  assert.equal(blocksHostname(hosts, 'notads.example.com'), false);
  assert.equal(blocksHostname(hosts, 'ads.example.com.safe.test'), false);
  assert.throws(() => parseHosts('||example.com^$script'), /Unsupported/);
  assert.throws(() => parseHosts('! empty'), /Empty/);
});

test('full installed 1Hosts list blocks common ad hosts', async () => {
  const hosts = await loadHosts();
  assert.ok(hosts.size > 700_000);
  assert.equal(blocksHostname(hosts, 'ad.doubleclick.net'), true);
  assert.equal(blocksHostname(hosts, 'example.com'), false);
});

test('official extension filters a real page before cleanup and applies native 110% zoom in isolated profiles', async () => {
  const server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(`<!doctype html><title>Public fixture</title><style>p {font-size:16px} #onetrust-banner-sdk {position:fixed;bottom:0;height:100px;background:red}</style>
      <article><h1>Ordinary public article</h1><p>${'Research about cookies and consent remains readable. '.repeat(20)}</p></article>
      <div id="onetrust-banner-sdk">Cookie consent</div><img width="320" height="160" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='320' height='160'%3E%3Crect width='320' height='160' fill='blue'/%3E%3C/svg%3E">
      <img src="https://ad.doubleclick.net/fixture-banner.gif" onload="window.adResult='loaded'" onerror="window.adResult='blocked'">`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}/`;
  const evidence: Record<string, unknown> = {};
  try {
    for (let capture = 0; capture < 2; capture++) {
      const profile = await mkdtemp(join(tmpdir(), 'betterhacker-blocker-test-'));
      const context = await chromium.launchPersistentContext(profile, {
        channel: 'chromium', executablePath: process.env.BETTERHACKER_CHROMIUM_PATH,
        viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, serviceWorkers: 'block',
        args: [`--disable-extensions-except=${EXTENSION_PATH},${ZOOM_EXTENSION_PATH}`, `--load-extension=${EXTENSION_PATH},${ZOOM_EXTENSION_PATH}`],
      });
      try {
        const state = await configureBlocker(context);
        assert.equal(state.version, '2026.1103.1743');
        assert.equal(state.mode, 3);
        assert.equal(state.enabled.filter((id: string) => id.startsWith('annoyances-')).length, 7);
        const page = await context.newPage();
        const failures: string[] = [];
        page.on('requestfailed', (req) => failures.push(`${req.url()} ${req.failure()?.errorText}`));
        await page.goto(url);
        await setCaptureZoom(context, page);
        await page.waitForTimeout(2_000);
        const metrics = await page.evaluate(() => {
          const win = globalThis as any;
          return { dpr: win.devicePixelRatio, width: win.innerWidth, height: win.innerHeight,
            font: win.getComputedStyle(win.document.querySelector('p')).fontSize,
            inline: win.document.querySelector('p').style.cssText,
            article: win.document.querySelector('article').innerText,
            cookie: win.document.cookie, adResult: win.adResult,
            banner: win.getComputedStyle(win.document.getElementById('onetrust-banner-sdk')).display };
        });
        assert.equal(metrics.adResult, 'blocked');
        assert.equal(metrics.banner, 'none');
        assert.ok(Math.abs(metrics.dpr - 1.1) < 0.01);
        assert.ok(Math.abs(metrics.width - 1164) <= 1);
        assert.ok(Math.abs(metrics.height - 655) <= 1);
        assert.equal(metrics.font, '16px');
        assert.equal(metrics.inline, '');
        assert.match(metrics.article, /Research about cookies/);
        assert.equal(metrics.cookie, '');
        assert.ok(failures.some((failure) => failure.includes('ERR_BLOCKED_BY_CLIENT')));
        await context.addCookies([{ name: 'capture', value: 'private', url }]);
        const cdp = await context.newCDPSession(page);
        const { data } = await cdp.send('Page.captureScreenshot', { format: 'webp', captureBeyondViewport: false });
        const image = Buffer.from(data, 'base64');
        assert.equal(image.readUIntLE(24, 3) + 1, 1280);
        assert.equal(image.readUIntLE(27, 3) + 1, 720);
        if (capture === 0) {
          await writeFile(new URL('../.runtime/verified-capture.webp', import.meta.url), image);
          Object.assign(evidence, { extension: state.id, version: state.version, mode: state.mode,
            rulesets: state.rulesets, registeredScripts: state.scripts.length,
            hosts: (await loadHosts()).size, metrics, failures, screenshot: { width: 1280, height: 720 } });
        }
      } finally {
        await context.close();
        await rm(profile, { recursive: true, force: true });
      }
    }
    await writeFile(new URL('../.runtime/blocker-evidence.json', import.meta.url), JSON.stringify({ ...evidence, isolatedProfiles: true }, null, 2));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
