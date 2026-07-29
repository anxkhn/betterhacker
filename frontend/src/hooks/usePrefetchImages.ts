"use client";

import { useEffect, useRef } from 'react';
import { R2_BUCKET_URL } from '@/config';

/**
 * Prefetches screenshots sequentially to warm the browser cache.
 *
 * Takes R2 object keys (from each story's `shot` field), not story ids.
 * Screenshots are content-addressed by a hash of the normalized URL, so the
 * path cannot be derived from the story id.
 */
export function usePrefetchImages(
    shotKeys: string[],
    count: number = 50
): void {
    const prefetchedRef = useRef<Set<string>>(new Set());

    useEffect(() => {
        if (shotKeys.length === 0) return;

        const keysToFetch = shotKeys.slice(0, count);
        let cancelled = false;

        async function prefetchSequentially() {
            for (const key of keysToFetch) {
                if (cancelled) break;
                if (prefetchedRef.current.has(key)) continue;

                try {
                    await new Promise<void>((resolve, reject) => {
                        const img = new Image();
                        img.onload = () => resolve();
                        img.onerror = () => reject();
                        img.src = `${R2_BUCKET_URL}/${key}`;
                    });
                    prefetchedRef.current.add(key);
                } catch {
                    // Image failed to load, continue to next
                }

                // Small delay between fetches to avoid overwhelming
                await new Promise(r => setTimeout(r, 50));
            }
        }

        prefetchSequentially();

        return () => {
            cancelled = true;
        };
    }, [shotKeys, count]);
}

/**
 * Preload a single screenshot (for IntersectionObserver triggers).
 */
export function preloadImage(shotKey: string): void {
    const img = new Image();
    img.src = `${R2_BUCKET_URL}/${shotKey}`;
}
