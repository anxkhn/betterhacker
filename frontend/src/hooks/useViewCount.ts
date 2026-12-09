"use client";

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { WORKER_API_URL } from '@/config';

export interface ViewCounts {
  total: number;
  today: number;
}

let cachedViews: ViewCounts | null = null;
let cachedAt = 0;
let inflightFetch: Promise<ViewCounts | null> | null = null;
const CACHE_TTL_MS = 300_000;

function normalizePath(pathname: string): string {
  const stripped = pathname.replace(/^\/betterhacker(?=\/|$)/, '').replace(/\/+$/, '');
  return stripped || '/';
}

function fetchViews(): Promise<ViewCounts | null> {
  if (cachedViews && Date.now() - cachedAt < CACHE_TTL_MS) {
    return Promise.resolve(cachedViews);
  }
  if (!inflightFetch) {
    inflightFetch = fetch(`${WORKER_API_URL}/views`, { cache: 'default' })
      .then((res) => (res.ok ? (res.json() as Promise<ViewCounts>) : null))
      .then((data) => {
        if (data && typeof data.total === 'number' && typeof data.today === 'number') {
          cachedViews = data;
          cachedAt = Date.now();
          return data;
        }
        return null;
      })
      .catch(() => null)
      .finally(() => {
        inflightFetch = null;
      });
  }
  return inflightFetch;
}

const BOT_UA_RE = /bot|crawl|spider|headless|preview|lighthouse|uptime/i;

function isLikelyBot(): boolean {
  if (typeof navigator === 'undefined') return true;
  if (navigator.webdriver) return true;
  const ua = (navigator.userAgent ?? '').trim();
  return !ua || BOT_UA_RE.test(ua);
}

export function useViewCount(): ViewCounts | null {
  const pathname = usePathname() ?? '/';
  const [counts, setCounts] = useState<ViewCounts | null>(cachedViews);

  useEffect(() => {
    if (isLikelyBot()) return;
    const route = normalizePath(pathname);
    try {
      const key = `bh:v:${route}`;
      if (!sessionStorage.getItem(key)) {
        sessionStorage.setItem(key, '1');
        const payload = JSON.stringify({ p: route });
        const queued =
          typeof navigator !== 'undefined' &&
          typeof navigator.sendBeacon === 'function' &&
          navigator.sendBeacon(
            `${WORKER_API_URL}/views`,
            new Blob([payload], { type: 'text/plain' })
          );
        if (!queued) {
          void fetch(`${WORKER_API_URL}/views`, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain' },
            body: payload,
            keepalive: true,
          }).catch(() => undefined);
        }
      }
    } catch {
      // sessionStorage can throw in restricted contexts.
    }

    let cancelled = false;
    const load = () => {
      void fetchViews().then((data) => {
        if (!cancelled && data) setCounts(data);
      });
    };

    if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
      const id = (
        window as Window & {
          requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => number;
          cancelIdleCallback: (id: number) => void;
        }
      ).requestIdleCallback(load, { timeout: 2_000 });
      return () => {
        cancelled = true;
        (window as Window & { cancelIdleCallback: (id: number) => void }).cancelIdleCallback(id);
      };
    }

    const timer = globalThis.setTimeout(load, 400);
    return () => {
      cancelled = true;
      globalThis.clearTimeout(timer);
    };
  }, [pathname]);

  return counts;
}
