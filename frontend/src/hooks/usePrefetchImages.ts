"use client";

import { useEffect } from 'react';
import { R2_BUCKET_URL } from '@/config';

const MAX_CACHE_SIZE = 500;
const succeededUrls = new Set<string>();
const inFlightUrls = new Set<string>();

function rememberSucceeded(url: string): void {
  if (succeededUrls.has(url)) return;
  if (succeededUrls.size >= MAX_CACHE_SIZE) {
    const oldest = succeededUrls.values().next().value;
    if (oldest !== undefined) succeededUrls.delete(oldest);
  }
  succeededUrls.add(url);
}

function isSaveDataEnabled(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData ===
    true
  );
}

/**
 * Prefetches upcoming screenshots with a 4-way concurrent pool to warm the
 * browser cache ahead of the user's scroll position. Skips when Save-Data is
 * enabled. Uses a bounded success cache so memory stays flat across long sessions.
 */
export function usePrefetchImages(
  shotKeys: string[],
  count: number = 100,
  enabled: boolean = true
): void {
  useEffect(() => {
    if (!enabled || shotKeys.length === 0 || isSaveDataEnabled()) return;

    const queue = Array.from(
      new Set(
        shotKeys
          .slice(0, count)
          .map((key) => `${R2_BUCKET_URL}/${key}`)
          .filter((url) => !succeededUrls.has(url) && !inFlightUrls.has(url))
      )
    );
    if (queue.length === 0) return;

    let cancelled = false;

    function loadOne(url: string): Promise<void> {
      inFlightUrls.add(url);
      return new Promise<void>((resolve) => {
        const img = new Image();
        img.fetchPriority = 'low';
        img.decoding = 'async';
        img.onload = () => {
          inFlightUrls.delete(url);
          rememberSucceeded(url);
          resolve();
        };
        img.onerror = () => {
          inFlightUrls.delete(url);
          resolve();
        };
        img.src = url;
      });
    }

    async function runPool() {
      let index = 0;
      const concurrency = 4;
      await Promise.all(
        Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
          while (!cancelled && index < queue.length) {
            const url = queue[index++];
            if (succeededUrls.has(url) || inFlightUrls.has(url)) continue;
            await loadOne(url);
          }
        })
      );
    }

    const timer = window.setTimeout(() => {
      if (!cancelled) void runPool();
    }, 100);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [shotKeys, count, enabled]);
}
