export const R2_BUCKET_URL = process.env.NEXT_PUBLIC_PREVIEW_URL ?? 'https://pub-221a87c6f0c446a7bea5e95d5a05e77a.r2.dev';
export const R2_STORIES_JSON_URL = process.env.NEXT_PUBLIC_STORIES_URL ?? `${R2_BUCKET_URL}/stories.json`;

/** Canonical origin. Used for canonical URLs, sitemap, robots and OG tags. */
export const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://labs.anaskhan.me/betterhacker';

export const SITE_NAME = 'BetterHacker';
export const SITE_TAGLINE = 'Infinite scroll for HN doomscrolling, with instant previews';
export const SITE_DESCRIPTION =
  'Infinite-scroll Hacker News reader with instant page previews and 500 stories preloaded for fast doomscrolling.';
