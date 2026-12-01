import type { MetadataRoute } from 'next';
import { SITE_URL } from '@/config';

export const dynamic = 'force-static';

export default function sitemap(): MetadataRoute.Sitemap {
  const now = new Date();
  const base = SITE_URL.replace(/\/$/, '');
  const routes = ['', '/new', '/past', '/best', '/ask', '/show', '/jobs', '/search', '/settings'];
  return routes.map((route, idx) => ({
    url: `${base}${route}/`,
    lastModified: now,
    changeFrequency: idx === 0 ? 'hourly' : 'daily',
    priority: idx === 0 ? 1 : 0.7,
  }));
}
