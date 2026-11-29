export interface HNItem {
  id: number;
  title: string;
  points?: number;
  user?: string;
  time: number;
  time_ago: string;
  comments_count: number;
  type: string;
  url?: string;
  domain?: string;
  /**
   * R2 object key for this story's screenshot, e.g. "shots/061128ccde4c.webp".
   * Populated by the Worker in stories.json. Screenshots are keyed by a hash of
   * the normalized URL rather than by story id, so that reposts of the same
   * article share one image. Null or absent means no screenshot exists yet, and
   * is always the case for stories fetched straight from the HN API.
   */
  shot?: string | null;
}

const API_BASE = 'https://hacker-news.firebaseio.com/v0';

export type HNFeedType = 'top' | 'new' | 'best' | 'ask' | 'show' | 'jobs';

const FEED_ENDPOINTS: Record<HNFeedType, string> = {
  top: 'topstories.json',
  new: 'newstories.json',
  best: 'beststories.json',
  ask: 'askstories.json',
  show: 'showstories.json',
  jobs: 'jobstories.json',
};

export async function getFeedStoryIds(
  feed: HNFeedType,
  signal?: AbortSignal
): Promise<number[]> {
  const endpoint = FEED_ENDPOINTS[feed];
  const res = await fetch(`${API_BASE}/${endpoint}`, { signal });
  if (!res.ok) throw new Error(`${endpoint} responded ${res.status}`);
  const ids = await res.json();
  if (!Array.isArray(ids)) throw new Error(`${endpoint} was not an array`);
  return ids;
}

export async function getTopStoryIds(signal?: AbortSignal): Promise<number[]> {
  return getFeedStoryIds('top', signal);
}

function chunkArray<T>(array: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < array.length; i += size) {
    result.push(array.slice(i, i + size));
  }
  return result;
}

/**
 * Hydrates a known list of story ids. Kept separate from getTopStories so that
 * callers which already hold the topstories ranking do not have to re-request
 * it.
 */
export async function getStoriesFromIds(
  ids: number[],
  signal?: AbortSignal
): Promise<HNItem[]> {
  const chunks = chunkArray(ids, 50);
  let allItems: HNItem[] = [];

  for (const chunk of chunks) {
    if (signal?.aborted) break;
    const results = await Promise.allSettled(
      chunk.map(id => getItem(id, signal))
    );
    const validItems: HNItem[] = [];
    for (let i = 0; i < results.length; i++) {
      const result = results[i];
      if (result.status === 'fulfilled') {
        if (result.value !== null) validItems.push(result.value);
      } else if (!signal?.aborted) {
        console.error(`Error fetching item ${chunk[i]}:`, result.reason);
      }
    }
    allItems = [...allItems, ...validItems];
  }

  return allItems;
}

export async function getTopStories(limit = 100): Promise<HNItem[]> {
  const ids = await getTopStoryIds();
  return getStoriesFromIds(ids.slice(0, limit));
}

function parseStoryUrl(rawUrl: unknown, id: number): { url: string; domain: string } {
  const fallback = {
    url: `https://news.ycombinator.com/item?id=${id}`,
    domain: 'news.ycombinator.com',
  };

  if (typeof rawUrl !== 'string' || !rawUrl) return fallback;

  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return fallback;
    }
    return {
      url: parsed.href,
      domain: parsed.hostname.replace(/^www\./, ''),
    };
  } catch {
    return fallback;
  }
}

export async function getItem(
  id: number,
  signal?: AbortSignal
): Promise<HNItem | null> {
  const res = await fetch(`${API_BASE}/item/${id}.json`, { signal });
  if (!res.ok) throw new Error(`item ${id} responded ${res.status}`);

  const item = await res.json();
  if (
    !item ||
    (item.type !== 'story' && item.type !== 'job') ||
    item.deleted ||
    item.dead ||
    !item.title
  ) {
    return null;
  }

  const { url, domain } = parseStoryUrl(item.url, item.id);

  return {
    id: item.id,
    title: item.title,
    points: item.score,
    user: item.by,
    time: item.time,
    time_ago: timeAgo(item.time),
    comments_count: item.descendants || 0,
    type: item.type,
    url,
    domain,
  };
}

function timeAgo(time: number): string {
  const between = Math.max(0, Date.now() / 1000 - Number(time));
  if (between < 3600) {
    return pluralize(Math.floor(between / 60), ' minute') + ' ago';
  } else if (between < 86400) {
    return pluralize(Math.floor(between / 3600), ' hour') + ' ago';
  } else {
    return pluralize(Math.floor(between / 86400), ' day') + ' ago';
  }
}

function pluralize(number: number, label: string) {
  if (number === 1) return number + label;
  return number + label + 's';
}
