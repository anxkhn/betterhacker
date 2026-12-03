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
  /** Which renderer produced the shot ('agent' = Azure Hermes, 'backstop' = Cloudflare). */
  shot_source?: 'agent' | 'backstop';
}

export interface HNComment {
  id: number;
  author: string | null;
  time: number;
  text: string | null;
  parentId?: number | null;
  storyId?: number | null;
  children: HNComment[];
}

export interface HNPollOption {
  id: number;
  text: string;
  points: number;
}

export interface HNItemDetail {
  id: number;
  type: 'story' | 'comment' | 'job' | 'poll' | 'pollopt';
  title: string | null;
  url: string | null;
  domain: string | null;
  author: string | null;
  time: number;
  points: number | null;
  text: string | null;
  parentId: number | null;
  storyId: number | null;
  commentsCount: number;
  children: HNComment[];
  options: HNPollOption[];
  deleted?: boolean;
  dead?: boolean;
}

export interface HNUser {
  id: string;
  created: number;
  karma: number;
  about?: string;
  submitted: number[];
}

export interface HNSubmission {
  id: number;
  type: string;
  title?: string;
  url?: string;
  domain?: string;
  text?: string;
  author?: string;
  time: number;
  points?: number;
  commentsCount?: number;
  parentId?: number;
  storyId?: number;
  storyTitle?: string;
}

export interface HNSearchResponse {
  hits: HNSubmission[];
  nbHits: number;
  page: number;
  nbPages: number;
  processingTimeMS: number;
}

const API_BASE = 'https://hacker-news.firebaseio.com/v0';
const ALGOLIA_BASE = 'https://hn.algolia.com/api/v1';

export type HNFeedType = 'top' | 'new' | 'best' | 'ask' | 'show' | 'jobs';

const FEED_ENDPOINTS: Record<HNFeedType, string> = {
  top: 'topstories.json',
  new: 'newstories.json',
  best: 'beststories.json',
  ask: 'askstories.json',
  show: 'showstories.json',
  jobs: 'jobstories.json',
};

export function isHnItemUrl(url?: string | null): boolean {
  if (!url) return true;
  try {
    const parsed = new URL(url);
    return (
      (parsed.hostname === 'news.ycombinator.com' ||
        parsed.hostname === 'www.news.ycombinator.com') &&
      parsed.pathname === '/item'
    );
  } catch {
    return true;
  }
}

export function sanitizeExternalUrl(rawUrl?: string | null): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (isHnItemUrl(parsed.href)) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export function extractDomain(rawUrl?: string | null): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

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
      chunk.map((id) => getItem(id, signal))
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

interface AlgoliaItemNode {
  id: number;
  type?: string;
  title?: string | null;
  url?: string | null;
  author?: string | null;
  created_at_i?: number;
  points?: number | null;
  text?: string | null;
  parent_id?: number | null;
  story_id?: number | null;
  children?: AlgoliaItemNode[];
  options?: Array<{ id?: number; text?: string; points?: number }>;
}

interface FirebaseRawItem {
  id: number;
  type?: string;
  title?: string;
  url?: string;
  by?: string;
  time?: number;
  score?: number;
  text?: string;
  parent?: number;
  descendants?: number;
  kids?: number[];
  parts?: number[];
  deleted?: boolean;
  dead?: boolean;
}

function mapAlgoliaComment(node: AlgoliaItemNode): HNComment | null {
  if (!node || typeof node.id !== 'number') return null;
  const children = Array.isArray(node.children)
    ? node.children
        .map(mapAlgoliaComment)
        .filter((c): c is HNComment => c !== null)
    : [];
  // Drop completely empty dead/deleted stubs that have no surviving replies
  if (!node.author && !node.text && children.length === 0) {
    return null;
  }
  return {
    id: node.id,
    author: node.author ?? null,
    time: node.created_at_i ?? 0,
    text: node.text ?? null,
    parentId: node.parent_id ?? null,
    storyId: node.story_id ?? null,
    children,
  };
}

function countComments(nodes: HNComment[]): number {
  let count = 0;
  for (const node of nodes) {
    count += 1 + countComments(node.children);
  }
  return count;
}

async function fetchFirebaseRawItem(
  id: number,
  signal?: AbortSignal
): Promise<FirebaseRawItem | null> {
  const res = await fetch(`${API_BASE}/item/${id}.json`, { signal });
  if (!res.ok) throw new Error(`firebase item ${id} responded ${res.status}`);
  const data = await res.json();
  if (!data || typeof data !== 'object' || typeof data.id !== 'number') {
    return null;
  }
  return data as FirebaseRawItem;
}

async function hydrateFirebaseComments(
  kidIds: number[],
  depth: number,
  budget: { remaining: number },
  signal?: AbortSignal
): Promise<HNComment[]> {
  if (!kidIds.length || depth > 5 || budget.remaining <= 0 || signal?.aborted) {
    return [];
  }
  const slice = kidIds.slice(0, Math.min(kidIds.length, budget.remaining));
  budget.remaining -= slice.length;

  const settled = await Promise.allSettled(
    slice.map((kidId) => fetchFirebaseRawItem(kidId, signal))
  );
  const comments: HNComment[] = [];

  for (const result of settled) {
    if (result.status !== 'fulfilled' || !result.value) continue;
    const raw = result.value;
    if (raw.deleted || raw.dead) continue;
    const children =
      Array.isArray(raw.kids) && raw.kids.length > 0
        ? await hydrateFirebaseComments(raw.kids, depth + 1, budget, signal)
        : [];
    comments.push({
      id: raw.id,
      author: raw.by ?? null,
      time: raw.time ?? 0,
      text: raw.text ?? null,
      parentId: raw.parent ?? null,
      children,
    });
  }
  return comments;
}

export async function getItemDetail(
  id: number,
  signal?: AbortSignal
): Promise<HNItemDetail | null> {
  const [algoliaResult, firebaseResult] = await Promise.allSettled([
    fetch(`${ALGOLIA_BASE}/items/${id}`, { signal }).then(async (res) => {
      if (!res.ok) throw new Error(`algolia item ${id} responded ${res.status}`);
      return (await res.json()) as AlgoliaItemNode;
    }),
    fetchFirebaseRawItem(id, signal),
  ]);

  const algolia =
    algoliaResult.status === 'fulfilled' && algoliaResult.value?.id
      ? algoliaResult.value
      : null;
  const fb = firebaseResult.status === 'fulfilled' ? firebaseResult.value : null;

  if (!algolia && !fb) {
    if (
      algoliaResult.status === 'rejected' &&
      firebaseResult.status === 'rejected'
    ) {
      throw firebaseResult.reason ?? algoliaResult.reason;
    }
    return null;
  }

  let children: HNComment[] = [];
  if (algolia && Array.isArray(algolia.children)) {
    children = algolia.children
      .map(mapAlgoliaComment)
      .filter((c): c is HNComment => c !== null);
  } else if (fb && Array.isArray(fb.kids) && fb.kids.length > 0) {
    children = await hydrateFirebaseComments(
      fb.kids,
      0,
      { remaining: 80 },
      signal
    );
  }

  let options: HNPollOption[] = [];
  if (algolia && Array.isArray(algolia.options) && algolia.options.length > 0) {
    options = algolia.options
      .filter((o) => typeof o.text === 'string')
      .map((o, i) => ({
        id: o.id ?? i,
        text: o.text ?? '',
        points: o.points ?? 0,
      }));
  } else if (fb?.type === 'poll' && Array.isArray(fb.parts) && fb.parts.length > 0) {
    const partResults = await Promise.allSettled(
      fb.parts.map((partId) => fetchFirebaseRawItem(partId, signal))
    );
    options = partResults
      .filter(
        (r): r is PromiseFulfilledResult<FirebaseRawItem | null> =>
          r.status === 'fulfilled' && !!r.value && !r.value.deleted
      )
      .map((r) => ({
        id: r.value!.id,
        text: r.value!.text ?? '',
        points: r.value!.score ?? 0,
      }));
  }

  const rawUrl = fb?.url ?? algolia?.url ?? null;
  const cleanUrl = sanitizeExternalUrl(rawUrl);
  const domain = extractDomain(cleanUrl);
  const rawType = (fb?.type ?? algolia?.type ?? 'story') as HNItemDetail['type'];
  const treeCount = countComments(children);
  const commentsCount =
    typeof fb?.descendants === 'number'
      ? Math.max(fb.descendants, treeCount)
      : treeCount;

  return {
    id: fb?.id ?? algolia!.id,
    type: rawType,
    title: fb?.title ?? algolia?.title ?? null,
    url: cleanUrl,
    domain,
    author: fb?.by ?? algolia?.author ?? null,
    time: fb?.time ?? algolia?.created_at_i ?? 0,
    points: fb?.score ?? algolia?.points ?? null,
    text: fb?.text ?? algolia?.text ?? null,
    parentId: fb?.parent ?? algolia?.parent_id ?? null,
    storyId: algolia?.story_id ?? null,
    commentsCount,
    children,
    options,
    deleted: Boolean(fb?.deleted),
    dead: Boolean(fb?.dead),
  };
}

export async function getUser(
  id: string,
  signal?: AbortSignal
): Promise<HNUser | null> {
  const res = await fetch(`${API_BASE}/user/${encodeURIComponent(id)}.json`, {
    signal,
  });
  if (!res.ok) throw new Error(`user ${id} responded ${res.status}`);
  const data = await res.json();
  if (!data || typeof data !== 'object' || typeof data.id !== 'string') {
    return null;
  }
  return {
    id: data.id,
    created: typeof data.created === 'number' ? data.created : 0,
    karma: typeof data.karma === 'number' ? data.karma : 0,
    about: typeof data.about === 'string' ? data.about : undefined,
    submitted: Array.isArray(data.submitted)
      ? data.submitted.filter((n: unknown): n is number => typeof n === 'number')
      : [],
  };
}

export async function getRawSubmissions(
  ids: number[],
  signal?: AbortSignal
): Promise<HNSubmission[]> {
  if (!ids.length) return [];
  const settled = await Promise.allSettled(
    ids.map((id) => fetchFirebaseRawItem(id, signal))
  );
  const items: HNSubmission[] = [];
  for (const result of settled) {
    if (result.status !== 'fulfilled' || !result.value) continue;
    const raw = result.value;
    if (raw.deleted || raw.dead) continue;
    if (raw.type === 'pollopt') continue;
    const cleanUrl = sanitizeExternalUrl(raw.url) ?? undefined;
    items.push({
      id: raw.id,
      type: raw.type || 'story',
      title: raw.title,
      url: cleanUrl,
      domain: extractDomain(cleanUrl) ?? undefined,
      text: raw.text,
      author: raw.by,
      time: raw.time ?? 0,
      points: raw.score,
      commentsCount: raw.descendants,
      parentId: raw.parent,
    });
  }
  return items;
}

interface AlgoliaHit {
  objectID: string;
  story_id?: number;
  parent_id?: number;
  title?: string | null;
  story_title?: string | null;
  url?: string | null;
  story_url?: string | null;
  author?: string;
  created_at_i?: number;
  points?: number | null;
  num_comments?: number | null;
  comment_text?: string | null;
  story_text?: string | null;
  _tags?: string[];
}

export async function searchHN(options: {
  query?: string;
  tags?: string;
  sort?: 'relevance' | 'date';
  numericFilters?: string;
  restrictSearchableAttributes?: string;
  page?: number;
  hitsPerPage?: number;
  signal?: AbortSignal;
}): Promise<HNSearchResponse> {
  const endpoint = options.sort === 'date' ? 'search_by_date' : 'search';
  const params = new URLSearchParams();
  if (options.query) params.set('query', options.query);
  if (options.tags) params.set('tags', options.tags);
  if (options.numericFilters) params.set('numericFilters', options.numericFilters);
  if (options.restrictSearchableAttributes) {
    params.set(
      'restrictSearchableAttributes',
      options.restrictSearchableAttributes
    );
  }
  params.set('page', String(options.page ?? 0));
  params.set('hitsPerPage', String(options.hitsPerPage ?? 25));

  const res = await fetch(`${ALGOLIA_BASE}/${endpoint}?${params.toString()}`, {
    signal: options.signal,
  });
  if (!res.ok) throw new Error(`Algolia search responded ${res.status}`);
  const data = await res.json();
  const rawHits: AlgoliaHit[] = Array.isArray(data.hits) ? data.hits : [];

  const hits: HNSubmission[] = rawHits
    .map((hit) => {
      const id = Number(hit.objectID);
      if (!Number.isSafeInteger(id) || id <= 0) return null;
      const tags = Array.isArray(hit._tags) ? hit._tags : [];
      const isComment = tags.includes('comment');
      const isJob = tags.includes('job');
      const cleanUrl = sanitizeExternalUrl(hit.url) ?? undefined;
      return {
        id,
        type: isComment ? 'comment' : isJob ? 'job' : 'story',
        title: hit.title ?? undefined,
        url: cleanUrl,
        domain: extractDomain(cleanUrl) ?? undefined,
        text: isComment
          ? (hit.comment_text ?? undefined)
          : (hit.story_text ?? undefined),
        author: hit.author,
        time: hit.created_at_i ?? 0,
        points: typeof hit.points === 'number' ? hit.points : undefined,
        commentsCount:
          typeof hit.num_comments === 'number' ? hit.num_comments : undefined,
        parentId: hit.parent_id,
        storyId: hit.story_id,
        storyTitle: hit.story_title ?? undefined,
      } as HNSubmission;
    })
    .filter((h): h is HNSubmission => h !== null);

  return {
    hits,
    nbHits: typeof data.nbHits === 'number' ? data.nbHits : hits.length,
    page: typeof data.page === 'number' ? data.page : 0,
    nbPages: typeof data.nbPages === 'number' ? data.nbPages : 0,
    processingTimeMS:
      typeof data.processingTimeMS === 'number' ? data.processingTimeMS : 0,
  };
}

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidCalendarDay(day: string): boolean {
  if (!ISO_DAY_RE.test(day)) return false;
  const ms = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(ms)) return false;
  return new Date(ms).toISOString().slice(0, 10) === day;
}

export async function getPastStories(
  day: string,
  page = 0,
  signal?: AbortSignal
): Promise<{ items: HNItem[]; hasMore: boolean; totalHits: number }> {
  if (!isValidCalendarDay(day)) {
    throw new Error('Invalid calendar date; expected YYYY-MM-DD');
  }
  const startMs = Date.parse(`${day}T00:00:00Z`);
  const startSec = Math.floor(startMs / 1000);
  const endSec = startSec + 86400;

  const res = await searchHN({
    tags: 'story',
    numericFilters: `created_at_i>=${startSec},created_at_i<${endSec}`,
    sort: 'relevance',
    page,
    hitsPerPage: 30,
    signal,
  });

  const items: HNItem[] = res.hits
    .filter((h) => Boolean(h.title))
    .map((h) => ({
      id: h.id,
      title: h.title!,
      points: h.points ?? 0,
      user: h.author || 'unknown',
      time: h.time,
      time_ago: timeAgo(h.time),
      comments_count: h.commentsCount ?? 0,
      type: h.type,
      url: h.url || `https://news.ycombinator.com/item?id=${h.id}`,
      domain: h.domain || 'news.ycombinator.com',
    }));

  return {
    items,
    hasMore: res.page + 1 < res.nbPages,
    totalHits: res.nbHits,
  };
}

export function timeAgo(time: number): string {
  const between = Math.max(0, Date.now() / 1000 - Number(time));
  if (between < 60) {
    return 'just now';
  }
  if (between < 3600) {
    return pluralize(Math.floor(between / 60), ' minute') + ' ago';
  } else if (between < 86400) {
    return pluralize(Math.floor(between / 3600), ' hour') + ' ago';
  } else if (between < 86400 * 365) {
    return pluralize(Math.floor(between / 86400), ' day') + ' ago';
  } else {
    return pluralize(Math.floor(between / (86400 * 365)), ' year') + ' ago';
  }
}

export function formatDate(unixSeconds: number): string {
  if (!unixSeconds) return '';
  return new Date(unixSeconds * 1000).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function pluralize(number: number, label: string) {
  if (number === 1) return number + label;
  return number + label + 's';
}
