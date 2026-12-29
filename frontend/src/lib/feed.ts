import {
  HNFeedType,
  HNItem,
  getFeedStoryIds,
  getStoriesFromIds,
} from "@/hn-api";
import { R2_STORIES_JSON_URL, feedJsonUrl } from "@/config";
import { shotKeyForUrl } from "@/shot-key";
import { clarityTag, initClarity } from "@/lib/clarity";

export const BATCH_SIZE = 30;

function dedupeById(stories: HNItem[]): HNItem[] {
  const seen = new Set<number>();
  const unique: HNItem[] = [];
  for (const story of stories) {
    if (!story || typeof story.id !== 'number' || seen.has(story.id)) continue;
    seen.add(story.id);
    unique.push(story);
  }
  return unique;
}

function buildShotMap(items: unknown): Map<number, string> {
  const map = new Map<number, string>();
  if (!Array.isArray(items)) return map;
  for (const item of items) {
    if (
      item &&
      typeof item === 'object' &&
      typeof (item as HNItem).id === 'number' &&
      typeof (item as HNItem).shot === 'string' &&
      (item as HNItem).shot
    ) {
      map.set((item as HNItem).id, (item as HNItem).shot as string);
    }
  }
  return map;
}

export async function attachShotAsync(item: HNItem, shotById: Map<number, string>): Promise<HNItem> {
  const existing = shotById.get(item.id);
  if (existing) return { ...item, shot: existing };
  if (item.shot || !item.url) return item;
  const derived = await shotKeyForUrl(item.url);
  return derived ? { ...item, shot: derived } : item;
}

async function fetchSnapshot(url: string, signal?: AbortSignal) {
  const response = await fetch(url, { cache: 'no-cache', signal });
  if (!response.ok) throw new Error(`${url} responded ${response.status}`);
  return response.json();
}

export async function fetchInitialFeed(feed: HNFeedType, signal: AbortSignal) {
  // The pre-cached feed JSON and the live feed ranking are independent, so
  // request them concurrently rather than one after the other.
  const jsonUrl = feedJsonUrl(feed);
  const [r2Result, idsResult] = await Promise.allSettled([
    fetchSnapshot(jsonUrl, signal),
    getFeedStoryIds(feed, signal),
  ]);
  if (signal.aborted) return;

  let ids: number[] = [];
  let apiFailed = false;
  if (idsResult.status === 'fulfilled') {
    ids = idsResult.value;
  } else {
    apiFailed = true;
    console.error('Failed to load story IDs:', idsResult.reason);
  }

  let stories: HNItem[] = [];
  let r2Failed = true;
  if (r2Result.status === 'fulfilled' && Array.isArray(r2Result.value)) {
    stories = r2Result.value;
    r2Failed = false;
  } else {
    console.log(`Feed JSON (${jsonUrl}) not available, will use HN API`);
  }

  // Fallback to the HN API if the feed JSON failed or returned empty. Only
  // await the first batch so initial paint stays fast; the background
  // preloader hydrates the remaining ranking afterwards. For secondary
  // feeds, cross-match any screenshots already captured in stories.json.
  let shotById = new Map<number, string>();
  let usedHnFallback = false;
  if (stories.length === 0 && ids.length > 0) {
    const [fallbackItemsResult, topJsonResult] = await Promise.allSettled([
      getStoriesFromIds(ids.slice(0, BATCH_SIZE), signal),
      feed !== 'top'
        ? fetchSnapshot(R2_STORIES_JSON_URL, signal)
        : Promise.resolve(null),
    ]);
    if (signal.aborted) return;

    if (topJsonResult.status === 'fulfilled' && topJsonResult.value) {
      shotById = buildShotMap(topJsonResult.value);
    }

    if (fallbackItemsResult.status === 'fulfilled') {
      stories = await Promise.all(
        fallbackItemsResult.value.map(item => attachShotAsync(item, shotById))
      );
      if (signal.aborted) return;
      usedHnFallback = stories.length > 0;
    } else if (!signal.aborted) {
      apiFailed = true;
      console.error('Failed to load stories from HN API:', fallbackItemsResult.reason);
    }
  }

  if (!r2Failed && stories.length > 0) {
    initClarity();
    const isAzure =
      jsonUrl.startsWith('/') ||
      jsonUrl.includes('blob.core.windows.net') ||
      jsonUrl.includes('azure');
    clarityTag('feed_source', isAzure ? 'azure' : 'r2');
    clarityTag('feed_type', feed);
  } else if (usedHnFallback) {
    initClarity();
    clarityTag('feed_source', 'hn_api_fallback');
    clarityTag('feed_type', feed);
  }

  const uniqueStories = dedupeById(stories);
  return { uniqueStories, ids, shotById, usedHnFallback, r2Failed, apiFailed };
}

export function subscribeToSnapshots(feed: HNFeedType, publish: (items: HNItem[]) => void) {
  const controller = new AbortController();
  const id = window.setInterval(async () => {
    if (document.hidden) return;
    try {
      const fresh = await fetchSnapshot(feedJsonUrl(feed), controller.signal);
      if (controller.signal.aborted || !Array.isArray(fresh)) return;
      const unique = dedupeById(fresh);
      if (unique.length) publish(unique);
    } catch {
      // Transient; the next tick will retry.
    }
  }, 300_000);
  return () => {
    controller.abort();
    window.clearInterval(id);
  };
}
