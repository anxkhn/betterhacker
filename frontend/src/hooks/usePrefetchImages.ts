"use client";

import { useEffect, useRef } from 'react';
import { R2_BUCKET_URL } from '@/config';

const CONCURRENCY = 4;

/**
 * Prefetches screenshots to warm the browser cache for the hover previews.
 *
 * Takes R2 object keys (from each story's `shot` field), not story ids.
 * Screenshots are content-addressed by a hash of the normalized URL, so the
 * path cannot be derived from the story id.
 *
 * No-ops on devices without a real hover capability, which can never surface
 * the preview these images exist for.
 */
export function usePrefetchImages(
    shotKeys: string[],
    count: number = 50
): void {
    const prefetchedRef = useRef<Set<string>>(new Set());

    useEffect(() => {
        if (shotKeys.length === 0) return;
        if (typeof window === 'undefined') return;
        if (!window.matchMedia('(hover: hover)').matches) return;

        const keysToFetch = shotKeys.slice(0, count);
        let cancelled = false;

        function loadOne(key: string): Promise<void> {
            return new Promise<void>((resolve, reject) => {
                const img = new Image();
                // Speculative: must never contend with the page's own requests.
                img.fetchPriority = 'low';
                img.decoding = 'async';
                img.onload = () => resolve();
                img.onerror = () => reject();
                img.src = `${R2_BUCKET_URL}/${key}`;
            });
        }

        // Small fixed pool: enough parallelism to fill the pipe, not so much
        // that it competes with the page's own requests.
        async function worker(queue: string[]) {
            for (;;) {
                if (cancelled) return;
                const key = queue.shift();
                if (key === undefined) return;
                if (prefetchedRef.current.has(key)) continue;

                try {
                    await loadOne(key);
                    prefetchedRef.current.add(key);
                } catch {
                    // Image failed to load, continue to next
                }
            }
        }

        const queue = [...keysToFetch];
        const start = () => {
            if (cancelled) return;
            Promise.all(
                Array.from({ length: Math.min(CONCURRENCY, queue.length) }, () =>
                    worker(queue)
                )
            );
        };

        // Wait for an idle moment so these do not compete with first paint.
        const hasIdle = typeof window.requestIdleCallback === 'function';
        const handle = hasIdle
            ? window.requestIdleCallback(start, { timeout: 2000 })
            : window.setTimeout(start, 1200);

        return () => {
            cancelled = true;
            if (hasIdle) window.cancelIdleCallback(handle);
            else window.clearTimeout(handle);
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
