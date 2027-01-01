import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { extractDomain } from '../../shared/fallback-card.ts';

export const HN_FEEDS = ['top', 'new', 'best', 'ask', 'show', 'jobs'] as const;
export type FeedName = (typeof HN_FEEDS)[number];

export interface FeedStory {
  id: number;
  rank: number;
  title: string;
  url?: string;
  score: number;
  by: string;
  time: number;
  descendants: number;
  type: 'story' | 'job';
  domain?: string;
}

export interface FeedsSnapshot {
  generated_at: string;
  feed_generated_at: Record<FeedName, string>;
  feeds: Record<FeedName, FeedStory[]>;
  thumbnail_stats?: Record<string, unknown>;
}

interface HNItemRaw {
  id?: unknown;
  type?: unknown;
  title?: unknown;
  url?: unknown;
  score?: unknown;
  by?: unknown;
  time?: unknown;
  descendants?: unknown;
  deleted?: unknown;
  dead?: unknown;
}

const HN_API_BASE = 'https://hacker-news.firebaseio.com/v0';
const FETCH_TIMEOUT_MS = 12_000;
const HYDRATE_WAVE_SIZE = 40;

const FEED_CONFIG: Record<FeedName, { endpoint: string; limit: number }> = {
  top: { endpoint: 'topstories.json', limit: 500 },
  new: { endpoint: 'newstories.json', limit: 500 },
  best: { endpoint: 'beststories.json', limit: 500 },
  ask: { endpoint: 'askstories.json', limit: 500 },
  show: { endpoint: 'showstories.json', limit: 500 },
  jobs: { endpoint: 'jobstories.json', limit: 500 },
};

async function fetchJson<T>(url: string, timeoutMs = FETCH_TIMEOUT_MS): Promise<T> {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${url}`);
  }
  return await response.json() as T;
}

async function readExistingSnapshot(snapshotPath: string): Promise<FeedsSnapshot | null> {
  try {
    const raw = JSON.parse(await readFile(snapshotPath, 'utf8')) as Partial<FeedsSnapshot>;
    if (!raw || typeof raw !== 'object' || !raw.feeds || !Array.isArray(raw.feeds.top)) {
      return null;
    }
    return raw as FeedsSnapshot;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    console.warn(`refreshFeedsSnapshot: failed to read existing current.json: ${error}`);
    return null;
  }
}

async function atomicWrite(path: string, contents: string): Promise<void> {
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, contents);
  await rename(temporary, path);
}

export async function refreshFeedsSnapshot(dataDir: string): Promise<FeedsSnapshot> {
  const snapshotPath = join(dataDir, 'current.json');

  const feedResults = await Promise.allSettled(
    HN_FEEDS.map(async (feed) => {
      const { endpoint, limit } = FEED_CONFIG[feed];
      const raw = await fetchJson<unknown>(`${HN_API_BASE}/${endpoint}`);
      if (!Array.isArray(raw)) {
        throw new Error(`${endpoint} did not return an array`);
      }
      const ids = raw
        .filter((id): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0)
        .slice(0, limit);
      return { feed, ids, fetchedAt: new Date().toISOString() };
    }),
  );

  const feedIds = new Map<FeedName, { ids: number[]; fetchedAt: string }>();
  for (let i = 0; i < HN_FEEDS.length; i++) {
    const result = feedResults[i];
    if (result.status === 'fulfilled') {
      feedIds.set(result.value.feed, { ids: result.value.ids, fetchedAt: result.value.fetchedAt });
    } else {
      console.warn(`refreshFeedsSnapshot: failed to fetch ${HN_FEEDS[i]}: ${result.reason}`);
    }
  }

  const existing = await readExistingSnapshot(snapshotPath);

  if (feedIds.size === 0) {
    if (existing) {
      console.warn('refreshFeedsSnapshot: all feed fetches failed, falling back to existing current.json');
      return existing;
    }
    throw new Error('Failed to fetch any HN feeds and no existing current.json fallback is available');
  }

  const uniqueIds = new Set<number>();
  for (const { ids } of feedIds.values()) {
    for (const id of ids) uniqueIds.add(id);
  }

  const itemsById = new Map<number, Omit<FeedStory, 'rank'>>();
  const idList = [...uniqueIds];
  for (let i = 0; i < idList.length; i += HYDRATE_WAVE_SIZE) {
    const wave = idList.slice(i, i + HYDRATE_WAVE_SIZE);
    const waveResults = await Promise.allSettled(
      wave.map((id) => fetchJson<HNItemRaw | null>(`${HN_API_BASE}/item/${id}.json`)),
    );
    for (const result of waveResults) {
      if (result.status !== 'fulfilled' || !result.value || typeof result.value !== 'object') continue;
      const raw = result.value;
      if (raw.deleted || raw.dead) continue;
      if (raw.type !== 'story' && raw.type !== 'job') continue;
      if (typeof raw.id !== 'number' || !Number.isSafeInteger(raw.id) || raw.id <= 0) continue;
      if (typeof raw.title !== 'string' || raw.title.trim().length === 0) continue;
      const url = typeof raw.url === 'string' && raw.url.trim().length > 0 ? raw.url.trim() : undefined;
      const story: Omit<FeedStory, 'rank'> = {
        id: raw.id,
        title: raw.title,
        ...(url ? { url, domain: extractDomain(url) } : {}),
        score: typeof raw.score === 'number' && Number.isFinite(raw.score) ? raw.score : 0,
        by: typeof raw.by === 'string' ? raw.by : '',
        time: typeof raw.time === 'number' && Number.isFinite(raw.time) ? raw.time : Math.floor(Date.now() / 1000),
        descendants: typeof raw.descendants === 'number' && Number.isFinite(raw.descendants) ? raw.descendants : 0,
        type: raw.type,
      };
      itemsById.set(raw.id, story);
    }
  }

  if (itemsById.size === 0) {
    if (existing) {
      console.warn('refreshFeedsSnapshot: item hydration returned 0 items, falling back to existing current.json');
      return existing;
    }
    throw new Error('HN item hydration returned 0 valid items and no existing current.json fallback is available');
  }

  const nowIso = new Date().toISOString();
  const feeds = {} as Record<FeedName, FeedStory[]>;
  const feedGeneratedAt = {} as Record<FeedName, string>;

  for (const feed of HN_FEEDS) {
    const fetched = feedIds.get(feed);
    if (fetched) {
      const stories: FeedStory[] = [];
      for (const id of fetched.ids) {
        const item = itemsById.get(id);
        if (!item) continue;
        stories.push({ ...item, rank: stories.length + 1 });
      }
      if (stories.length > 0 || !existing?.feeds?.[feed]?.length) {
        feeds[feed] = stories;
        feedGeneratedAt[feed] = fetched.fetchedAt;
      } else {
        feeds[feed] = existing.feeds[feed];
        feedGeneratedAt[feed] = existing.feed_generated_at?.[feed] ?? nowIso;
      }
    } else {
      feeds[feed] = existing?.feeds?.[feed] ?? [];
      feedGeneratedAt[feed] = existing?.feed_generated_at?.[feed] ?? nowIso;
    }
  }

  if (feeds.top.length === 0 && existing?.feeds?.top?.length) {
    console.warn('refreshFeedsSnapshot: top feed is empty after hydration, falling back to existing current.json');
    return existing;
  }

  const snapshot: FeedsSnapshot = {
    generated_at: nowIso,
    feed_generated_at: feedGeneratedAt,
    feeds,
    thumbnail_stats: existing?.thumbnail_stats ?? {},
  };

  await mkdir(dataDir, { recursive: true });
  await atomicWrite(snapshotPath, JSON.stringify(snapshot) + '\n');
  return snapshot;
}
