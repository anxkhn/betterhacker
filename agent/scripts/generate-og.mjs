// Renders frontend/public/og.png using the same headless Chrome the screenshot
// pipeline uses. Lives here because this is where Playwright is installed.
// Re-run after changing the site title or palette:
//   cd agent && node scripts/generate-og.mjs
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'frontend', 'public');

const html = `<!doctype html><html><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;700&display=swap" rel="stylesheet">
<style>
  *{margin:0;padding:0;box-sizing:border-box}
  body{width:1200px;height:630px;background:#050505;color:#ededed;
       font-family:'JetBrains Mono',monospace;padding:80px;
       display:flex;flex-direction:column;justify-content:center}
  .row{display:flex;align-items:center;gap:24px}
  .bar{width:18px;height:76px;background:#ff6600}
  h1{font-size:88px;letter-spacing:-2px}
  p{font-size:34px;color:#7a7a7a;margin-top:36px;max-width:940px;line-height:1.35}
  .tag{font-size:26px;color:#ff6600;margin-top:52px}
</style></head><body>
  <div class="row"><div class="bar"></div><h1>BetterHacker</h1></div>
  <p>Infinite-scroll Hacker News reader with instant page previews and 500 stories preloaded for fast doomscrolling.</p>
  <div class="tag">Infinite scroll for HN doomscrolling, with instant previews</div>
</body></html>`;

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.setContent(html, { waitUntil: 'networkidle' });
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'og.png'), await page.screenshot({ type: 'png' }));
await browser.close();
console.log('wrote frontend/public/og.png');
