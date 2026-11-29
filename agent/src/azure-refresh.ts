import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_RENDER, RENDERER_VERSION, Renderer, classifyCaptureFailure, type CaptureErrorCode } from './render.ts';
import { publicTarget, startPublicProxy } from './public-proxy.ts';

interface Story { id: number; url?: string; rank?: number }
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

const data = process.env.BETTERHACKER_DATA ?? '/home/hermes/betterhacker.news/data';
const cachePath = join(data, 'screenshot-cache.json');
const shots = join(data, 'screenshots');
const snapshot = JSON.parse(await readFile(join(data, 'current.json'), 'utf8')) as { feeds: { top: Story[] } };
let cache: Record<string, Capture> = {};
try { cache = JSON.parse(await readFile(cachePath, 'utf8')); }
catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
await mkdir(shots, { recursive: true });
const atomicWrite = async (path: string, contents: string | Buffer) => {
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, contents);
  await rename(temporary, path);
};

const now = Date.now();
const pending: Story[] = [];
const seen = new Set<number>();
for (const story of [...snapshot.feeds.top].sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity))) {
  if (!Number.isSafeInteger(story.id) || story.id <= 0 || !story.url || seen.has(story.id)) continue;
  seen.add(story.id);
  const previous = cache[story.id];
  const same = previous?.url === story.url;
  const exists = same && await stat(join(shots, `${story.id}.webp`)).then((file) => file.isFile()).catch(() => false);
  if (same && previous.retry_at && Date.parse(previous.retry_at) > now) continue;
  if (exists && previous.renderer_version === RENDERER_VERSION && previous.captured_at && now - Date.parse(previous.captured_at) < 86_400_000) continue;
  pending.push(story);
}
// Stable sorting keeps ranking for never-attempted stories, then rotates old attempts.
pending.sort((a, b) => {
  const attempted = (story: Story) => cache[story.id]?.url === story.url ? Date.parse(cache[story.id].attempted_at) || 0 : 0;
  return attempted(a) - attempted(b);
});

const proxy = await startPublicProxy();
const renderer = new Renderer({ ...DEFAULT_RENDER,
  channel: process.env.BETTERHACKER_CHROMIUM_CHANNEL,
  executablePath: process.env.BETTERHACKER_CHROMIUM_PATH,
  proxy: { server: proxy.server, bypass: '<-loopback>' },
  publicOnly: true, captureTimeoutMs: 16_000, rejectBotWalls: true,
});
let stopping = false;
const stop = () => { stopping = true; void renderer.close(); };
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
const batchSize = Math.min(100, Math.max(1, Number(process.env.CAPTURE_BATCH_SIZE) || 24));
const deadline = setTimeout(stop, Math.min(600_000, Math.max(220_000, Number(process.env.CAPTURE_RUN_MS) || 220_000)));
let cursor = 0;
const batch = pending.slice(0, batchSize);
let publication = Promise.resolve();
function publish(): Promise<void> {
  publication = publication.then(() => atomicWrite(cachePath, JSON.stringify(cache) + '\n'));
  return publication;
}
try {
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (!stopping && cursor < batch.length) {
      const story = batch[cursor++];
      const url = story.url!;
      const previous = cache[story.id]?.url === url ? cache[story.id] : undefined;
      const attempted_at = new Date().toISOString();
      let entry: Capture;
      try {
        publicTarget(url);
        const image = await renderer.render(url);
        if (stopping) break;
        await atomicWrite(join(shots, `${story.id}.webp`), image);
        entry = { url, captured_at: new Date().toISOString(), attempted_at, status: 'success', failures: 0,
          renderer_version: RENDERER_VERSION };
        console.log(`captured ${story.id} ${url}`);
      } catch (error) {
        const failures = (previous?.failures ?? 0) + 1;
        entry = { url, captured_at: previous?.captured_at, attempted_at, status: 'failed', failures,
          retry_at: new Date(Date.now() + Math.min(86_400_000, 300_000 * 2 ** Math.min(failures - 1, 9))).toISOString(),
          renderer_version: previous?.renderer_version, code: classifyCaptureFailure(error),
          error: String(error).slice(0, 300) };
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
}
