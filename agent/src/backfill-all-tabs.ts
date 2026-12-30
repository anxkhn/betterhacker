/**
 * Backfills up to 500 stories from every HN tab (top, new, best, ask, show, jobs)
 * using the local uBOL + 1Hosts Playwright renderer and uploads each capture to
 * the Worker (backed by cdn.anaskhan.me/betterhacker in R2) while also populating
 * the local Azure data directory when BETTERHACKER_DATA is set.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { extractDomain, RENDERER_VERSION, type StoryHint } from './fallback-card.ts';
import { publicTarget, startPublicProxy } from './public-proxy.ts';
import { HN_FEEDS, refreshFeedsSnapshot, type FeedName, type FeedStory } from './refresh-feeds.ts';
import { DEFAULT_RENDER, Renderer, classifyCaptureFailure } from './render.ts';

const TRACKING_PARAMS: RegExp[] = [
  /^utm_/i,
  /^fbclid$/i,
  /^gclid$/i,
  /^dclid$/i,
  /^msclkid$/i,
  /^mc_(cid|eid)$/i,
  /^igshid$/i,
  /^_hs(enc|mi)$/i,
  /^ref$/i,
  /^referrer$/i,
  /^source$/i,
  /^s$/i,
];

function isTracking(key: string): boolean {
  return TRACKING_PARAMS.some((re) => re.test(key));
}

export function normalizeUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  u.protocol = 'https:';
  u.hostname = u.hostname.toLowerCase().replace(/^www\./, '');
  u.hash = '';
  u.username = '';
  u.password = '';
  if (u.port === '80' || u.port === '443') u.port = '';

  const params = [...u.searchParams.entries()]
    .filter(([k]) => !isTracking(k))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  u.search = '';
  for (const [k, v] of params) u.searchParams.append(k, v);

  if (u.pathname.length > 1 && u.pathname.endsWith('/')) {
    u.pathname = u.pathname.slice(0, -1);
  }
  let out = u.toString();
  if (u.pathname === '/' && !u.search) out = out.replace(/\/$/, '');
  return out;
}

export function urlKeyFor(normalized: string): string {
  return createHash('sha256').update(normalized).digest('hex').slice(0, 20);
}

const WORKER_URL = (process.env.WORKER_URL ?? '').replace(/\/+$/, '');
const AGENT_TOKEN = process.env.AGENT_TOKEN ?? '';
// Chromium and the PDF tools inherit the environment.
delete process.env.AGENT_TOKEN;
const DATA_DIR = process.env.BETTERHACKER_DATA ?? join(process.cwd(), '..', 'data');
const CONCURRENCY = Math.min(8, Math.max(1, Number.parseInt(process.env.CONCURRENCY ?? '4', 10) || 4));
const LIMIT_ARG = process.argv.find((arg) => arg.startsWith('--limit='));
const MAX_URLS = LIMIT_ARG ? Math.max(1, Number.parseInt(LIMIT_ARG.slice(8), 10) || 0) : Infinity;

if (!WORKER_URL || !AGENT_TOKEN) {
  console.error('Missing WORKER_URL or AGENT_TOKEN.');
  process.exit(1);
}

const authHeaders = { Authorization: `Bearer ${AGENT_TOKEN}` };

async function atomicWrite(path: string, contents: string | Buffer): Promise<void> {
  const tmp = `${path}.${process.pid}.${Math.random().toString(16).slice(2, 8)}.tmp`;
  await writeFile(tmp, contents);
  await rename(tmp, path);
}

async function uploadShot(key: string, rawUrl: string, image: Buffer): Promise<void> {
  const endpoint =
    `${WORKER_URL}/jobs/complete?key=${encodeURIComponent(key)}` +
    `&url=${encodeURIComponent(rawUrl)}&skipRepublish=1`;
  let lastError: unknown;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'image/webp' },
        body: new Uint8Array(image),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
      }
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

async function publishAllFeeds(): Promise<void> {
  for (const feed of HN_FEEDS) {
    try {
      const res = await fetch(`${WORKER_URL}/jobs/publish-feeds`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ feed }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) {
        console.warn(`publish-feeds(${feed}) failed: HTTP ${res.status}`);
      }
    } catch (error) {
      console.warn(`publish-feeds(${feed}) error: ${error}`);
    }
  }
}

interface TargetItem {
  urlKey: string;
  normalizedUrl: string;
  rawUrl: string;
  stories: Array<{ id: number; url: string }>;
  hint: StoryHint;
}

const snapshot = await refreshFeedsSnapshot(DATA_DIR);
const feedCounts = HN_FEEDS.map((f) => `${f}=${snapshot.feeds[f]?.length ?? 0}`).join(' ');
console.log(`hydrated all 6 tabs: ${feedCounts}`);

const FEED_ORDER: readonly FeedName[] = ['top', 'best', 'new', 'show', 'jobs', 'ask'];
const sortedFeeds = FEED_ORDER.map((f) =>
  [...(snapshot.feeds[f] ?? [])].sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity)),
);
const maxLen = sortedFeeds.reduce((max, list) => Math.max(max, list.length), 0);

const byKey = new Map<string, TargetItem>();
const orderedKeys: string[] = [];

for (let rankIndex = 0; rankIndex < maxLen; rankIndex++) {
  for (const list of sortedFeeds) {
    if (rankIndex >= list.length) continue;
    const story: FeedStory = list[rankIndex];
    if (!story?.url) continue;
    const normalized = normalizeUrl(story.url);
    if (!normalized) continue;
    const key = urlKeyFor(normalized);
    const existing = byKey.get(key);
    if (existing) {
      if (!existing.stories.some((entry) => entry.id === story.id)) {
        existing.stories.push({ id: story.id, url: story.url });
      }
      continue;
    }
    // The key ignores tracking parameters, so render without them. Same rule as captureUrl in the backend.
    const submitted = new URL(story.url.trim());
    const target = new URL(normalized);
    target.hostname = submitted.hostname;
    target.pathname = submitted.pathname;
    byKey.set(key, {
      urlKey: key,
      normalizedUrl: normalized,
      rawUrl: target.href,
      stories: [{ id: story.id, url: story.url }],
      // All stories with this URL share the image, so it must not show the title or user of one of them.
      hint: { url: target.href, domain: extractDomain(target.href) },
    });
    orderedKeys.push(key);
  }
}

const targets = orderedKeys.slice(0, MAX_URLS).map((k) => byKey.get(k)!);
console.log(`unique external URLs to capture across all 6 tabs: ${targets.length} (concurrency=${CONCURRENCY})`);

const shotsDir = join(DATA_DIR, 'screenshots');
const cachePath = join(DATA_DIR, 'screenshot-cache.json');
await mkdir(shotsDir, { recursive: true });
interface CacheEntry {
  url?: string;
  captured_at?: string;
  attempted_at?: string;
  renderer_version?: number;
  failures?: number;
  code?: string;
}
let cache: Record<string, CacheEntry & Record<string, unknown>> = {};
try {
  cache = JSON.parse(await readFile(cachePath, 'utf8'));
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}

let activeRenderer: Renderer | undefined;
const proxy = await startPublicProxy({
  isAllowedHost: (hostname) => activeRenderer?.isActiveNavigationHost(hostname) ?? false,
});
const renderer = new Renderer({
  ...DEFAULT_RENDER,
  channel: process.env.BETTERHACKER_CHROMIUM_CHANNEL,
  executablePath: process.env.BETTERHACKER_CHROMIUM_PATH,
  proxy: { server: proxy.server, bypass: '<-loopback>' },
  publicOnly: true,
  captureTimeoutMs: 16_000,
  rejectBotWalls: true,
  requireBlocker: true,
  maxConcurrent: CONCURRENCY,
});
activeRenderer = renderer;

let stopping = false;
const onSignal = () => {
  stopping = true;
  void renderer.close();
};
process.once('SIGTERM', onSignal);
process.once('SIGINT', onSignal);

let cursor = 0;
let done = 0;
let okCount = 0;
let failCount = 0;
let lastPublishedBucket = 0;
let feedPublish: Promise<void> = Promise.resolve();
let cacheWrite = Promise.resolve();
const flushCache = () => {
  cacheWrite = cacheWrite
    .then(() => atomicWrite(cachePath, JSON.stringify(cache) + '\n'))
    .catch((err) => console.error(`cache write error: ${err}`));
  return cacheWrite;
};

function recordFailure(target: TargetItem, previous: (CacheEntry | undefined)[], attemptedAt: string, code: string, error: string) {
  target.stories.forEach((entry, index) => {
    const prev = previous[index]?.url === entry.url ? previous[index] : undefined;
    cache[String(entry.id)] = {
      url: entry.url,
      ...(prev?.captured_at ? { captured_at: prev.captured_at } : {}),
      ...(prev?.renderer_version ? { renderer_version: prev.renderer_version } : {}),
      attempted_at: attemptedAt,
      status: 'failed',
      failures: (prev?.failures ?? 0) + 1,
      code,
      error,
    };
  });
}

/** The last run ended during this capture, so skip it for a day. */
const endedLastRun = (entry: CacheEntry | undefined, url: string) => entry?.code === 'unfinished' && entry.url === url &&
  Date.now() - (Date.parse(entry.attempted_at ?? '') || 0) < 86_400_000;

try {
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (!stopping && cursor < targets.length) {
        const target = targets[cursor++];
        const attemptedAt = new Date().toISOString();
        const previous = target.stories.map(({ id }) => cache[String(id)]);
        if (target.stories.some(({ url }, index) => endedLastRun(previous[index], url))) {
          done++;
          continue;
        }
        recordFailure(target, previous, attemptedAt, 'unfinished', 'capture did not finish');
        await flushCache();
        try {
          publicTarget(target.rawUrl);
          const image = await renderer.render(target.rawUrl, target.hint);
          if (stopping) break;
          await uploadShot(target.urlKey, target.rawUrl, image);
          const capturedAt = new Date().toISOString();
          for (const entry of target.stories) {
            await atomicWrite(join(shotsDir, `${entry.id}.webp`), image);
            cache[String(entry.id)] = {
              url: entry.url,
              captured_at: capturedAt,
              attempted_at: attemptedAt,
              status: 'success',
              failures: 0,
              renderer_version: RENDERER_VERSION,
            };
          }
          okCount++;
          done++;
          if (done % 25 === 0 || done === targets.length) {
            console.log(`[${done}/${targets.length}] ok=${okCount} fail=${failCount} last=${target.rawUrl}`);
            await flushCache();
          }
          const publishBucket = Math.floor(okCount / 100);
          if (publishBucket > lastPublishedBucket) {
            lastPublishedBucket = publishBucket;
            feedPublish = feedPublish.then(() => publishAllFeeds());
          }
        } catch (error) {
          if (stopping) break;
          failCount++;
          done++;
          const code = classifyCaptureFailure(error);
          recordFailure(target, previous, attemptedAt, code, String(error).slice(0, 200));
          if (done % 25 === 0 || done === targets.length) {
            console.log(`[${done}/${targets.length}] ok=${okCount} fail=${failCount} last_err=${code} ${target.rawUrl}`);
            await flushCache();
          }
        }
      }
    }),
  );
  await flushCache();
  await feedPublish;
  await publishAllFeeds();
} finally {
  await renderer.close();
  await proxy.close();
  console.log(`backfill complete: total=${targets.length} ok=${okCount} fail=${failCount}`);
}
