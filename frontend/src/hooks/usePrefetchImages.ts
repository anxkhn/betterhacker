"use client";

import { useEffect, useRef } from 'react';
import { R2_BUCKET_URL } from '@/config';

/**
 * Prefetches images sequentially to warm browser cache.
 * Loads first `count` images from R2 one at a time.
 */
export function usePrefetchImages(
    storyIds: number[],
    count: number = 50
): void {
    const prefetchedRef = useRef<Set<number>>(new Set());

    useEffect(() => {
        if (storyIds.length === 0) return;

        const idsToFetch = storyIds.slice(0, count);
        let cancelled = false;

        async function prefetchSequentially() {
            for (const id of idsToFetch) {
                if (cancelled) break;
                if (prefetchedRef.current.has(id)) continue;

                try {
                    await new Promise<void>((resolve, reject) => {
                        const img = new Image();
                        img.onload = () => resolve();
                        img.onerror = () => reject();
                        img.src = `${R2_BUCKET_URL}/${id}.webp`;
                    });
                    prefetchedRef.current.add(id);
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
    }, [storyIds, count]);
}

/**
 * Preload a single image (for IntersectionObserver triggers)
 */
export function preloadImage(storyId: number): void {
    const img = new Image();
    img.src = `${R2_BUCKET_URL}/${storyId}.webp`;
}
