import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { request } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const child = spawn(process.execPath, [new URL('./server.mjs', import.meta.url).pathname], {
  env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'],
});
const exited = once(child, 'exit');
const timeout = setTimeout(() => child.kill('SIGKILL'), 20_000);
let errors = '';
child.stderr.on('data', chunk => { errors += chunk; });

try {
  const base = await new Promise((resolve, reject) => {
    child.stdout.on('data', chunk => {
      const match = /http:\/\/127\.0\.0\.1:(\d+)/.exec(String(chunk));
      if (match) resolve(`http://127.0.0.1:${match[1]}`);
    });
    child.once('error', reject);
    child.once('exit', () => reject(new Error(`Server exited before ready: ${errors}`)));
  });
  const get = (url, method = 'GET', headers = {}) => new Promise((resolve, reject) => {
    const req = request(base, { method, path: url, headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ code: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
  const home = await get('/');
  assert.equal(home.code, 200);
  assert.equal(home.headers['cache-control'], 'no-cache');
  assert.ok(home.headers.etag);
  const home304 = await get('/', 'GET', { 'If-None-Match': home.headers.etag });
  assert.equal(home304.code, 304);
  assert.equal(home304.body.length, 0);
  assert.equal(home304.headers.etag, home.headers.etag);
  assert.equal(home304.headers['cache-control'], 'no-cache');
  assert.equal(home.headers['x-content-type-options'], 'nosniff');
  assert.equal(home.headers['x-frame-options'], 'DENY');
  assert.equal(home.headers['referrer-policy'], 'no-referrer');
  assert.ok(home.headers['permissions-policy']);
  const csp = home.headers['content-security-policy'];
  assert.ok(csp.includes("form-action 'self'"));
  assert.ok(csp.includes("img-src 'self' data:"));
  assert.ok(csp.includes('https://hacker-news.firebaseio.com'));
  assert.ok(csp.includes('https://hn.algolia.com'));
  assert.ok(!csp.split(';').find(value => value.trim().startsWith('script-src')).includes('unsafe-inline'));
  for (const match of home.body.toString().matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (!/\bsrc\s*=/i.test(match[1])) {
      assert.ok(csp.includes(createHash('sha256').update(match[2]).digest('base64')));
    }
  }
  const head = await get('/', 'HEAD');
  assert.equal(head.body.length, 0);
  assert.equal(Number(head.headers['content-length']), home.body.length);
  assert.equal((await get('/index.html')).code, 200);
  assert.equal((await get('/404')).code, 200);
  const stories = await get('/stories.json');
  assert.equal(stories.code, 200);
  assert.equal(stories.headers['cache-control'], 'no-store');
  const items = JSON.parse(stories.body);
  const dataRoot = process.env.BETTERHACKER_DATA || path.resolve(import.meta.dirname, '..', 'data');
  const snapshot = JSON.parse(await readFile(`${dataRoot}/current.json`, 'utf8'));
  assert.equal(items.length, Math.min(500, snapshot.feeds.top.length));
  assert.deepEqual(Object.keys(items[0]).sort(), ['id', 'title', 'points', 'user', 'time', 'time_ago', 'comments_count', 'type', 'url', 'domain', 'shot'].sort());
  assert.equal(items[0].id, snapshot.feeds.top[0].id);
  assert.equal(items[0].points, snapshot.feeds.top[0].score);
  const topFeed = await get('/feeds/top.json');
  assert.equal(topFeed.code, 200);
  assert.equal(topFeed.headers['cache-control'], 'no-store');
  const topFeedItems = JSON.parse(topFeed.body);
  assert.equal(topFeedItems.length, items.length);
  assert.equal(topFeedItems[0].id, items[0].id);
  assert.equal((await get('/feeds/invalid.json')).code, 404);
  for (const item of items) {
    assert.ok(item.shot === null || /^screenshots\/[0-9]+\.webp\?v=/.test(item.shot));
  }
  const captured = items.find(item => item.shot);
  if (captured) {
    const preview = await get(`/previews/${captured.shot}`);
    assert.equal(preview.code, 200);
    assert.equal(preview.headers['content-type'], 'image/webp');
    assert.equal(preview.headers['cache-control'], 'public, max-age=86400');
    assert.ok(preview.headers.etag);
    const preview304 = await get(`/previews/${captured.shot}`, 'GET', { 'If-None-Match': preview.headers.etag });
    assert.equal(preview304.code, 304);
    assert.equal(preview304.body.length, 0);
    assert.equal(preview304.headers.etag, preview.headers.etag);
    assert.equal(preview304.headers['cache-control'], 'public, max-age=86400');
    const unversioned = await get(`/previews/${captured.shot.split('?')[0]}`);
    assert.equal(unversioned.code, 200);
    assert.equal(unversioned.headers['cache-control'], 'no-cache');
  }
  assert.equal((await get(`/previews/${items[0].id}.webp`)).code, 404);
  for (const route of ['/healthz', '/api/status']) {
    const response = await get(route);
    const status = JSON.parse(response.body);
    assert.equal(response.code, status.ok ? 200 : 503);
    assert.equal(status.feeds.top.count, snapshot.feeds.top.length);
    assert.ok(status.generated_at && status.feeds.top.generated_at && status.thumbnail_stats);
    assert.ok(status.preview_coverage && typeof status.preview_coverage === 'object');
    assert.equal(status.preview_coverage.total_top, Math.min(100, snapshot.feeds.top.length));
    assert.equal(
      status.preview_coverage.captured + status.preview_coverage.pending + status.preview_coverage.failed,
      status.preview_coverage.total_top
    );
    assert.equal(typeof status.preview_coverage.top_30_captured, 'number');
    assert.ok(status.missing_previews.every(item => !('error' in item)));
    assert.ok(status.top_failed_domains.every(item => !('last_error' in item) && !('sample_urls' in item)));
    assert.ok(status.preview_coverage.by_error_code && typeof status.preview_coverage.by_error_code === 'object');
    assert.ok(status.feeds_coverage && typeof status.feeds_coverage === 'object');
    assert.equal(status.feeds_coverage.top.total, snapshot.feeds.top.length);
    assert.equal(typeof status.feeds_coverage.top.captured, 'number');
    assert.equal(typeof status.feeds_coverage.top.top_30_captured, 'number');
    assert.ok(Array.isArray(status.missing_previews));
    assert.equal(response.headers['cache-control'], 'no-store');
  }
  const asset = [...home.body.toString().matchAll(/src="([^"?]+\.js)(?:\?[^"]*)?"/g)][0]?.[1];
  assert.ok(asset);
  const js = await get(asset);
  assert.equal(js.code, 200);
  assert.match(js.headers['content-type'], /javascript/);
  assert.match(js.headers['cache-control'], /immutable/);
  for (const route of ['/%2e%2e/README.md', '/%2f..%2fREADME.md', '/foo%5cbar', '/%00', '/%zz']) {
    assert.equal((await get(route)).code, 400, route);
  }
  for (const route of ['/previews/no.webp', '/previews/12.svg', '/api/proxy', '/missing-file.js']) {
    assert.equal((await get(route)).code, 404, route);
  }
  const post = await get('/stories.json', 'POST');
  assert.equal(post.code, 405);
  assert.equal(post.headers.allow, 'GET, HEAD');
  console.log(`Smoke passed: static export, CSP hashes, ${items.length} stories, previews, health, HEAD, traversal, methods, hashed JS`);
} finally {
  child.kill('SIGTERM');
  await exited;
  clearTimeout(timeout);
}
