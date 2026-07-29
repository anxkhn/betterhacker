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

export async function getTopStoryIds(): Promise<number[]> {
  const res = await fetch(`${API_BASE}/topstories.json`);
  if (!res.ok) throw new Error(`topstories.json responded ${res.status}`);
  const ids = await res.json();
  if (!Array.isArray(ids)) throw new Error('topstories.json was not an array');
  return ids;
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
export async function getStoriesFromIds(ids: number[]): Promise<HNItem[]> {
  const chunks = chunkArray(ids, 50);
  let allItems: HNItem[] = [];

  for (const chunk of chunks) {
    const promises = chunk.map(id => getItem(id));
    const results = await Promise.all(promises);
    const validItems = results.filter((item): item is HNItem => item !== null);
    allItems = [...allItems, ...validItems];
  }

  return allItems;
}

export async function getTopStories(limit = 100): Promise<HNItem[]> {
  const ids = await getTopStoryIds();
  return getStoriesFromIds(ids.slice(0, limit));
}

export async function getItem(id: number): Promise<HNItem | null> {
  try {
    const res = await fetch(`${API_BASE}/item/${id}.json`);
    const item = await res.json();

    if (!item || item.type !== 'story' || item.deleted || item.dead) return null;

    return {
      id: item.id,
      title: item.title,
      points: item.score,
      user: item.by,
      time: item.time,
      time_ago: timeAgo(item.time),
      comments_count: item.descendants || 0,
      type: item.type,
      url: item.url || `https://news.ycombinator.com/item?id=${item.id}`,
      domain: item.url ? new URL(item.url).hostname.replace('www.', '') : 'news.ycombinator.com',
    };
  } catch (error) {
    console.error(`Error fetching item ${id}:`, error);
    return null;
  }
}

function timeAgo(time: number): string {
  const between = Date.now() / 1000 - Number(time);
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
