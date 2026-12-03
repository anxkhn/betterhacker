"use client";

import { useEffect, useRef } from 'react';
import { R2_BUCKET_URL } from '@/config';

const requestedUrls = new Set<string>();

function isSaveDataEnabled(): boolean {
    if (typeof navigator === 'undefined') return false;
    return (
        (navigator as Navigator & { connection?: { saveData?: boolean } })
            .connection?.saveData === true
    );
}

/**
 * Sequentially prefetches screenshots one after another (waterfall order) to
 * warm the browser cache ahead of the user's scroll position on both desktop
 * and mobile. Skips only when the browser reports Save-Data is enabled.
 */
export function usePrefetchImages(
    shotKeys: string[],
    count: number = 100,
    enabled: boolean = true
): void {
    const prefetchedRef = useRef<Set<string>>(new Set());

    useEffect(() => {
        if (!enabled) return;
        if (shotKeys.length === 0) return;
        if (isSaveDataEnabled()) return;

        const keysToFetch = shotKeys.slice(0, count);
        let cancelled = false;

        function loadOne(url: string): Promise<void> {
            return new Promise<void>((resolve) => {
                const img = new Image();
                img.fetchPriority = 'low';
                img.decoding = 'async';
                img.onload = () => resolve();
                img.onerror = () => resolve();
                img.src = url;
            });
        }

        async function runPool() {
            const queue = keysToFetch.filter((key) => {
                const url = `${R2_BUCKET_URL}/${key}`;
                return !prefetchedRef.current.has(key) && !requestedUrls.has(url);
            });
            let index = 0;
            const concurrency = 4;
            await Promise.all(
                Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
                    while (!cancelled && index < queue.length) {
                        const key = queue[index++];
                        const url = `${R2_BUCKET_URL}/${key}`;
                        if (prefetchedRef.current.has(key) || requestedUrls.has(url)) continue;
                        requestedUrls.add(url);
                        await loadOne(url);
                        prefetchedRef.current.add(key);
                    }
                })
            );
        }

        const timer = window.setTimeout(() => {
            if (!cancelled) {
                void runPool();
            }
        }, 100);

        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [shotKeys, count, enabled]);
}

/**
 * Preload a single screenshot (for IntersectionObserver triggers).
 */
export function preloadImage(shotKey: string): void {
    if (!shotKey || isSaveDataEnabled()) return;
    const url = `${R2_BUCKET_URL}/${shotKey}`;
    if (requestedUrls.has(url)) return;
    requestedUrls.add(url);

    const img = new Image();
    img.decoding = 'async';
    img.fetchPriority = 'low';
    img.src = url;
}
