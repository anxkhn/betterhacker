import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const staticRoot = path.join(repo, 'frontend/out');
const dataRoot = path.resolve(process.env.BETTERHACKER_DATA || path.join(repo, 'data'));
const port = Number(process.env.PORT || 8792);
const maxAge = 15 * 60;
const validFeeds = new Set(['top', 'new', 'best', 'ask', 'show', 'jobs']);
const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.ico': 'image/x-icon', '.woff': 'font/woff',
  '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
};

function fail(code) {
  return Object.assign(new Error(code), { code });
}

async function safeOpen(root, relative) {
  const target = path.resolve(root, relative);
  if (!target.startsWith(`${root}${path.sep}`)) throw fail('ENOENT');
  let current = root;
  for (const part of path.relative(root, target).split(path.sep)) {
    current = path.join(current, part);
    if ((await lstat(current)).isSymbolicLink()) throw fail('ENOENT');
  }
  if (await realpath(target) !== target) throw fail('ENOENT');
  const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    // Verify the opened descriptor too, so a directory swap cannot escape the root.
    if (process.platform === 'linux' && await realpath(`/proc/self/fd/${file.fd}`) !== target) throw fail('ENOENT');
    const stat = await file.stat();
    if (!stat.isFile()) throw fail('ENOENT');
    return { file, stat };
  } catch (error) {
    await file.close();
    throw error;
  }
}

async function readBounded(root, relative, limit) {
  const { file, stat } = await safeOpen(root, relative);
  try {
    if (stat.size > limit) throw fail('EFBIG');
    const chunks = [];
    let bytes = 0;
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      bytes += chunk.length;
      if (bytes > limit) throw fail('EFBIG');
      chunks.push(chunk);
    }
    return { text: Buffer.concat(chunks).toString('utf8'), stat };
  } finally {
    await file.close();
  }
}

async function inlineHashes(directory = '') {
  const hashes = new Set();
  for (const entry of await readdir(path.join(staticRoot, directory), { withFileTypes: true })) {
    const relative = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      for (const hash of await inlineHashes(relative)) hashes.add(hash);
    } else if (entry.isFile() && entry.name.endsWith('.html')) {
      const { text } = await readBounded(staticRoot, relative, 8 * 1024 * 1024);
      for (const match of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
        if (!/\bsrc\s*=/i.test(match[1])) {
          hashes.add(`'sha256-${createHash('sha256').update(match[2]).digest('base64')}'`);
        }
      }
    }
    if (hashes.size > 512) throw new Error('Too many inline scripts for the CSP header');
  }
  return hashes;
}

if (await realpath(staticRoot) !== staticRoot || await realpath(dataRoot) !== dataRoot) {
  throw new Error('Static and data roots must not contain symlinks');
}
const csp = [
  "default-src 'none'",
  `script-src 'self' 'wasm-unsafe-eval' https://*.clarity.ms https://www.clarity.ms https://scripts.clarity.ms https://c.bing.com ${[...await inlineHashes()].join(' ')}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https://*.clarity.ms https://www.clarity.ms https://c.bing.com https://*.bing.com",
  "font-src 'self'",
  "connect-src 'self' https://hacker-news.firebaseio.com https://hn.algolia.com https://betterhacker-screenshot-worker.anaskhaaan-28.workers.dev https://*.clarity.ms https://www.clarity.ms https://c.bing.com https://*.bing.com",
  "manifest-src 'self'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ');

function send(req, res, status, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) });
  res.end(req.method === 'HEAD' ? undefined : body);
}

async function snapshot() {
  const { text, stat } = await readBounded(dataRoot, 'current.json', 4 * 1024 * 1024);
  const data = JSON.parse(text);
  if (!Array.isArray(data.feeds?.top)) throw fail('EBADSNAPSHOT');
  return { data, stat };
}

function age(stamp) {
  const value = Date.parse(stamp);
  return Number.isFinite(value) ? Math.max(0, Math.floor((Date.now() - value) / 1000)) : null;
}

function storyUrl(item) {
  let url = `https://news.ycombinator.com/item?id=${item.id}`;
  try {
    const parsed = new URL(item.url);
    if (['http:', 'https:'].includes(parsed.protocol)) url = parsed.href;
  } catch {}
  return url;
}

function status({ data, stat }, captures = {}, failedDomains = {}) {
  const snapshotAge = age(data.generated_at);
  const feeds = Object.fromEntries(Object.entries(data.feeds).map(([name, items]) => {
    const generated = data.feed_generated_at?.[name] || null;
    return [name, { generated_at: generated, age_seconds: age(generated), count: Array.isArray(items) ? items.length : 0 }];
  }));
  const topAge = feeds.top.age_seconds;
  const fresh = snapshotAge !== null && snapshotAge <= maxAge && topAge !== null && topAge <= maxAge;
  const topStories = data.feeds.top
    .filter(item => Number.isSafeInteger(item?.id) && item.id > 0)
    .map((item, index) => ({ item, rank: Number.isFinite(item.rank) ? item.rank : index + 1 }))
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 100);
  let captured = 0;
  let top30Captured = 0;
  let pending = 0;
  let failed = 0;
  const byErrorCode = {};
  const missingPreviews = [];
  for (let index = 0; index < topStories.length; index++) {
    const { item, rank } = topStories[index];
    const rawEntry = captures[String(item.id)];
    const entry = rawEntry && item.url && rawEntry.url === item.url ? rawEntry : null;
    if (entry?.captured_at) {
      captured++;
      if (index < 30) top30Captured++;
      continue;
    }
    const itemStatus = entry?.status === 'failed' ? 'failed' : 'pending';
    if (itemStatus === 'failed') {
      failed++;
      const code = entry.code || 'unknown';
      byErrorCode[code] = (byErrorCode[code] || 0) + 1;
    } else {
      pending++;
    }
    if (missingPreviews.length < 30) {
      const url = storyUrl(item);
      missingPreviews.push({
        rank,
        id: item.id,
        domain: new URL(url).hostname.replace(/^www\./, ''),
        url,
        status: itemStatus,
        code: entry?.code ?? null,
        error: entry?.error ?? null,
        failures: entry?.failures ?? 0,
        retry_at: entry?.retry_at ?? null,
      });
    }
  }
  const feedsCoverage = Object.fromEntries(Object.entries(data.feeds).map(([name, items]) => {
    const valid = Array.isArray(items)
      ? items
          .filter(item => Number.isSafeInteger(item?.id) && item.id > 0)
          .map((item, index) => ({ item, rank: Number.isFinite(item.rank) ? item.rank : index + 1 }))
          .sort((a, b) => a.rank - b.rank)
      : [];
    let feedCaptured = 0;
    let feedTop30Captured = 0;
    for (let index = 0; index < valid.length; index++) {
      const { item } = valid[index];
      const rawEntry = captures[String(item.id)];
      if (rawEntry && item.url && rawEntry.url === item.url && rawEntry.captured_at) {
        feedCaptured++;
        if (index < 30) feedTop30Captured++;
      }
    }
    return [name, { total: valid.length, captured: feedCaptured, top_30_captured: feedTop30Captured }];
  }));
  const topFailedDomains = Object.values(failedDomains)
    .filter(item => item && typeof item.domain === 'string' && typeof item.total_failures === 'number')
    .sort((a, b) => b.total_failures - a.total_failures)
    .slice(0, 15);
  return {
    ok: fresh && feeds.top.count > 0, fresh, generated_at: data.generated_at || null,
    age_seconds: snapshotAge, max_age_seconds: maxAge, snapshot_mtime: stat.mtime.toISOString(),
    feeds, thumbnail_stats: data.thumbnail_stats || {},
    screenshots: {
      ready: data.feeds.top.filter(item => captures[String(item.id)]?.captured_at && captures[String(item.id)]?.url === item.url).length,
      total: data.feeds.top.length,
    },
    preview_coverage: {
      total_top: topStories.length,
      captured,
      top_30_captured: top30Captured,
      pending,
      failed,
      by_error_code: byErrorCode,
    },
    feeds_coverage: feedsCoverage,
    missing_previews: missingPreviews,
    top_failed_domains: topFailedDomains,
  };
}

function story(item, captures) {
  const seconds = Math.max(0, Math.floor(Date.now() / 1000 - item.time));
  const [amount, unit] = seconds < 3600 ? [Math.floor(seconds / 60), 'minute']
    : seconds < 86400 ? [Math.floor(seconds / 3600), 'hour'] : [Math.floor(seconds / 86400), 'day'];
  const url = storyUrl(item);
  return {
    id: item.id, title: item.title, points: item.score || 0, user: item.by || '',
    time: item.time, time_ago: `${amount} ${unit}${amount === 1 ? '' : 's'} ago`,
    comments_count: item.descendants || 0, type: item.type === 'job' ? 'job' : 'story', url,
    domain: new URL(url).hostname.replace(/^www\./, ''),
    shot: captures[String(item.id)]?.captured_at && captures[String(item.id)]?.url === item.url
      ? `screenshots/${item.id}.webp?v=${encodeURIComponent(captures[String(item.id)].captured_at)}` : null,
  };
}

function etagMatches(header, etag) {
  if (!header) return false;
  const trimmed = header.trim();
  if (trimmed === '*') return true;
  const target = etag.replace(/^W\//, '');
  return trimmed.split(',').some(tag => tag.trim().replace(/^W\//, '') === target);
}

async function serveFile(req, res, root, relative, cache) {
  const { file, stat } = await safeOpen(root, relative);
  const etag = `W/"${stat.size}-${Math.trunc(stat.mtimeMs)}"`;
  if (etagMatches(req.headers['if-none-match'], etag)) {
    await file.close();
    res.writeHead(304, { ETag: etag, 'Cache-Control': cache });
    res.end();
    return;
  }
  res.writeHead(200, {
    'Content-Type': mime[path.extname(relative)] || 'application/octet-stream',
    'Content-Length': stat.size, 'Cache-Control': cache, ETag: etag,
  });
  if (req.method === 'HEAD') {
    await file.close();
    res.end();
  } else {
    await pipeline(file.createReadStream(), res);
  }
}

const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Content-Security-Policy', csp);
  res.setHeader('Cache-Control', 'no-store');
  if (!['GET', 'HEAD'].includes(req.method)) {
    res.setHeader('Allow', 'GET, HEAD');
    return send(req, res, 405, 'Method not allowed\n');
  }
  try {
    const rawUrl = req.url ?? '/';
    const queryIndex = rawUrl.indexOf('?');
    const rawPath = queryIndex === -1 ? rawUrl : rawUrl.slice(0, queryIndex);
    const query = queryIndex === -1 ? '' : rawUrl.slice(queryIndex + 1);
    let pathname;
    try { pathname = decodeURIComponent(rawPath); }
    catch { return send(req, res, 400, 'Invalid path\n'); }
    if (!pathname.startsWith('/') || /[\x00-\x1f\x7f\\]/.test(pathname)
      || pathname.split('/').some(part => part === '..' || part === '.')) {
      return send(req, res, 400, 'Invalid path\n');
    }
    pathname = path.posix.normalize(pathname);
    if (pathname.startsWith('/feeds/')) {
      const match = /^\/feeds\/([a-z]+)\.json$/.exec(pathname);
      if (!match || !validFeeds.has(match[1])) return send(req, res, 404, 'Not found\n');
      try {
        const current = await snapshot();
        let captures = {};
        try {
          captures = JSON.parse((await readBounded(dataRoot, 'screenshot-cache.json', 4 * 1024 * 1024)).text);
        } catch (error) {
          if (error?.code !== 'ENOENT') {
            console.warn(`Failed to load screenshot-cache.json: ${error?.code || error?.name || 'Error'}: ${error?.message || error}`);
          }
        }
        const feedItems = Array.isArray(current.data.feeds?.[match[1]]) ? current.data.feeds[match[1]] : [];
        const body = feedItems
          .slice(0, 500)
          .filter(item => Number.isSafeInteger(item?.id) && item.id > 0)
          .map(item => story(item, captures));
        return send(req, res, 200, JSON.stringify(body), mime['.json']);
      } catch {
        return send(req, res, 503, JSON.stringify({ ok: false, fresh: false, error: 'Snapshot unavailable' }), mime['.json']);
      }
    }
    if (['/stories.json', '/healthz', '/api/status'].includes(pathname)) {
      try {
        const current = await snapshot();
        let captures = {};
        try {
          captures = JSON.parse((await readBounded(dataRoot, 'screenshot-cache.json', 4 * 1024 * 1024)).text);
        } catch (error) {
          if (error?.code !== 'ENOENT') {
            console.warn(`Failed to load screenshot-cache.json: ${error?.code || error?.name || 'Error'}: ${error?.message || error}`);
          }
        }
        let failedDomains = {};
        if (pathname !== '/stories.json') {
          try {
            failedDomains = JSON.parse((await readBounded(dataRoot, 'failed-domains.json', 2 * 1024 * 1024)).text);
          } catch (error) {
            if (error?.code !== 'ENOENT') {
              console.warn(`Failed to load failed-domains.json: ${error?.code || error?.name || 'Error'}: ${error?.message || error}`);
            }
          }
        }
        const health = status(current, captures, failedDomains);
        const body = pathname === '/stories.json'
          ? current.data.feeds.top.slice(0, 500).filter(item => Number.isSafeInteger(item.id) && item.id > 0).map(item => story(item, captures))
          : health;
        return send(req, res, pathname === '/stories.json' || health.ok ? 200 : 503,
          JSON.stringify(body), mime['.json']);
      } catch {
        return send(req, res, 503, JSON.stringify({ ok: false, fresh: false, error: 'Snapshot unavailable' }), mime['.json']);
      }
    }
    if (pathname.startsWith('/previews/')) {
      const match = /^\/previews\/screenshots\/([0-9]+)\.webp$/.exec(pathname);
      if (!match) return send(req, res, 404, 'Not found\n');
      const cache = new URLSearchParams(query).get('v') ? 'public, max-age=86400' : 'no-cache';
      return await serveFile(req, res, dataRoot, `screenshots/${match[1]}.webp`, cache);
    }
    const relative = pathname.slice(1);
    const candidates = pathname.endsWith('/') ? [`${relative}index.html`]
      : path.extname(relative) ? [relative] : [relative, `${relative}.html`, `${relative}/index.html`];
    for (const candidate of candidates) {
      try {
        const name = path.basename(candidate);
        const hashedJs = candidate.startsWith('_next/static/')
          && (/(?:^|[-.])[a-f0-9]{8,}(?:[-.]|$)/i.test(name)
            || candidate.startsWith('_next/static/chunks/') && /^(?:turbopack-)?[a-z0-9_-]{13}\.js$/.test(name));
        const cache = path.extname(candidate) === '.js' && hashedJs
          ? 'public, max-age=31536000, immutable' : 'no-cache';
        await serveFile(req, res, staticRoot, candidate, cache);
        return;
      } catch (error) {
        if (!['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) throw error;
      }
    }
    send(req, res, 404, 'Not found\n');
  } catch (error) {
    if (res.headersSent) res.destroy();
    else send(req, res, ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code) ? 404 : 500, 'Request failed\n');
  }
});
server.maxConnections = 128;
server.requestTimeout = 15_000;
server.headersTimeout = 10_000;
server.keepAliveTimeout = 5_000;
server.listen(port, '127.0.0.1', () => console.log(`BetterHacker listening on http://127.0.0.1:${server.address().port}`));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => { server.close(); server.closeAllConnections(); });
}
