import { appendFile, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_RENDER, RENDERER_VERSION, Renderer, classifyCaptureFailure, type CaptureErrorCode } from './render.ts';
import { extractDomain, type StoryHint } from '../../shared/fallback-card.ts';
import { publicTarget, startPublicProxy } from './public-proxy.ts';
import { refreshFeedsSnapshot, type FeedName } from './refresh-feeds.ts';

interface Story {
  id: number;
  url?: string;
  rank?: number;
  title?: string;
  score?: number;
  points?: number;
  by?: string;
  user?: string;
  descendants?: number;
  comments?: number;
  domain?: string;
}
interface Capture {
  url: string;
  captured_at?: string;
  attempted_at: string;
  status: 'success' | 'failed';
  failures: number;
  retry_at?: string;
  error?: string;
  code?: CaptureErrorCode;
  renderer_version?: number;
}

interface FailedDomainRecord {
  domain: string;
  total_failures: number;
  codes: Record<string, number>;
  first_seen: string;
  last_seen: string;
  last_error: string;
  sample_urls: string[];
}

const data = process.env.BETTERHACKER_DATA ?? join(process.cwd(), '..', 'data');
const cachePath = join(data, 'screenshot-cache.json');
const failedDomainsPath = join(data, 'failed-domains.json');
const failedLogPath = join(data, 'failed-sites.jsonl');
const shots = join(data, 'screenshots');
const snapshot = process.env.SKIP_FEED_REFRESH === '1'
  ? JSON.parse(await readFile(join(data, 'current.json'), 'utf8')) as { feeds: Record<string, Story[] | undefined> & { top: Story[] } }
  : await refreshFeedsSnapshot(data) as { feeds: Record<string, Story[] | undefined> & { top: Story[] } };
let cache: Record<string, Capture> = {};
try { cache = JSON.parse(await readFile(cachePath, 'utf8')); }
catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
// Host names are keys here, and `constructor` is a valid host name. A null prototype has no inherited keys.
const failedDomains: Record<string, FailedDomainRecord> = Object.create(null);
try {
  // The status server reads at most 2 MB of this file.
  Object.assign(failedDomains, Object.fromEntries(Object.entries<FailedDomainRecord>(JSON.parse(await readFile(failedDomainsPath, 'utf8')))
    .sort(([, a], [, b]) => b.last_seen.localeCompare(a.last_seen)).slice(0, 1_000)));
}
catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn(`failed-domains.json read failed: ${error}`); }
let failedDomainsDirty = false;
if ((await stat(failedLogPath).catch(() => undefined))?.size! > 5_000_000) await rename(failedLogPath, `${failedLogPath}.1`);
await mkdir(shots, { recursive: true });
const atomicWrite = async (path: string, contents: string | Buffer) => {
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, contents);
  await rename(temporary, path);
};

const now = Date.now();
const PRUNE_AGE_MS = 7 * 86_400_000;
const currentIds = new Set<string>();
for (const feed of Object.values(snapshot.feeds ?? {})) {
  if (!Array.isArray(feed)) continue;
  for (const story of feed) {
    if (Number.isSafeInteger(story?.id) && story.id > 0) currentIds.add(String(story.id));
  }
}
let pruned = false;
// The status server reads at most 4 MB of the cache, so keep only the newest entries.
const lastAttempt = (entry: Capture) => Date.parse(entry?.attempted_at ?? '') || 0;
const byAge = Object.entries(cache).sort(([, a], [, b]) => lastAttempt(b) - lastAttempt(a));
for (const [index, [id, entry]] of byAge.entries()) {
  if (currentIds.has(id)) continue;
  const lastTouch = Math.max(Date.parse(entry?.captured_at ?? '') || 0, Date.parse(entry?.attempted_at ?? '') || 0);
  if (now - lastTouch > PRUNE_AGE_MS || index >= 4_000) {
    delete cache[id];
    await unlink(join(shots, `${id}.webp`)).catch(() => undefined);
    pruned = true;
  }
}
for (const name of await readdir(shots)) {
  const match = /^(\d+)\.webp$/.exec(name);
  if (!match) continue;
  const id = match[1];
  if (currentIds.has(id) || cache[id]) continue;
  const filePath = join(shots, name);
  const info = await stat(filePath).catch(() => undefined);
  if (info?.isFile() && now - info.mtimeMs > PRUNE_AGE_MS) {
    await unlink(filePath).catch(() => undefined);
  }
}
const FEED_PRIORITY: readonly FeedName[] = ['top', 'show', 'best', 'new', 'jobs', 'ask'];
const sortedFeeds: Story[][] = [];
for (const feedName of FEED_PRIORITY) {
  const list = snapshot.feeds?.[feedName];
  if (!Array.isArray(list) || list.length === 0) continue;
  sortedFeeds.push([...list].sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity)));
}
const maxFeedLength = sortedFeeds.reduce((max, list) => Math.max(max, list.length), 0);
const interleaved: Story[] = [];
const seen = new Set<number>();
for (let rankIndex = 0; rankIndex < maxFeedLength; rankIndex++) {
  for (const list of sortedFeeds) {
    if (rankIndex >= list.length) continue;
    const story = list[rankIndex];
    if (!Number.isSafeInteger(story.id) || story.id <= 0 || !story.url || story.url.length > 2_048 || seen.has(story.id)) continue;
    seen.add(story.id);
    interleaved.push(story);
  }
}
const pending: Story[] = [];
for (const story of interleaved) {
  const previous = cache[story.id];
  const same = previous?.url === story.url;
  const exists = same && await stat(join(shots, `${story.id}.webp`)).then((file) => file.isFile()).catch(() => false);
  if (same && previous.retry_at && Date.parse(previous.retry_at) > now) continue;
  if (exists && previous.renderer_version === RENDERER_VERSION && previous.captured_at && now - Date.parse(previous.captured_at) < 86_400_000) continue;
  pending.push(story);
}
// Stable sorting keeps interleaved rank priority for never-attempted stories, then rotates old attempts.
pending.sort((a, b) => {
  const attempted = (story: Story) => cache[story.id]?.url === story.url ? Date.parse(cache[story.id].attempted_at) || 0 : 0;
  return attempted(a) - attempted(b);
});

let renderer: Renderer | undefined;
const proxy = await startPublicProxy({
  isAllowedHost: (hostname) => renderer?.isActiveNavigationHost(hostname) ?? false,
});
renderer = new Renderer({ ...DEFAULT_RENDER,
  channel: process.env.BETTERHACKER_CHROMIUM_CHANNEL,
  executablePath: process.env.BETTERHACKER_CHROMIUM_PATH,
  proxy: { server: proxy.server, bypass: '<-loopback>' },
  publicOnly: true, captureTimeoutMs: 16_000, rejectBotWalls: true, requireBlocker: true,
});
let stopping = false;
const stop = () => { stopping = true; void renderer?.close(); };
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
const batchSize = Math.min(1000, Math.max(1, Number(process.env.CAPTURE_BATCH_SIZE) || 100));
const deadline = setTimeout(stop, Math.min(3_600_000, Math.max(1_000, Number(process.env.CAPTURE_RUN_MS) || 210_000)));
let cursor = 0;
let capturedCount = 0;
let failedCount = 0;
const batch = pending.slice(0, batchSize);
let publication = Promise.resolve();
function publish(): Promise<void> {
  const writeFailedDomains = failedDomainsDirty;
  failedDomainsDirty = false;
  publication = publication
    .then(async () => {
      await atomicWrite(cachePath, JSON.stringify(cache) + '\n');
      if (writeFailedDomains) {
        await atomicWrite(failedDomainsPath, JSON.stringify(failedDomains, null, 2) + '\n');
      }
    })
    .catch((error) => {
      if (writeFailedDomains) failedDomainsDirty = true;
      console.error(`cache write failed: ${error}`);
    });
  return publication;
}

function recordFailedSite(story: Story, url: string, entry: Capture): void {
  const domain = (story.domain ?? extractDomain(url) ?? 'unknown').toLowerCase();
  const code = entry.code ?? 'capture_failed';
  const existing = failedDomains[domain];
  const sampleUrls = existing ? [...existing.sample_urls] : [];
  if (!sampleUrls.includes(url)) {
    sampleUrls.unshift(url);
    if (sampleUrls.length > 5) sampleUrls.length = 5;
  }
  const codes = { ...(existing?.codes ?? {}) };
  codes[code] = (codes[code] ?? 0) + 1;
  failedDomains[domain] = {
    domain,
    total_failures: (existing?.total_failures ?? 0) + 1,
    codes,
    first_seen: existing?.first_seen ?? entry.attempted_at,
    last_seen: entry.attempted_at,
    last_error: entry.error ?? '',
    sample_urls: sampleUrls,
  };
  failedDomainsDirty = true;

  const line = JSON.stringify({
    ts: entry.attempted_at,
    id: story.id,
    domain,
    url,
    code,
    error: entry.error ?? '',
    failures: entry.failures,
    renderer_version: RENDERER_VERSION,
  }) + '\n';
  publication = publication
    .then(() => appendFile(failedLogPath, line))
    .catch((error) => {
      console.error(`failed-sites log append failed: ${error}`);
    });
}
try {
  if (pruned) await publish();
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (!stopping && cursor < batch.length) {
      const story = batch[cursor++];
      const url = story.url!;
      const previous = cache[story.id]?.url === url ? cache[story.id] : undefined;
      const attempted_at = new Date().toISOString();
      const failures = (previous?.failures ?? 0) + 1;
      const failed = (error: unknown): Capture => ({ url, captured_at: previous?.captured_at, attempted_at, status: 'failed', failures,
        retry_at: new Date(Date.now() + Math.min(86_400_000, 300_000 * 2 ** Math.min(failures - 1, 9))).toISOString(),
        renderer_version: previous?.renderer_version, code: classifyCaptureFailure(error), error: String(error).slice(0, 300) });
      // The old image belongs to another URL.
      if (cache[story.id] && !previous) await unlink(join(shots, `${story.id}.webp`)).catch(() => undefined);
      // Record the attempt first, so a page that ends this process also gets a retry delay.
      cache[story.id] = failed('capture did not finish');
      await publish();
      let entry: Capture;
      try {
        publicTarget(url);
        const hint: StoryHint = {
          url,
          domain: story.domain ?? extractDomain(url),
          title: story.title,
          points: story.score ?? story.points,
          user: story.by ?? story.user,
          comments: story.descendants ?? story.comments,
        };
        const image = await renderer.render(url, hint);
        if (stopping) break;
        await atomicWrite(join(shots, `${story.id}.webp`), image);
        entry = { url, captured_at: new Date().toISOString(), attempted_at, status: 'success', failures: 0,
          renderer_version: RENDERER_VERSION };
        capturedCount++;
        console.log(`captured ${story.id} ${url}`);
      } catch (error) {
        if (stopping) break;
        entry = failed(error);
        failedCount++;
        recordFailedSite(story, url, entry);
        console.log(`failed ${story.id} ${entry.error}`);
      }
      cache[story.id] = entry;
      await publish();
    }
  }));
} finally {
  clearTimeout(deadline);
  await renderer.close();
  await proxy.close();
  const remainingCount = Math.max(0, pending.length - capturedCount - failedCount);
  console.log(`summary captured=${capturedCount} failed=${failedCount} remaining=${remainingCount}`);
}
