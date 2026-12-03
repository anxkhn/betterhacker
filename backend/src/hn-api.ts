export const HN_FEEDS = ['top', 'new', 'best', 'ask', 'show', 'jobs'] as const;
export type HNFeedType = (typeof HN_FEEDS)[number];

const FEED_ENDPOINTS: Record<HNFeedType, string> = {
  top: 'topstories.json',
  new: 'newstories.json',
  best: 'beststories.json',
  ask: 'askstories.json',
  show: 'showstories.json',
  jobs: 'jobstories.json',
};

export interface HNStory {
  id: number;
  title: string;
  url?: string;
  score?: number;
  by: string;
  time: number;
  descendants?: number;
  type: string;
  deleted?: boolean;
  dead?: boolean;
}

/** Shape the frontend consumes from stories.json. */
export interface FrontendStory {
  id: number;
  title: string;
  url: string;
  domain: string;
  points: number;
  user: string;
  time: number;
  time_ago: string;
  comments_count: number;
  /** R2 object key for this story's screenshot, or null if not captured yet. */
  shot: string | null;
  /** Which renderer produced the shot ('agent' = Azure Hermes, 'backstop' = Cloudflare). */
  shot_source?: 'agent' | 'backstop';
}

const HN_API_BASE = 'https://hacker-news.firebaseio.com/v0';

/**
 * Workers allows only 6 simultaneous outgoing connections per invocation, so
 * fan out in waves of 6 rather than one giant Promise.all.
 */
const CONNECTION_LIMIT = 6;

export async function getFeedStoryIds(
  feed: HNFeedType,
  limit?: number
): Promise<number[]> {
  const endpoint = FEED_ENDPOINTS[feed];
  const res = await fetch(`${HN_API_BASE}/${endpoint}`, {
    cf: { cacheTtl: 30, cacheEverything: true },
  });
  if (!res.ok) throw new Error(`${endpoint}: ${res.status} ${res.statusText}`);
  const ids = (await res.json()) as number[];
  return limit !== undefined ? ids.slice(0, limit) : ids;
}

export async function getTopStoryIds(): Promise<number[]> {
  return getFeedStoryIds('top');
}

async function getStory(id: number): Promise<HNStory | null> {
  try {
    const res = await fetch(`${HN_API_BASE}/item/${id}.json`, {
      cf: { cacheTtl: 300, cacheEverything: true },
    });
    if (!res.ok) return null;
    const story = (await res.json()) as HNStory | null;
    if (
      !story ||
      (story.type !== 'story' && story.type !== 'job') ||
      story.deleted ||
      story.dead
    ) {
      return null;
    }
    return story;
  } catch {
    return null;
  }
}

/**
 * Fetch item metadata for the given ids, in waves.
 *
 * Each call here is an *external* subrequest. Workers Free caps those at 50 per
 * invocation (internal calls to R2/D1/KV have a separate 1,000 cap), which is
 * why callers must pass a budget rather than fetching the whole front page.
 * The old code worked around this by hardcoding a cap of 5 stories per run.
 */
export async function getStories(ids: number[]): Promise<HNStory[]> {
  const out: HNStory[] = [];
  for (let i = 0; i < ids.length; i += CONNECTION_LIMIT) {
    const wave = await Promise.all(
      ids.slice(i, i + CONNECTION_LIMIT).map((id) => getStory(id))
    );
    for (const story of wave) if (story) out.push(story);
  }
  return out;
}

function timeAgo(time: number): string {
  const between = Math.max(0, Date.now() / 1000 - Number(time));
  if (between < 3600) {
    const mins = Math.floor(between / 60);
    return `${mins} minute${mins === 1 ? '' : 's'} ago`;
  }
  if (between < 86400) {
    const hours = Math.floor(between / 3600);
    return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  }
  const days = Math.floor(between / 86400);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

function safeHttpUrl(raw: string | undefined, fallback: string): URL {
  if (raw) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed;
      }
    } catch {
      /* invalid url, fall back to HN item */
    }
  }
  return new URL(fallback);
}

export function toFrontendStory(story: HNStory): Omit<FrontendStory, 'shot'> {
  const parsed = safeHttpUrl(story.url, `https://news.ycombinator.com/item?id=${story.id}`);
  return {
    id: story.id,
    title: story.title,
    url: parsed.href,
    domain: parsed.hostname.replace(/^www\./, ''),
    points: story.score ?? 0,
    user: story.by ?? '',
    time: story.time,
    time_ago: timeAgo(story.time),
    comments_count: story.descendants ?? 0,
  };
}

/** time_ago is relative, so it has to be recomputed whenever we republish. */
export function refreshTimeAgo(story: FrontendStory): FrontendStory {
  return { ...story, time_ago: timeAgo(story.time) };
}
