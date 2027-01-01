"use client";

import { useEffect } from 'react';
import { R2_BUCKET_URL } from '@/config';

const warmed = new Set<string>();
const running = new Set<string>();
const queued = new Set<string>();

// Keep one pool across scroll, sort and navigation. Existing downloads keep their slots.
function drain() {
  while (running.size < 4 && queued.size) {
    const url = queued.values().next().value!;
    queued.delete(url);
    if (warmed.has(url) || running.has(url)) continue;
    running.add(url);
    const img = new Image();
    img.fetchPriority = 'low';
    img.decoding = 'async';
    img.onload = img.onerror = (event) => {
      running.delete(url);
      if (typeof event !== 'string' && event.type === 'load') {
        if (warmed.size >= 500) warmed.delete(warmed.values().next().value!);
        warmed.add(url);
      }
      drain();
    };
    img.src = url;
  }
}

export function usePrefetchImages(keys: string[], enabled: boolean) {
  useEffect(() => {
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    if (!enabled || connection?.saveData || !keys.length) return;
    const urls = keys.map(key => `${R2_BUCKET_URL}/${key}`);
    const timer = window.setTimeout(() => {
      for (const url of urls) queued.add(url);
      drain();
    }, 100);
    return () => {
      window.clearTimeout(timer);
      for (const url of urls) queued.delete(url);
    };
  }, [keys, enabled]);
}
