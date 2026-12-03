export const R2_BUCKET_URL = process.env.NEXT_PUBLIC_PREVIEW_URL ?? 'https://cdn.anaskhan.me/betterhacker';
export const R2_STORIES_JSON_URL = process.env.NEXT_PUBLIC_STORIES_URL ?? `${R2_BUCKET_URL}/stories.json`;
export const WORKER_API_URL =
  process.env.NEXT_PUBLIC_WORKER_URL ?? 'https://betterhacker-screenshot-worker.anaskhaaan-28.workers.dev';

export function feedJsonUrl(feed: string): string {
  if (feed === 'top') return R2_STORIES_JSON_URL;
  if (R2_STORIES_JSON_URL.startsWith('/')) return `/feeds/${feed}.json`;
  return `${R2_BUCKET_URL}/feeds/${feed}.json`;
}

/** Canonical origin. Used for canonical URLs, sitemap, robots and OG tags. */
export const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://labs.anaskhan.me/betterhacker';

export const SITE_NAME = 'BetterHacker';
export const SITE_DESCRIPTION =
  'A fast, dark Hacker News reader with live website previews and infinite scrolling.';
